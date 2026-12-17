import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('team removal clears access and assignments while preserving required authorship', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create schema auth;
    create schema notification_private;
    create role anon;
    create role authenticated;
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select null::text $$;
    create table auth.users (id uuid primary key, deleted_at timestamptz);
    create table public.profiles (
      id uuid primary key references auth.users on delete cascade,
      company_id uuid not null, email text, role text, is_active boolean
    );
    create table public.projects (id uuid primary key, company_id uuid not null);
    create table public.project_staff (
      project_id uuid references public.projects on delete cascade,
      user_id uuid references public.profiles on delete cascade,
      company_id uuid not null
    );
    create table public.team_invites (company_id uuid not null, email text);
    create table public.notification_push_subscriptions (user_id uuid references public.profiles on delete cascade);
    create table public.client_updates (created_by uuid references public.profiles);
    create table public.vendor_requests (created_by uuid references public.profiles);
  `);
  await db.exec(await readFile(new URL(
    '../../supabase/migrations/20261217185901_fix_team_member_deletion.sql',
    import.meta.url,
  ), 'utf8'));
  await db.exec(await readFile(new URL(
    '../../supabase/migrations/20261217213300_preserve_history_on_team_member_removal.sql',
    import.meta.url,
  ), 'utf8'));
  await db.exec(`
    create trigger notification_guard_staff before insert or update or delete on public.project_staff
      for each row execute function notification_private.guard_staff();
  `);

  const companyId = '10000000-0000-4000-8000-000000000000';
  const otherCompanyId = '20000000-0000-4000-8000-000000000000';
  const projectId = '30000000-0000-4000-8000-000000000000';
  const workerId = '40000000-0000-4000-8000-000000000000';
  const adminId = '50000000-0000-4000-8000-000000000000';
  await db.query('insert into auth.users values ($1), ($2)', [workerId, adminId]);
  await db.query(
    "insert into public.profiles (id, company_id, email, role, is_active) values ($1, $3, 'employee@example.com', 'employee', true), ($2, $3, 'admin@example.com', 'admin', true)",
    [workerId, adminId, companyId],
  );
  await db.query('insert into public.projects values ($1, $2)', [projectId, companyId]);
  await db.query("insert into public.team_invites values ($1, 'EMPLOYEE@example.com'), ($2, 'employee@example.com')", [companyId, otherCompanyId]);

  await assert.rejects(
    db.query('insert into public.project_staff values ($1, $2, $3)', [projectId, workerId, otherCompanyId]),
    { code: '23514' },
  );
  await db.query('insert into public.project_staff values ($1, $2, $3)', [projectId, workerId, companyId]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [workerId]);
  await assert.rejects(db.query('delete from public.project_staff'), { code: '42501' });
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [adminId]);
  assert.equal((await db.query('delete from public.project_staff')).affectedRows, 1);
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
  await db.query('insert into public.project_staff values ($1, $2, $3)', [projectId, workerId, companyId]);

  await db.query('insert into public.client_updates values ($1)', [workerId]);
  await db.query('insert into public.vendor_requests values ($1)', [workerId]);
  await assert.rejects(db.query('delete from auth.users where id = $1', [workerId]), { code: '23503' });
  assert.equal((await db.query('select * from public.project_staff')).rows.length, 1);
  assert.equal((await db.query('select * from public.team_invites')).rows.length, 2);
  assert.equal((await db.query('select * from public.client_updates')).rows.length, 1);

  const withoutHistoryId = '60000000-0000-4000-8000-000000000000';
  await db.query('insert into auth.users values ($1)', [withoutHistoryId]);
  await db.query("insert into public.profiles (id, company_id, email, role, is_active) values ($1, $2, 'new@example.com', 'employee', true)", [withoutHistoryId, companyId]);
  await db.query('insert into public.project_staff values ($1, $2, $3)', [projectId, withoutHistoryId, companyId]);
  await db.query("insert into public.team_invites values ($1, 'NEW@example.com'), ($2, 'new@example.com')", [companyId, otherCompanyId]);
  assert.equal((await db.query('delete from auth.users where id = $1', [withoutHistoryId])).affectedRows, 1);
  assert.deepEqual((await db.query('select id from public.profiles order by id')).rows, [{ id: workerId }, { id: adminId }]);
  assert.deepEqual((await db.query('select user_id from public.project_staff')).rows, [{ user_id: workerId }]);
  assert.deepEqual(
    (await db.query("select company_id from public.team_invites where lower(email) = 'new@example.com'")).rows,
    [{ company_id: otherCompanyId }],
  );

  await db.query('insert into public.notification_push_subscriptions values ($1)', [workerId]);
  await db.query('update auth.users set deleted_at = now() where id = $1', [workerId]);
  const archived = await db.query(
    'select is_active, removed_from_team_at is not null as removed from public.profiles where id = $1',
    [workerId],
  );
  assert.deepEqual(archived.rows, [{ is_active: false, removed: true }]);
  assert.deepEqual((await db.query('select created_by from public.vendor_requests')).rows, [{ created_by: workerId }]);
  assert.deepEqual((await db.query('select created_by from public.client_updates')).rows, [{ created_by: workerId }]);
  assert.deepEqual((await db.query('select id from public.profiles where removed_from_team_at is null')).rows, [{ id: adminId }]);
  assert.equal((await db.query('select * from public.project_staff')).rows.length, 0);
  assert.equal((await db.query('select * from public.notification_push_subscriptions')).rows.length, 0);
  assert.deepEqual(
    (await db.query("select company_id from public.team_invites where lower(email) = 'employee@example.com'")).rows,
    [{ company_id: otherCompanyId }],
  );
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [workerId]);
  assert.deepEqual((await db.query('select public.get_auth_company_id() as company')).rows, [{ company: null }]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [adminId]);
  assert.deepEqual((await db.query('select public.get_auth_company_id() as company')).rows, [{ company: companyId }]);
});
