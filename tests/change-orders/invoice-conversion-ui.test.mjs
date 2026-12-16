import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { JSDOM, VirtualConsole } from 'jsdom';
import { build } from 'esbuild';

const virtualConsole=new VirtualConsole();
virtualConsole.on('jsdomError',error=>{if(!error.message.includes('navigation'))throw error;});
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://app.fuzedflow.test/ChangeOrderBuilder?id=change',virtualConsole});
globalThis.window=dom.window;
globalThis.document=dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT=true;

const require=createRequire(import.meta.url);
const pages=['ChangeOrderBuilder','ChangeOrderView'];
const sources=await Promise.all(pages.map(page=>readFile(new URL(`../../src/pages/${page}.jsx`,import.meta.url),'utf8')));
const components={};
for(const page of pages){
  const bundle=await build({entryPoints:[fileURLToPath(new URL(`../../src/pages/${page}.jsx`,import.meta.url))],bundle:true,write:false,
    platform:'node',format:'cjs',logLevel:'silent',plugins:[{name:'conversion-screen-fixture',setup(builder){
      builder.onResolve({filter:/.*/},args=>{
        if(args.kind==='entry-point')return;
        if(args.path==='react')return {path:'react',external:true};
        if(args.path.includes('changeOrderInvoiceConversion'))return {path:fileURLToPath(new URL('../../src/lib/changeOrderInvoiceConversion.js',import.meta.url))};
        return {path:args.path,namespace:'fixture'};
      });
      builder.onLoad({filter:/.*/,namespace:'fixture'},args=>{
        const prelude='const f=globalThis.__coInvoiceFixture; const React=f.React;';
        let body;
        if(args.path.includes('supabaseClient'))body='export const supabase=f.supabase;';
        else if(args.path==='@tanstack/react-query')body='export const useQuery=options=>f.query(options); export const useQueryClient=()=>f.queryClient; export const useMutation=()=>({mutate(){}});';
        else if(args.path.includes('AuthContext'))body='export const useAuth=()=>({profile:{company_id:"company"},settings:{}});';
        else if(args.path==='react-router-dom')body='export const useNavigate=()=>path=>f.navigation.push(path);';
        else if(args.path.includes('useDocumentChanges'))body='export const useDocumentChanges=()=>({isDirty:f.dirty,markDirty(){},markSaved(){},getRevision:()=>0,hasUnsavedChanges:()=>f.dirty}); export function useDocumentState(value){const [state,setState]=React.useState(value);return [state,setState,setState];}';
        else if(args.path.includes('usePhaseManagement'))body='export const usePhaseFunctions=()=>({duplicatePhase(){},reorderLineItems(){},reorderPhases(){}});';
        else if(args.path.includes('phaseOrdering'))body='export const normalizePhaseOrder=value=>value;';
        else if(args.path.includes('projectPhotoLimits'))body='export const validateProjectPhotoUpload=()=>null;';
        else if(args.path.includes('documentActivity'))body='export const notifyDocumentActivity=async()=>{};';
        else if(args.path==='sonner')body='export const toast=f.toast;';
        else if(args.path==='date-fns')body='export const format=()=>"2026-12-16";';
        else if(args.path.includes('formatCurrency'))body='export const formatCurrencyUSD=value=>String(value);';
        else if(args.path.includes('PDFGenerator'))body='export const generateQuotePDF=async()=>{};';
        else {
          const imports=sources.flatMap(source=>source.split('\n').filter(line=>line.includes(`from "${args.path}"`)||line.includes(`from '${args.path}'`)));
          const names=[...new Set(imports.flatMap(line=>(line.match(/\{([^}]+)\}/)?.[1]||'').split(',').map(name=>name.trim()).filter(Boolean)))];
          const component=name=>args.path==='lucide-react'||args.path.includes('dnd')||name==='DialogTrigger'?'()=>null':
            name==='Dialog'?'props=>props.open?React.createElement("div",null,props.children):null':
            name==='Button'?'props=>React.createElement("button",{onClick:props.onClick,disabled:props.disabled},props.children)':
            'props=>React.createElement("div",null,props.children)';
          body='export default ()=>null;'+names.map(name=>`export const ${name}=${component(name)};`).join('');
        }
        return {loader:'js',contents:prelude+body};
      });
    }}]});
  // The mocked modules delegate to the active fixture at component render time.
  components[page]=()=>{const module={exports:{}};new Function('require','module','exports',bundle.outputFiles[0].text)(require,module,module.exports);return module.exports.default;};
}

