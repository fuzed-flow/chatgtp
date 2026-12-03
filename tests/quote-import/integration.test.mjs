import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { buildAppFixture } from './app-fixture.mjs';

const bundle = await buildAppFixture();
const until = async check => {
  for (let i = 0; i < 150; i += 1) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(check(), 'App reached the expected state');
};

async function fixture() {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'https://fixture.example/Templates', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false;
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.crypto.randomUUID = randomUUID;
  dom.window.Request = Request;
  dom.window.Response = Response;
  dom.window.Headers = Headers;
  dom.window.AbortController = AbortController;
  dom.window.AbortSignal = AbortSignal;
  dom.window.eval(bundle);
  const document = dom.window.document;
  const button = text => [...document.querySelectorAll('button')].find(entry => entry.textContent.trim() === text);
  await until(() => button('Import Quote Template'));
  return {
    dom, document, button, errors,
    async upload(csv) {
      const input = document.querySelector('#quote-spreadsheet-file');
      Object.defineProperty(input, 'files', { configurable: true, value: [new dom.window.File([csv], 'Bathroom.csv', { type: 'text/csv' })] });
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await until(() => button('Preview Import'));
      button('Preview Import').click();
      await until(() => document.body.textContent.includes('Review import'));
    },
  };
}

const sample = 'Phase/Room,Item Name,Description,Quantity,Material Cost,Labour Cost,Unit Selling Price,Taxable,Optional\nBathroom,Tile,Install tile,2,10,20,50,Yes,No\nBathroom,Painting,Prepare walls,1,20,40,100,Yes,Yes';

test('a quote spreadsheet goes from Templates through preview and the real builder save without losing prices or cost breakdowns', async () => {
  const view = await fixture();
  try {
    view.button('Import Quote Template').click();
    await until(() => view.document.querySelector('#quote-spreadsheet-file'));
    assert.match(view.dom.window.location.search, /is_template=true/);
    await view.upload(sample);
    assert.equal(view.dom.window.fixtureWrites.length, 0);
    view.button('Add to Editor').click();
    await until(() => !view.document.querySelector('[role="dialog"]'));
    assert.equal(view.dom.window.fixtureWrites.length, 0);
    assert.ok(view.button('Save Template'));
    view.button('Save Template').click();
    await until(() => view.dom.window.fixtureDb.quote_line_items.length === 2);
    await until(() => view.button('Import Quote Template'));
    const db = view.dom.window.fixtureDb;
    assert.equal(db.quotes.length, 1);
    assert.equal(db.quotes[0].title, 'Bathroom');
    assert.equal(db.quotes[0].is_template, true);
    assert.equal(db.quotes[0].company_id, 'company-fixture');
    assert.equal(db.quotes[0].subtotal, 100);
    assert.equal(db.quotes[0].tax, 5);
    assert.equal(db.quotes[0].total, 105);
    assert.equal(db.quote_phases[0].phase_name, 'Bathroom');
    const tile = db.quote_line_items[0];
    assert.deepEqual([tile.quantity, tile.unit_cost, tile.material_cost, tile.labor_cost, tile.unit_price], [2, 30, 10, 20, 50]);
    assert.equal(db.quote_line_items[1].is_optional, true);
    assert.equal(db.quote_line_items[1].default_selected, false);
    assert.deepEqual(view.errors, []);
  } finally { view.dom.window.close(); }
});

test('a phase spreadsheet opens the populated phase editor and saves a reusable phase template', async () => {
  const view = await fixture();
  try {
    view.document.querySelector('[role="tab"][value="phase"]')?.click();
    const tab = [...view.document.querySelectorAll('[role="tab"]')].find(entry => entry.textContent === 'Phase/Room Templates');
    tab.dispatchEvent(new view.dom.window.MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: false }));
    await until(() => view.button('Import Phase Template'));
    view.button('Import Phase Template').click();
    await until(() => view.document.querySelector('#quote-spreadsheet-file'));
    await view.upload(sample);
    assert.equal(view.dom.window.fixtureWrites.length, 0);
    view.button('Continue to Phase Editor').click();
    await until(() => view.button('Save Template'));
    assert.match(view.document.querySelector('[role="dialog"]').textContent, /New Phase Template/);
    view.button('Save Template').closest('form').dispatchEvent(new view.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => view.dom.window.fixtureDb.phase_templates.length === 1);
    const saved = view.dom.window.fixtureDb.phase_templates[0];
    assert.equal(saved.company_id, 'company-fixture');
    assert.equal(saved.template_name, 'Bathroom');
    assert.equal(saved.phase_name, 'Bathroom');
    const items = JSON.parse(saved.line_items_json);
    assert.deepEqual([items[0].quantity, items[0].unit_cost, items[0].material_cost, items[0].labor_cost, items[0].unit_price], [2, 30, 10, 20, 50]);
    assert.equal(items[1].is_optional, true);
    assert.equal(items[1].default_selected, false);
    assert.deepEqual(view.errors, []);
  } finally { view.dom.window.close(); }
});
