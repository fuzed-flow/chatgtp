create or replace function notification_private.guard_staff() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  company uuid := case when tg_op = 'DELETE' then old.company_id else new.company_id end;
begin
  if auth.uid() is not null and not exists (
    select 1 from public.profiles
    where id = auth.uid() and company_id = company
      and role in ('owner', 'admin', 'manager') and is_active is distinct from false
  ) then
    raise exception 'Only company administrators or project managers can assign staff' using errcode = '42501';
  end if;
  if auth.uid() is null and coalesce(auth.role(), current_setting('role', true)) in ('anon', 'authenticated') then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  -- A cascading delete can run after the referenced profile or project is gone.
  if tg_op = 'DELETE' then
    return old;
  end if;

  if not exists (select 1 from public.projects where id = new.project_id and company_id = company)
    or not exists (select 1 from public.profiles where id = new.user_id and company_id = company) then
    raise exception 'Project and recipient must belong to the same company' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function notification_private.remove_deleted_user_invites() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Login deletion cascades to the profile. Remove its invitations in the same transaction.
  if not exists (select 1 from auth.users where id = old.id) then
    delete from public.team_invites
    where company_id = old.company_id and lower(email) = lower(old.email);
  end if;
  return old;
end;
$$;

revoke all on function notification_private.remove_deleted_user_invites() from public, anon, authenticated;

create trigger remove_deleted_user_invites
after delete on public.profiles
for each row execute function notification_private.remove_deleted_user_invites();
