alter table public.profiles
  add column removed_from_team_at timestamptz,
  add constraint removed_team_members_are_inactive
    check (removed_from_team_at is null or is_active is false);

create or replace function public.get_auth_company_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select company_id from public.profiles
  where id = auth.uid() and removed_from_team_at is null;
$$;

create function notification_private.archive_removed_team_login() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  member_company uuid;
  member_email text;
begin
  -- Supabase archives the Auth identity and revokes sessions in the same transaction.
  update public.profiles set is_active = false, removed_from_team_at = new.deleted_at
  where id = new.id
  returning company_id, email into member_company, member_email;

  if found then
    delete from public.project_staff where user_id = new.id;
    delete from public.notification_push_subscriptions where user_id = new.id;
    delete from public.team_invites
    where company_id = member_company and lower(email) = lower(member_email);
  end if;
  return new;
end;
$$;

revoke all on function notification_private.archive_removed_team_login() from public, anon, authenticated;

create trigger archive_removed_team_login
after update of deleted_at on auth.users
for each row when (old.deleted_at is null and new.deleted_at is not null)
execute function notification_private.archive_removed_team_login();
