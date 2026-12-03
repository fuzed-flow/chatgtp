import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import ExcelJS from 'exceljs';
import { createQuoteImportDownload } from '../../src/lib/quoteSpreadsheet.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const bundle = await build({
  stdin: {
    resolveDir: root, sourcefile: 'quote-import-dialog-fixture.jsx', loader: 'jsx',
    contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import QuoteSpreadsheetImportDialog from './src/components/quotes/QuoteSpreadsheetImportDialog.jsx';
      function App() {
        const [open, setOpen] = React.useState(true);
        return <QuoteSpreadsheetImportDialog open={open} onOpenChange={setOpen} mode={window.importMode || 'quote'} onImport={value => { window.imported = value; }} />;
      }
      createRoot(document.getElementById('root')).render(<App />);
    `,
  },
  bundle: true, write: false, platform: 'browser', format: 'iife',
  define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env.VITE_SUPABASE_URL': '"https://example.supabase.co"', 'import.meta.env.VITE_SUPABASE_ANON_KEY': '"test-key"' },
  alias: { '@': `${root}/src` },
});

const until = async check => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(check(), 'UI reached the expected state');
};

async function fixture(mode = 'quote') {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://fixture.example/Templates', runScripts: 'dangerously', pretendToBeVisual: true });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false;
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.crypto.randomUUID = randomUUID;
  dom.window.TextEncoder = TextEncoder;
  dom.window.TextDecoder = TextDecoder;
  dom.window.importMode = mode;
  dom.window.eval(bundle.outputFiles[0].text);
  await until(() => dom.window.document.querySelector('[role="dialog"]'));
  const document = dom.window.document;
  return {
    dom, document,
    button: text => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === text),
    async upload(text, name = 'Bathroom.csv') {
      const input = document.querySelector('input[type="file"]');
      Object.defineProperty(input, 'files', { configurable: true, value: [new dom.window.File([text], name, { type: 'text/csv' })] });
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await until(() => document.querySelector('#spreadsheet-template-name') || document.querySelector('[role="alert"]'));
    },
  };
}

test('upload, match, preview and confirm preserve imported values and do not save early', async () => {
  const view = await fixture();
  try {
    assert.ok(view.button('Download Excel Template'));
    assert.ok(view.button('CSV Template'));
    assert.equal(view.document.querySelector('input[type="file"]').accept, '.xlsx,.csv');
    await view.upload('Room,Item,Description,Qty,Material Cost,Labour Cost,Custom Rate,Optional\nBathroom,Tile,"Supply, install",2,10,20,50,No\nKitchen,Painting,Paint walls,1,50,25,150,Yes');
    assert.equal(view.document.querySelector('#import-field-name').value, '1');
    const price = view.document.querySelector('#import-field-unit_price');
    price.value = '6';
    price.dispatchEvent(new view.dom.window.Event('change', { bubbles: true }));
    await until(() => price.value === '6');
    assert.equal(view.dom.window.imported, undefined);
    view.button('Preview Import').click();
    await until(() => view.button('Add to Editor'));
    assert.match(view.document.body.textContent, /2 phase\(s\) · 2 item\(s\)/);
    assert.match(view.document.body.textContent, /100\.00/);
    assert.match(view.document.body.textContent, /Optional, excluded/);
    assert.equal(view.button('Add to Editor').disabled, false);
    assert.equal(view.dom.window.imported, undefined);
    view.button('Add to Editor').click();
    await until(() => !!view.dom.window.imported);
    const imported = view.dom.window.imported;
    assert.equal(imported.name, 'Bathroom');
    assert.equal(imported.phases.length, 2);
    assert.equal(imported.phases[0].items[0].description, 'Supply, install');
    assert.equal(imported.phases[0].items[0].unit_cost, 30);
    assert.equal(imported.phases[0].items[0].unit_price, 50);
    assert.equal(imported.phases[1].items[0].is_optional, true);
    await until(() => !view.document.querySelector('[role="dialog"]'));
  } finally { view.dom.window.close(); }
});

test('invalid prices block confirmation and a corrected re-upload can be imported', async () => {
  const view = await fixture();
  try {
    await view.upload('Item,Price\nPainting,invalid');
    view.button('Preview Import').click();
    await until(() => view.button('Add to Editor'));
    assert.equal(view.button('Add to Editor').disabled, true);
    assert.match(view.document.querySelector('[role="alert"]').textContent, /Row 2.*Unit Selling Price/);
    assert.equal(view.dom.window.imported, undefined);
    view.button('Back to Column Matching').click();
    await until(() => view.button('Preview Import'));
    await view.upload('Item,Price\nPainting,100');
    view.button('Preview Import').click();
    await until(() => view.button('Add to Editor'));
    assert.equal(view.document.querySelector('[role="alert"]'), null);
    assert.equal(view.button('Add to Editor').disabled, false);
  } finally { view.dom.window.close(); }
});

test('a phase import displays a clear error when the file contains multiple rooms', async () => {
  const view = await fixture('phase');
  try {
    await view.upload('Room,Item,Price\nBathroom,Tile,100\nKitchen,Painting,200');
    view.button('Preview Import').click();
    await until(() => view.button('Add to Editor'));
    assert.equal(view.button('Add to Editor').disabled, true);
    assert.match(view.document.querySelector('[role="alert"]').textContent, /only one phase\/room/);
  } finally { view.dom.window.close(); }
});

test('a filled downloadable Excel template can be uploaded and previewed through the real dialog', async () => {
  const download = await createQuoteImportDownload('quote');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await download.blob.arrayBuffer());
  workbook.getWorksheet('Quote Import').addRow(['Bathroom', '', 'Tile', 'Supply tile', 2, 'sqft', 10, 20, '', 50, 'Yes', 'No', 'No']);
  const bytes = await workbook.xlsx.writeBuffer();
  const view = await fixture();
  try {
    await view.upload(bytes, download.filename);
    assert.equal(view.document.querySelector('#spreadsheet-worksheet').selectedOptions[0].textContent, 'Quote Import');
    view.button('Preview Import').click();
    await until(() => view.button('Add to Editor'));
    assert.equal(view.button('Add to Editor').disabled, false);
    assert.match(view.document.body.textContent, /1 phase\(s\) · 1 item\(s\)/);
    view.button('Add to Editor').click();
    await until(() => !!view.dom.window.imported);
    assert.equal(view.dom.window.imported.phases[0].items[0].unit_cost, 30);
  } finally { view.dom.window.close(); }
});

test('closing the import dialog does not import any line items', async () => {
  const view = await fixture();
  try {
    await view.upload('Item,Price\nPainting,100');
    view.button('Close').click();
    await until(() => !view.document.querySelector('[role="dialog"]'));
    assert.equal(view.dom.window.imported, undefined);
  } finally { view.dom.window.close(); }
});
