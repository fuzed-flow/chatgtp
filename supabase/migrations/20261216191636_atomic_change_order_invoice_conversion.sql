-- Create the draft and its scope in one transaction. A retry opens the same
-- invoice, and project-linked change orders inherit the project's client.
create or replace function public.convert_change_order_to_invoice(p_change_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles%rowtype;
  v_co public.change_orders%rowtype;
  v_company public.companies%rowtype;
  v_project public.projects%rowtype;
  v_client public.clients%rowtype;
  v_invoice public.invoices%rowtype;
  v_source_phase public.change_order_phases%rowtype;
  v_phase_id uuid;
  v_client_id uuid;
  v_selections jsonb := '{}'::jsonb;
  v_invoice_number text;
  v_sequence integer;
  v_expected_phases integer;
  v_expected_items integer;
  v_phases integer := 0;
  v_items integer := 0;
  v_inserted integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in before converting a change order.' using errcode = '42501';
  end if;
  select * into v_actor from public.profiles p
    where p.id = auth.uid() and p.is_active is distinct from false;
  if not found or not app_review_private.module_allowed('change_orders')
     or not app_review_private.module_allowed('invoices') then
    raise exception 'Change order and invoice access are required.' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('change-order-invoice:' || p_change_order_id::text, 0));
  select * into v_co from public.change_orders co
    where co.id = p_change_order_id and co.company_id = v_actor.company_id for update;
  if not found then
    raise exception 'Change order not found.' using errcode = 'P0002';
  end if;
  if v_co.status not in ('Approved', 'Invoiced') or v_co.status is null then
    raise exception 'Approve this change order before creating an invoice.';
  end if;

  select * into v_invoice from public.invoices i
    where i.change_order_id = v_co.id and i.company_id = v_co.company_id
      and lower(coalesce(i.status, '')) not in ('void', 'cancelled', 'canceled')
    order by i.created_at, i.id limit 1;
  if found then
    select count(*) into v_phases from public.invoice_phases p
      where p.invoice_id = v_invoice.id and p.company_id = v_co.company_id;
    select count(*) into v_items from public.invoice_line_items i
      join public.invoice_phases p on p.id = i.phase_id and p.invoice_id = v_invoice.id
      where i.invoice_id = v_invoice.id and i.company_id = v_co.company_id and p.company_id = v_co.company_id;
    if v_phases = 0 or v_items = 0 then
      raise exception 'This change order already has an incomplete invoice. Repair that invoice instead of creating a duplicate.';
    end if;
    update public.change_orders set status = 'Invoiced', next_follow_up_date = null where id = v_co.id;
    return jsonb_build_object('id', v_invoice.id, 'invoice_number', v_invoice.invoice_number,
      'phase_count', v_phases, 'line_item_count', v_items, 'reused', true);
  end if;
  if v_co.status = 'Invoiced' then
    raise exception 'This change order is marked invoiced, but its active invoice could not be found.';
  end if;

  if v_co.project_id is not null then
    select * into v_project from public.projects p
      where p.id = v_co.project_id and p.company_id = v_co.company_id;
    if not found then raise exception 'The linked project is unavailable.'; end if;
  end if;
  v_client_id := coalesce(v_co.client_id, v_project.client_id);
  select * into v_client from public.clients c
    where c.id = v_client_id and c.company_id = v_co.company_id;
  if not found then raise exception 'Link this change order or its project to a client before converting.'; end if;

  if nullif(v_co.client_selected_items_json, '') is not null then
    v_selections := v_co.client_selected_items_json::jsonb;
  end if;
  if v_selections is null or jsonb_typeof(v_selections) <> 'object' then
    raise exception 'The saved change order selections are invalid.';
  end if;
  if exists (select 1 from jsonb_each(v_selections) e where jsonb_typeof(e.value) <> 'boolean') then
    raise exception 'The saved change order selections are invalid.';
  end if;
  if exists (select 1 from jsonb_object_keys(v_selections) k
    where not exists (select 1 from public.change_order_phases p where p.id::text = k and p.change_order_id = v_co.id and p.company_id = v_co.company_id)
      and not exists (select 1 from public.change_order_line_items i where i.id::text = k and i.change_order_id = v_co.id and i.company_id = v_co.company_id)) then
    raise exception 'The saved selections no longer match this change order. Review its options before converting.';
  end if;

  select count(*) into v_expected_phases from public.change_order_phases p
    where p.change_order_id = v_co.id and p.company_id = v_co.company_id
      and (not coalesce(p.is_optional, false) or coalesce((v_selections ->> p.id::text)::boolean, p.default_selected, false));
  select count(*) into v_expected_items from public.change_order_line_items i
    join public.change_order_phases p on p.id = i.phase_id and p.change_order_id = v_co.id and p.company_id = v_co.company_id
    where i.change_order_id = v_co.id and i.company_id = v_co.company_id
      and (not coalesce(p.is_optional, false) or coalesce((v_selections ->> p.id::text)::boolean, p.default_selected, false))
      and (not coalesce(i.is_optional, false) or coalesce((v_selections ->> i.id::text)::boolean, i.default_selected, false));
  if v_expected_phases = 0 or v_expected_items = 0 then
    raise exception 'The change order has no included phases or line items. The invoice was not created.';
  end if;

  select * into v_company from public.companies c where c.id = v_co.company_id for update;
  v_sequence := coalesce(v_company.next_invoice_number, 1001);
  loop
    v_invoice_number := coalesce(nullif(v_company.invoice_number_prefix, ''), 'INV-') || v_sequence::text;
    exit when not exists (select 1 from public.invoices i where i.company_id = v_co.company_id and i.invoice_number = v_invoice_number);
    v_sequence := v_sequence + 1;
  end loop;

  insert into public.invoices (
    company_id, client_id, project_id, change_order_id, invoice_number, status,
    issue_date, due_date, due_terms, site_address, billing_address,
    subtotal, tax, total, amount_paid, balance_due, deposit_amount,
    has_payment_schedule, notes, show_notes
  ) values (
    v_co.company_id, v_client_id, v_co.project_id, v_co.id, v_invoice_number, 'Draft',
    current_date, current_date, 'due_on_receipt',
    coalesce(nullif(v_project.site_address, ''), nullif(v_client.site_address, ''), ''),
    coalesce(nullif(v_client.billing_address, ''), nullif(v_client.site_address, ''), nullif(v_project.site_address, ''), ''),
    coalesce(v_co.subtotal, 0), coalesce(v_co.tax, 0), coalesce(v_co.total, 0),
    0, coalesce(v_co.total, 0), 0, false,
    coalesce(nullif(v_co.terms, ''), v_company.settings ->> 'default_invoice_terms', ''), true
  ) returning * into v_invoice;

  for v_source_phase in
    select p.* from public.change_order_phases p
      where p.change_order_id = v_co.id and p.company_id = v_co.company_id
        and (not coalesce(p.is_optional, false) or coalesce((v_selections ->> p.id::text)::boolean, p.default_selected, false))
      order by coalesce(p.sort_order, 0), p.id
  loop
    insert into public.invoice_phases (company_id, invoice_id, phase_name, scope_of_work, sort_order)
      values (v_co.company_id, v_invoice.id, v_source_phase.phase_name,
        coalesce(v_source_phase.scope_of_work, ''), coalesce(v_source_phase.sort_order, v_phases))
      returning id into v_phase_id;
    v_phases := v_phases + 1;
    insert into public.invoice_line_items (
      company_id, invoice_id, phase_id, name, description, quantity, unit,
      unit_price, taxable, line_total, amount, display_order, photo_url, finish_colour
    ) select
      v_co.company_id, v_invoice.id, v_phase_id, i.name, coalesce(i.description, ''),
      coalesce(i.quantity, 1), coalesce(i.unit, 'ea'), coalesce(i.unit_price, 0), coalesce(i.taxable, false),
      coalesce(i.quantity, 1) * coalesce(i.unit_price, 0), coalesce(i.quantity, 1) * coalesce(i.unit_price, 0),
      coalesce(i.display_order, 0), i.photo_url, i.finish_colour
      from public.change_order_line_items i
      where i.change_order_id = v_co.id and i.company_id = v_co.company_id and i.phase_id = v_source_phase.id
        and (not coalesce(i.is_optional, false) or coalesce((v_selections ->> i.id::text)::boolean, i.default_selected, false))
      order by coalesce(i.display_order, 0), i.id;
    get diagnostics v_inserted = row_count;
    v_items := v_items + v_inserted;
  end loop;
  if v_phases <> v_expected_phases or v_items <> v_expected_items then
    raise exception 'Invoice conversion validation failed. Nothing was created.';
  end if;

  update public.companies set next_invoice_number = v_sequence + 1 where id = v_co.company_id;
  update public.change_orders set status = 'Invoiced', next_follow_up_date = null where id = v_co.id;
  return jsonb_build_object('id', v_invoice.id, 'invoice_number', v_invoice.invoice_number,
    'phase_count', v_phases, 'line_item_count', v_items, 'reused', false);
end;
$$;

revoke all on function public.convert_change_order_to_invoice(uuid) from public, anon;
grant execute on function public.convert_change_order_to_invoice(uuid) to authenticated;