function fixture({status='Approved',dirty=false,rpc}={}){
  const calls=[],navigation=[],messages=[],invalidations=[];
  const change={id:'change',company_id:'company',project_id:'project',title:'Materials',status,change_order_number:'CO-TEST',subtotal:100,tax:5,total:105};
  const phase={id:'phase',change_order_id:'change',phase_name:'Materials',sort_order:0,is_optional:false};
  const item={id:'item',phase_id:'phase',name:'Fixture',quantity:1,unit_price:100,taxable:true};
  const values={'change-order':change,'change_order':change,'company':{id:'company',settings:{}},'change-order-phases':[phase],'change_order_phases':[phase],
    'change-order-items':[item],'change_order_items':[item],'change-order-projects':[],'products':[],'client':{id:'client',name:'Homeowner'}};
  const f={React,dirty,calls,navigation,messages,invalidations,
    query:({queryKey})=>({data:values[queryKey[0]],isFetched:true,isError:false,refetch:async()=>{}}),
    queryClient:{invalidateQueries:async options=>invalidations.push(options.queryKey)},
    supabase:{rpc:async(name,args)=>{calls.push({name,args});return rpc?rpc():{data:{id:'invoice',reused:false},error:null};},from(){throw new Error('Conversion must not write tables from the browser');}},
    toast:Object.fromEntries(['success','error','info','loading','dismiss'].map(kind=>[kind,(message)=>{messages.push({kind,message});return 'toast';}]))};
  globalThis.__coInvoiceFixture=f;
  window.history.replaceState({},'','/ChangeOrderBuilder?id=change');
  window.confirm=()=>true;
  return f;
}
const button=(root,label)=>[...root.container.querySelectorAll('button')].find(node=>node.textContent.includes(label));
async function render(page){const container=document.createElement('div');document.body.append(container);const root=createRoot(container);
  await act(async()=>{root.render(React.createElement(components[page]()));});
  return {container,unmount(){act(()=>root.unmount());container.remove();}};
}
async function click(node){assert.ok(node,'Expected button');await act(async()=>{node.click();await new Promise(resolve=>setImmediate(resolve));});}
async function convertButton(root){await click(button(root,'Actions'));return button(root,'Convert to Invoice');}

test('builder conversion creates a draft through the RPC and opens the invoice builder',async()=>{
  const f=fixture(),root=await render('ChangeOrderBuilder');
  try {await click(await convertButton(root));assert.deepEqual(f.calls,[{name:'convert_change_order_to_invoice',args:{p_change_order_id:'change'}}]);
    assert.deepEqual(f.navigation,['/InvoiceBuilder?id=invoice']);assert.ok(f.invalidations.some(key=>key[0]==='invoices'));}
  finally{root.unmount();}
});
test('the builder keeps unsaved edits and does not create an invoice',async()=>{
  const f=fixture({dirty:true}),root=await render('ChangeOrderBuilder');
  try {await click(await convertButton(root));assert.equal(f.calls.length,0);assert.ok(f.messages.some(message=>message.kind==='error'&&/Save your changes/.test(message.message)));}
  finally{root.unmount();}
});
test('conversion failures show the error and keep the user on the change order',async()=>{
  const f=fixture({rpc:async()=>({data:null,error:{message:'Client unavailable'}})}),root=await render('ChangeOrderBuilder');
  try {await click(await convertButton(root));assert.equal(f.navigation.length,0);assert.ok(f.messages.some(message=>message.kind==='error'&&/Client unavailable/.test(message.message)));}
  finally{root.unmount();}
});
test('rapid repeated clicks only start one conversion',async()=>{
  let resolve;const f=fixture({rpc:()=>new Promise(done=>{resolve=done;})}),root=await render('ChangeOrderBuilder');
  try {const convert=await convertButton(root);await act(async()=>{convert.click();convert.click();});assert.equal(f.calls.length,1);
    await act(async()=>{resolve({data:{id:'invoice'},error:null});await new Promise(done=>setImmediate(done));});assert.equal(f.navigation.length,1);}
  finally{root.unmount();}
});
for(const status of ['Draft','Sent','Viewed']){
  test(`the builder conversion action is disabled for ${status} change orders`,async()=>{
    fixture({status});const root=await render('ChangeOrderBuilder');try {assert.equal((await convertButton(root)).disabled,true);}finally{root.unmount();}
  });
}
test('the change order view uses the same conversion RPC',async()=>{
  const f=fixture(),root=await render('ChangeOrderView');
  try {await click(button(root,'Convert to Invoice'));await click(button(root,'Create Draft Invoice'));
    assert.equal(f.calls.length,1);assert.equal(f.calls[0].name,'convert_change_order_to_invoice');assert.ok(f.messages.some(message=>message.kind==='success'&&message.message==='Draft invoice created.'));}
  finally{root.unmount();}
});
test('an invoiced change order opens its existing draft from the builder',async()=>{
  const f=fixture({status:'Invoiced',rpc:async()=>({data:{id:'existing',reused:true},error:null})}),root=await render('ChangeOrderBuilder');
  try {await click(button(root,'Actions'));await click(button(root,'Open Invoice'));assert.deepEqual(f.navigation,['/InvoiceBuilder?id=existing']);}
  finally{root.unmount();}
});
test('the change order view opens an existing invoice without another creation dialog',async()=>{
  const f=fixture({status:'Invoiced',rpc:async()=>({data:{id:'existing',reused:true},error:null})}),root=await render('ChangeOrderView');
  try {await click(button(root,'Open Invoice'));assert.equal(f.calls.length,1);
    assert.ok(f.messages.some(message=>message.kind==='success'&&message.message==='Opening the existing invoice.'));
    assert.equal(button(root,'Create Draft Invoice'),undefined);}
  finally{root.unmount();}
});
