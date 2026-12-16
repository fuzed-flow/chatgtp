import test, { before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMPANY = id(1), CHANGE = id(2), OTHER_CHANGE = id(3), LINK = id(4);
const PHASE = id(10), OPTIONAL_PHASE = id(11);
const OPTIONAL_ITEM = id(21), DEFAULT_ITEM = id(22);
const TOKEN = 'a'.repeat(64);
const legacy = await readFile(new URL('../../supabase/migrations/20261020191032_secure_reminders_and_change_order_links.sql', import.meta.url), 'utf8');
const original = legacy.match(/create or replace function public\.respond_to_public_change_order\([\s\S]*?\n\$\$;/i)[0];
const migration = await readFile(new URL('../../supabase/migrations/20261216185931_fix_public_change_order_approval_totals.sql', import.meta.url), 'utf8');
let db;

before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema extensions;
    -- The fixture only needs deterministic token hashing, not production secrets.
    create function extensions.digest(value text, algorithm text) returns bytea
      language sql immutable as $$ select decode(md5(value)||md5('hash:'||value),'hex') $$;
    create table public.companies(id uuid primary key, settings jsonb default '{}');
    create table public.change_orders(id uuid primary key, company_id uuid, status text,
      subtotal numeric, tax numeric, total numeric, client_selected_items_json text,
      next_follow_up_date date, decline_reason text);
    create table public.change_order_share_links(id uuid primary key, company_id uuid,
      change_order_id uuid, token_hash text, status text, revoked_at timestamptz, expires_at timestamptz);
    create table public.change_order_phases(id uuid primary key, company_id uuid,
      change_order_id uuid, is_optional boolean default false, default_selected boolean default true);
    create table public.change_order_line_items(id uuid primary key, company_id uuid,
      change_order_id uuid, phase_id uuid, quantity numeric, unit_price numeric, taxable boolean,
      is_optional boolean default false, default_selected boolean default true);
    create table public.change_order_change_requests(company_id uuid,change_order_id uuid,share_link_id uuid,message text);
    create table public.test_notifications(change_order_id uuid,event text,message text);
    create schema invoice_share_private;
    create function invoice_share_private.request_document_notification(p_id uuid,p_event text,p_message text)
      returns void language sql as $$ insert into public.test_notifications values(p_id,p_event,p_message) $$;
  `);
  await db.exec(original);
  await db.exec(migration);
  await db.query('insert into public.companies values($1,$2)', [COMPANY, JSON.stringify({ tax_rate: 5 })]);
  await db.query("insert into public.change_orders values($1,$2,'Viewed',999,99,1098,null,'2026-12-18',null),($3,$2,'Sent',0,0,0,null,null,null)", [CHANGE, COMPANY, OTHER_CHANGE]);
  await db.query("insert into public.change_order_share_links values($1,$2,$3,encode(extensions.digest($4,'sha256'),'hex'),'Active',null,null)", [LINK, COMPANY, CHANGE, TOKEN]);
  await db.query('insert into public.change_order_phases values($1,$2,$3,false,true),($4,$2,$3,true,false)', [PHASE, COMPANY, CHANGE, OPTIONAL_PHASE]);
  await db.query(`insert into public.change_order_line_items values
    ($1,$2,$3,$4,2,100,true,false,true),
    ($5,$2,$3,$4,1,50,false,true,false),
    ($6,$2,$3,$4,3,10,true,true,true),
    ($7,$2,$3,$8,1,1000,true,false,true)`,
  [id(20), COMPANY, CHANGE, PHASE, OPTIONAL_ITEM, DEFAULT_ITEM, id(23), OPTIONAL_PHASE]);
  const query = db.query.bind(db);
  db.query = async (...args) => {
    await query('savepoint approval_test_query');
    try {
      const result = await query(...args);
      await query('release savepoint approval_test_query');
      return result;
    } catch (error) {
      await query('rollback to savepoint approval_test_query');
      await query('release savepoint approval_test_query');
      throw error;
    }
  };
});
after(async () => { await db?.close(); });
beforeEach(async () => { await db.exec('begin'); });
afterEach(async () => { await db.exec('rollback'); });

const respond = async (action = 'approve', selections = {}, token = TOKEN, change = CHANGE, message = null) =>
  (await db.query('select public.respond_to_public_change_order($1,$2,$3,$4::jsonb,$5) as response',
    [change, token, action, JSON.stringify(selections), message])).rows[0].response;
const saved = async () => (await db.query('select * from public.change_orders where id=$1', [CHANGE])).rows[0];
const notifications = async () => (await db.query('select * from public.test_notifications')).rows;

test('the previous function reproduces the live subtotal error and saves no decision', async () => {
  await db.exec(original);
  await assert.rejects(respond(), /column reference "subtotal" is ambiguous/);
  assert.equal((await saved()).status, 'Viewed');
  assert.deepEqual(await notifications(), []);
});

for (const status of ['Sent', 'Viewed']) {
  test(`a ${status} change order saves calculated totals and notifies once on approval`, async () => {
    await db.query('update public.change_orders set status=$1 where id=$2', [status, CHANGE]);
    assert.deepEqual(await respond(), { success: true, status: 'Approved' });
    const result = await saved();
    assert.equal(result.status, 'Approved');
    assert.equal(Number(result.subtotal), 230);
    assert.equal(Number(result.tax), 11.5);
    assert.equal(Number(result.total), 241.5);
    assert.deepEqual(JSON.parse(result.client_selected_items_json), {});
    assert.equal(result.next_follow_up_date, null);
    assert.deepEqual(await notifications(), [{ change_order_id: CHANGE, event: 'co_approved', message: '' }]);
    await assert.rejects(respond(), /already has a recorded decision/);
    assert.equal((await notifications()).length, 1);
  });
}

test('optional phases and items preserve the client selections and taxable amount', async () => {
  const selections = { [OPTIONAL_PHASE]: true, [OPTIONAL_ITEM]: true, [DEFAULT_ITEM]: false };
  await respond('approve', selections);
  const result = await saved();
  assert.deepEqual(JSON.parse(result.client_selected_items_json), selections);
  assert.equal(Number(result.subtotal), 1250);
  assert.equal(Number(result.tax), 60);
  assert.equal(Number(result.total), 1310);
});

test('secondary tax remains included and the tax amount is rounded to cents', async () => {
  await db.query('update public.companies set settings=$1 where id=$2', [JSON.stringify({ tax_rate: 5, enable_secondary_tax: true, secondary_tax_rate: 7 }), COMPANY]);
  await db.query('update public.change_order_line_items set unit_price=100.123 where id=$1', [id(20)]);
  await respond();
  const result = await saved();
  assert.equal(Number(result.subtotal), 230.246);
  assert.equal(Number(result.tax), 27.63);
  assert.equal(Number(result.total), 257.876);
});

for (const selections of [null, [], { [OPTIONAL_ITEM]: 'true' }, { [id(99)]: true }]) {
  test(`invalid selections cannot change the saved decision: ${JSON.stringify(selections)}`, async () => {
    await assert.rejects(respond('approve', selections), /Selections are invalid/);
    assert.equal((await saved()).status, 'Viewed');
    assert.deepEqual(await notifications(), []);
  });
}

for (const token of [null, 'short', 'b'.repeat(64)]) {
  test(`an invalid token cannot approve: ${String(token).slice(0, 5)}`, async () => {
    await assert.rejects(respond('approve', {}, token), /link is invalid/);
    assert.equal((await saved()).status, 'Viewed');
  });
}
for (const patch of ["status='Revoked'", 'revoked_at=now()', "expires_at=now()-interval '1 second'"]) {
  test(`an inactive link cannot approve: ${patch}`, async () => {
    await db.exec(`update public.change_order_share_links set ${patch}`);
    await assert.rejects(respond(), /link is invalid/);
    assert.equal((await saved()).status, 'Viewed');
  });
}
test('a valid token cannot approve a different change order', async () => {
  await assert.rejects(respond('approve', {}, TOKEN, OTHER_CHANGE), /link is invalid/);
  assert.equal((await saved()).status, 'Viewed');
});
for (const status of ['Approved', 'Invoiced', 'Declined', 'Pending Review']) {
  test(`a ${status} decision cannot be overwritten`, async () => {
    await db.query('update public.change_orders set status=$1 where id=$2', [status, CHANGE]);
    await assert.rejects(respond(), /already has a recorded decision/);
    assert.equal((await saved()).status, status);
  });
}

test('decline and request changes still record the requested action', async () => {
  assert.deepEqual(await respond('decline', {}, TOKEN, CHANGE, '  Please revise  '), { success: true, status: 'Declined' });
  assert.equal((await saved()).decline_reason, 'Please revise');
  assert.equal((await saved()).next_follow_up_date, null);
  await db.query("update public.change_orders set status='Viewed' where id=$1", [CHANGE]);
  assert.deepEqual(await respond('request_changes', {}, TOKEN, CHANGE, '  Different material  '), { success: true, status: 'Pending Review' });
  assert.equal((await db.query('select message from public.change_order_change_requests')).rows[0].message, 'Different material');
  assert.deepEqual((await notifications()).map(row => row.event), ['change_order_requested']);
});

test('anonymous approvals only work through the token-checked function', async () => {
  await db.exec('set local role anon');
  await assert.rejects(db.query("update public.change_orders set status='Approved' where id=$1", [CHANGE]), /permission denied/);
  assert.deepEqual(await respond(), { success: true, status: 'Approved' });
  await db.exec('reset role');
  assert.equal((await saved()).status, 'Approved');
  assert.equal((await db.query("select has_function_privilege('public','public.respond_to_public_change_order(uuid,text,text,jsonb,text)','execute') as allowed")).rows[0].allowed, false);
});
