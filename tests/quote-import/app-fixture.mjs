import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const mock = `
  const settings = {tax_rate:5,default_margin:20,quote_intro:'',quote_client_message:'',default_terms:'',currency:'CAD'};
  export const useAuth = () => ({profile:{id:'user-fixture',company_id:'company-fixture',role:'admin'},settings});
  window.fixtureDb = {companies:[{id:'company-fixture',name:'Example Contractor',settings}],quotes:[],quote_phases:[],quote_line_items:[],phase_templates:[]};
  window.fixtureWrites = [];
  export const supabase = {
    from(table) {
      let action='select', payload, single=false;
      const filters=[];
      const chain = {
        select(){return chain}, eq(key,value){filters.push([key,value]);return chain}, order(){return chain}, limit(){return chain},
        single(){single=true;return chain}, maybeSingle(){single=true;return chain},
        insert(value){action='insert';payload=value;return chain}, update(value){action='update';payload=value;return chain}, delete(){action='delete';return chain},
        then(resolve,reject){
          return Promise.resolve().then(()=>{
            const rows=window.fixtureDb[table] ||= [];
            const matches=row=>filters.every(([key,value])=>row[key]===value);
            let data;
            if(action==='insert') {
              data=(Array.isArray(payload)?payload:[payload]).map(row=>({...row,id:crypto.randomUUID(),created_at:new Date().toISOString()}));
              rows.push(...data);
            } else if(action==='update') {data=rows.filter(matches);data.forEach(row=>Object.assign(row,payload));}
            else if(action==='delete') {data=rows.filter(matches);window.fixtureDb[table]=rows.filter(row=>!matches(row));}
            else data=rows.filter(matches);
            if(action!=='select') window.fixtureWrites.push({table,action,payload});
            return {data:single?data[0]||null:data,error:null};
          }).then(resolve,reject);
        }
      };
      return chain;
    },
    functions:{invoke:async()=>({data:null,error:null})},rpc:async()=>({data:[],error:null})
  };
`;

export async function buildAppFixture() {
  const result = await build({
    stdin: {
      resolveDir: root, sourcefile: 'quote-import-app-fixture.jsx', loader: 'jsx',
      contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {createBrowserRouter,RouterProvider} from 'react-router-dom';
        import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
        import {Toaster} from 'sonner';
        import Templates from './src/pages/Templates.jsx';
        import QuoteBuilder from './src/pages/QuoteBuilder.jsx';
        const router=createBrowserRouter([{path:'/QuoteBuilder',element:<QuoteBuilder/>},{path:'*',element:<Templates/>}]);
        createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><RouterProvider router={router}/><Toaster/></QueryClientProvider>);
      `,
    },
    bundle: true, write: false, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env.VITE_SUPABASE_URL': '"https://example.supabase.co"', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '"test-key"' },
    alias: { '@': `${root}/src` },
    plugins: [{
      name: 'quote-import-fixture-data',
      setup(builder) {
        builder.onResolve({ filter: /(AuthContext|supabaseClient)(\.jsx?)?$/ }, () => ({ path: 'mock-data', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: mock, loader: 'js' }));
      },
    }],
  });
  return result.outputFiles[0].text;
}
