-- Public approvals failed because subtotal referred to both a local variable
-- and the change_orders column. Keep the calculated amount unambiguous.

create or replace function public.respond_to_public_change_order(p_change_order uuid,p_token text,p_action text,p_selections jsonb default '{}'::jsonb,p_message text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare link public.change_order_share_links; co public.change_orders; company public.companies; v_subtotal numeric:=0; taxable numeric:=0;
  primary_rate numeric:=0; secondary_rate numeric:=0; total_tax numeric:=0; action text:=lower(coalesce(p_action,''));
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception 'Change order link is invalid' using errcode='42501'; end if;
  select * into link from public.change_order_share_links where change_order_id=p_change_order
    and token_hash=encode(extensions.digest(p_token,'sha256'),'hex') and status='Active' and revoked_at is null
    and (expires_at is null or expires_at>clock_timestamp()) limit 1;
  if not found then raise exception 'Change order link is invalid' using errcode='42501'; end if;
  select * into co from public.change_orders where id=p_change_order and company_id=link.company_id for update;
  if co.status not in ('Sent','Viewed') then raise exception 'This change order already has a recorded decision' using errcode='40001'; end if;
  if action='approve' then
    if p_selections is null or jsonb_typeof(p_selections)<>'object' then raise exception 'Selections are invalid'; end if;
    if exists(select 1 from jsonb_each(p_selections) e where jsonb_typeof(e.value)<>'boolean') then raise exception 'Selections are invalid'; end if;
    if exists(select 1 from jsonb_object_keys(p_selections) k where not exists(select 1 from public.change_order_phases p where p.id::text=k and p.change_order_id=co.id) and not exists(select 1 from public.change_order_line_items i where i.id::text=k and i.change_order_id=co.id)) then raise exception 'Selections are invalid'; end if;
    select coalesce(sum(i.quantity*i.unit_price),0),coalesce(sum(case when i.taxable then i.quantity*i.unit_price else 0 end),0)
      into v_subtotal,taxable from public.change_order_line_items i join public.change_order_phases p on p.id=i.phase_id
      where i.change_order_id=co.id and p.change_order_id=co.id
        and (not p.is_optional or coalesce((p_selections->>p.id::text)::boolean,p.default_selected,false))
        and (not i.is_optional or coalesce((p_selections->>i.id::text)::boolean,i.default_selected,false));
    select * into company from public.companies where id=co.company_id;
    primary_rate:=coalesce((company.settings->>'tax_rate')::numeric,5)/100;
    if coalesce((company.settings->>'enable_secondary_tax')::boolean,false) then secondary_rate:=coalesce((company.settings->>'secondary_tax_rate')::numeric,0)/100; end if;
    total_tax:=round(taxable*(primary_rate+secondary_rate),2);
    update public.change_orders set status='Approved',subtotal=v_subtotal,tax=total_tax,total=v_subtotal+total_tax,
      client_selected_items_json=p_selections::text,next_follow_up_date=null where id=co.id;
    begin perform invoice_share_private.request_document_notification(co.id,'co_approved',''); exception when others then null; end;
  elsif action='decline' then
    update public.change_orders set status='Declined',decline_reason=nullif(left(trim(coalesce(p_message,'')),2000),''),next_follow_up_date=null where id=co.id;
  elsif action='request_changes' then
    if char_length(trim(coalesce(p_message,''))) not between 1 and 2000 then raise exception 'Describe the requested changes'; end if;
    insert into public.change_order_change_requests(company_id,change_order_id,share_link_id,message) values(co.company_id,co.id,link.id,trim(p_message));
    update public.change_orders set status='Pending Review',next_follow_up_date=null where id=co.id;
    begin perform invoice_share_private.request_document_notification(co.id,'change_order_requested',trim(p_message)); exception when others then null; end;
  else raise exception 'Unsupported response'; end if;
  return jsonb_build_object('success',true,'status',(select status from public.change_orders where id=co.id));
end;
$$;

revoke all on function public.respond_to_public_change_order(uuid,text,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.respond_to_public_change_order(uuid,text,text,jsonb,text) to anon,authenticated,service_role;
