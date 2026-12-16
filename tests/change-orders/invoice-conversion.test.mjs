import test, { before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const id = n => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const COMPANY=id(1), OTHER_COMPANY=id(2), OWNER=id(3), OTHER_OWNER=id(4), LIMITED=id(5), INACTIVE=id(6);
const CLIENT=id(10), OTHER_CLIENT=id(11), PROJECT=id(12), CHANGE=id(20), PHASE=id(30), OPTIONAL_PHASE=id(31);
const migration=await readFile(new URL('../../supabase/migrations/20261216191636_atomic_change_order_invoice_conversion.sql',import.meta.url),'utf8');
let db;
before(async()=>{
  db=new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create table companies(id uuid primary key,settings jsonb,next_invoice_number integer,invoice_number_prefix text);
    create table profiles(id uuid primary key,company_id uuid,is_active boolean,permissions jsonb);
    create schema app_review_private;
    create function app_review_private.module_allowed(module text) returns boolean language sql stable security definer set search_path='' as $$
      select coalesce((select permissions is null or permissions ? module from public.profiles where id=auth.uid() and is_active is distinct from false),false) $$;
    create table clients(id uuid primary key,company_id uuid,site_address text,billing_address text);
    create table projects(id uuid primary key,company_id uuid,client_id uuid,site_address text);
    create table change_orders(id uuid primary key,company_id uuid,client_id uuid,project_id uuid,status text,
      client_selected_items_json text,subtotal numeric,tax numeric,total numeric,terms text,next_follow_up_date date);
    create table change_order_phases(id uuid primary key,company_id uuid,change_order_id uuid,phase_name text,
      scope_of_work text,sort_order integer,is_optional boolean,default_selected boolean);
    create table change_order_line_items(id uuid primary key,company_id uuid,change_order_id uuid,phase_id uuid,name text,
      description text,quantity numeric,unit text,unit_price numeric,taxable boolean,display_order integer,
      is_optional boolean,default_selected boolean,photo_url text,finish_colour text);
    create table invoices(id uuid primary key default gen_random_uuid(),company_id uuid,client_id uuid,project_id uuid,
      change_order_id uuid,invoice_number text,status text,created_at timestamptz default now(),issue_date date,due_date date,
      due_terms text,site_address text,billing_address text,subtotal numeric,tax numeric,total numeric,amount_paid numeric,
      balance_due numeric,deposit_amount numeric,has_payment_schedule boolean,notes text,show_notes boolean);
    create table invoice_phases(id uuid primary key default gen_random_uuid(),company_id uuid,invoice_id uuid references invoices(id),
      phase_name text,scope_of_work text,sort_order integer);
    create table invoice_line_items(id uuid primary key default gen_random_uuid(),company_id uuid,invoice_id uuid references invoices(id),
      phase_id uuid references invoice_phases(id),name text,description text,quantity numeric,unit text,unit_price numeric,
      taxable boolean,line_total numeric,amount numeric,display_order integer,photo_url text,finish_colour text);
  `);
  await db.exec(migration);
  await db.query("insert into companies values($1,'{}',1001,'INV-'),($2,'{}',1001,'OTHER-')",[COMPANY,OTHER_COMPANY]);
  await db.query('insert into profiles values($1,$2,true,null),($3,$4,true,null),($5,$2,true,$6),($7,$2,false,null)',[OWNER,COMPANY,OTHER_OWNER,OTHER_COMPANY,LIMITED,JSON.stringify(['change_orders']),INACTIVE]);
  await db.query("insert into clients values($1,$2,'Client site','Client billing'),($3,$4,'Other site','Other billing')",[CLIENT,COMPANY,OTHER_CLIENT,OTHER_COMPANY]);
  await db.query("insert into projects values($1,$2,$3,'Project site')",[PROJECT,COMPANY,CLIENT]);
  await db.query("insert into change_orders values($1,$2,null,$3,'Approved',null,365,18.25,383.25,'Approved terms','2026-12-18')",[CHANGE,COMPANY,PROJECT]);
  await db.query("insert into change_order_phases values($1,$2,$3,'Required scope','Scope text',0,false,true),($4,$2,$3,'Optional scope','Option',1,true,false)",[PHASE,COMPANY,CHANGE,OPTIONAL_PHASE]);
  await db.query(`insert into change_order_line_items values
    ($1,$2,$3,$4,'Material','Description',2,'ea',100,true,0,false,true,'https://example.invalid/photo.jpg','Chrome'),
    ($5,$2,$3,$4,'Default option','',3,'ea',10,true,1,true,true,null,null),
    ($6,$2,$3,$7,'Optional phase item','',1,'ea',1000,true,0,false,true,null,null),
    ($8,$2,$3,$4,'Zero quantity','',0,'ea',20,false,2,false,true,null,null)`,
  [id(40),COMPANY,CHANGE,PHASE,id(41),id(42),OPTIONAL_PHASE,id(43)]);
  const query=db.query.bind(db);
  db.query=async(...args)=>{
    await query('savepoint conversion_test_query');
    try {const result=await query(...args);await query('release savepoint conversion_test_query');return result;}
    catch(error){await query('rollback to savepoint conversion_test_query');await query('release savepoint conversion_test_query');throw error;}
  };
});
after(async()=>{await db?.close();});
beforeEach(async()=>{await db.exec('begin');await db.query("select set_config('request.jwt.claim.sub',$1,true)",[OWNER]);});
afterEach(async()=>{await db.exec('rollback');});
const convert=async(change=CHANGE)=>(await db.query('select public.convert_change_order_to_invoice($1) as invoice',[change])).rows[0].invoice;
const invoice=async()=>(await db.query('select * from invoices where change_order_id=$1',[CHANGE])).rows[0];
const status=async()=>(await db.query('select status from change_orders where id=$1',[CHANGE])).rows[0].status;
const sequence=async()=>(await db.query('select next_invoice_number from companies where id=$1',[COMPANY])).rows[0].next_invoice_number;

test('conversion copies a complete draft with the project client and approved totals',async()=>{
  const result=await convert();
  assert.equal(result.reused,false);assert.equal(result.phase_count,1);assert.equal(result.line_item_count,3);
  const saved=await invoice();
  assert.equal(saved.id,result.id);assert.equal(saved.client_id,CLIENT);assert.equal(saved.project_id,PROJECT);
  assert.equal(saved.status,'Draft');assert.equal(saved.invoice_number,'INV-1001');assert.equal(saved.site_address,'Project site');
  assert.equal(saved.billing_address,'Client billing');assert.equal(saved.notes,'Approved terms');
  assert.equal(Number(saved.subtotal),365);assert.equal(Number(saved.tax),18.25);assert.equal(Number(saved.total),383.25);
  assert.equal(Number(saved.balance_due),383.25);assert.equal(Number(saved.amount_paid),0);
  const items=(await db.query('select * from invoice_line_items order by display_order')).rows;
  assert.deepEqual(items.map(item=>item.name),['Material','Default option','Zero quantity']);
  assert.equal(items[0].photo_url,'https://example.invalid/photo.jpg');assert.equal(items[0].finish_colour,'Chrome');
  assert.equal(Number(items[0].amount),200);assert.equal(Number(items[2].quantity),0);
  assert.equal((await db.query('select scope_of_work from invoice_phases')).rows[0].scope_of_work,'Scope text');
  assert.equal(await status(),'Invoiced');assert.equal(await sequence(),1002);
  assert.equal((await db.query('select next_follow_up_date from change_orders where id=$1',[CHANGE])).rows[0].next_follow_up_date,null);
});
test('repeated conversion opens the same invoice without another sequence increment',async()=>{
  const first=await convert(),second=await convert();
  assert.equal(second.id,first.id);assert.equal(second.reused,true);assert.equal(await sequence(),1002);
  assert.equal((await db.query('select count(*)::int n from invoices')).rows[0].n,1);
});
test('saved selections include the selected optional phase and exclude an unselected item',async()=>{
  await db.query('update change_orders set client_selected_items_json=$1 where id=$2',[JSON.stringify({[OPTIONAL_PHASE]:true,[id(41)]:false}),CHANGE]);
  const result=await convert();assert.equal(result.phase_count,2);assert.equal(result.line_item_count,3);
  const names=(await db.query('select name from invoice_line_items')).rows.map(item=>item.name);
  assert.ok(names.includes('Optional phase item'));assert.ok(!names.includes('Default option'));
});
test('direct client links also work without a project',async()=>{
  await db.query('update change_orders set client_id=$1,project_id=null where id=$2',[CLIENT,CHANGE]);
  await convert();assert.equal((await invoice()).client_id,CLIENT);assert.equal((await invoice()).site_address,'Client site');
});
test('invoice numbering skips occupied numbers',async()=>{
  await db.query("insert into invoices(company_id,invoice_number,status) values($1,'INV-1001','Draft')",[COMPANY]);
  assert.equal((await convert()).invoice_number,'INV-1002');assert.equal(await sequence(),1003);
});
test('a prior void invoice does not prevent creating a replacement draft',async()=>{
  await db.query("insert into invoices(company_id,change_order_id,invoice_number,status) values($1,$2,'INV-1001','Void')",[COMPANY,CHANGE]);
  assert.equal((await convert()).invoice_number,'INV-1002');
});
test('an incomplete existing invoice is reported instead of duplicated',async()=>{
  await db.query("insert into invoices(company_id,change_order_id,invoice_number,status) values($1,$2,'INV-1001','Draft')",[COMPANY,CHANGE]);
  await assert.rejects(convert(),/incomplete invoice/);assert.equal(await status(),'Approved');assert.equal(await sequence(),1001);
  assert.equal((await db.query('select count(*)::int n from invoices')).rows[0].n,1);
});
for(const trigger of ["raise exception 'Synthetic item failure';",'return null;']){
  test(`failed child copying rolls back the invoice and source status: ${trigger}`,async()=>{
    await db.exec(`create function public.fail_invoice_item() returns trigger language plpgsql as $$ begin ${trigger} end $$;
      create trigger fail_item before insert on invoice_line_items for each row execute function public.fail_invoice_item();`);
    await assert.rejects(convert(),/Synthetic item failure|conversion validation failed/);
    assert.equal(await invoice(),undefined);assert.equal(await status(),'Approved');assert.equal(await sequence(),1001);
    assert.equal((await db.query('select count(*)::int n from invoice_phases')).rows[0].n,0);
  });
}
for(const sourceStatus of ['Draft','Sent','Viewed','Declined','Pending Review']){
  test(`a ${sourceStatus} change order cannot be converted`,async()=>{
    await db.query('update change_orders set status=$1 where id=$2',[sourceStatus,CHANGE]);
    await assert.rejects(convert(),/Approve this change order/);assert.equal(await invoice(),undefined);
  });
}
for(const actor of [OTHER_OWNER,LIMITED,INACTIVE,'']){
  test(`a foreign, restricted, inactive or signed-out actor is blocked: ${actor}`,async()=>{
    await db.query("select set_config('request.jwt.claim.sub',$1,true)",[actor]);
    await assert.rejects(convert(),/not found|access are required|Sign in/);assert.equal(await invoice(),undefined);
  });
}
test('anonymous users cannot execute the conversion RPC',async()=>{
  await db.exec('set local role anon');await assert.rejects(convert(),/permission denied/);await db.exec('reset role');
});
test('a client or project from another company cannot be copied',async()=>{
  await db.query('update change_orders set client_id=$1 where id=$2',[OTHER_CLIENT,CHANGE]);
  await assert.rejects(convert(),/Link this change order/);assert.equal(await invoice(),undefined);
  await db.query('update projects set company_id=$1 where id=$2',[OTHER_COMPANY,PROJECT]);
  await assert.rejects(convert(),/linked project is unavailable/);
});
test('missing client and empty scope leave no partial invoice',async()=>{
  await db.exec('update projects set client_id=null');await assert.rejects(convert(),/Link this change order/);
  await db.query('update projects set client_id=$1',[CLIENT]);await db.exec('delete from change_order_line_items');
  await assert.rejects(convert(),/no included phases or line items/);assert.equal(await invoice(),undefined);
});
for(const selections of ['not json','null','[]',JSON.stringify({[id(41)]:'yes'}),JSON.stringify({[id(99)]:true})]){
  test(`invalid saved selections are rejected before creating an invoice: ${selections}`,async()=>{
    await db.query('update change_orders set client_selected_items_json=$1',[selections]);
    await assert.rejects(convert(),/json|selections|options/);assert.equal(await invoice(),undefined);
  });
}
