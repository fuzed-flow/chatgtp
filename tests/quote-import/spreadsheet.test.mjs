import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { IMPORT_FIELDS, IMPORT_LIMITS, buildQuoteSpreadsheetImport, createQuoteImportDownload, getSheetTable, readQuoteSpreadsheet, suggestColumnMapping, suggestHeaderRow } from '../../src/lib/quoteSpreadsheet.js';

const csv = text => new File([text], 'Bathroom.csv', { type: 'text/csv' });
async function fromCSV(text, options = {}) {
  const workbook = await readQuoteSpreadsheet(csv(text));
  const table = getSheetTable(workbook.sheets[0]);
  return buildQuoteSpreadsheetImport(table, suggestColumnMapping(table.headers), options);
}

test('CSV preserves quoted multiline descriptions, cost breakdowns, tax flags and phase order', async () => {
  const result = await fromCSV('\uFEFFPhase/Room,Item Name,Description,Quantity,Unit,Material Cost,Labour Cost,Unit Selling Price,Taxable,Optional,Selected by Default\r\nBathroom,Tile,"Supply tile, grout\nand installation",2,sq ft,10.25,20.50,"$1,250.50",No,No,No\r\n,Painting,Prep and paint,1,ea,20,30,100,Yes,Yes,No\r\nKitchen,Plumbing,Install sink,1,ea,0,50,200,Yes,Yes,Yes\r\nBathroom,Trim,Fit trim,4,lf,2,3,10,Yes,No,No\r\n');
  assert.deepEqual(result.errors, []);
  assert.equal(result.itemCount, 4);
  assert.deepEqual(result.phases.map(phase => [phase.phase_name, phase.sort_order]), [['Bathroom', 0], ['Kitchen', 1]]);
  const tile = result.phases[0].items[0];
  assert.equal(tile.description, 'Supply tile, grout\nand installation');
  assert.equal(tile.quantity, 2);
  assert.equal(tile.unit, 'sqft');
  assert.equal(tile.material_cost, 10.25);
  assert.equal(tile.labor_cost, 20.5);
  assert.equal(tile.unit_cost, 30.75);
  assert.equal(tile.unit_price, 1250.5);
  assert.equal(tile.taxable, false);
  assert.equal(result.phases[0].items[1].default_selected, false);
  assert.equal(result.subtotal, 2741);
  assert.equal(result.cost, 131.5);
  assert.equal(result.optionalCount, 2);
});

test('headers can be detected below a title and changed without losing physical error row numbers', async () => {
  const workbook = await readQuoteSpreadsheet(csv('Bathroom Renovation,,,\nPrepared for homeowner,,,\nRoom,Item,Qty,Rate\nBathroom,Painting,zero,100'));
  assert.equal(suggestHeaderRow(workbook.sheets[0].rows), 2);
  const table = getSheetTable(workbook.sheets[0]);
  const result = buildQuoteSpreadsheetImport(table, suggestColumnMapping(table.headers));
  assert.equal(result.errors[0].row, 4);
  assert.match(result.errors[0].message, /Quantity/);
});

test('semicolon-delimited CSV and header aliases can be matched', async () => {
  const result = await fromCSV('Section;Product;Qty;UOM;Cost;Rate;Is Taxable\nBathroom;Demo;1;each;100;200;false');
  assert.deepEqual(result.errors, []);
  assert.equal(result.phases[0].items[0].unit_cost, 100);
  assert.equal(result.phases[0].items[0].taxable, false);
});

test('missing optional columns use documented defaults and missing prices are flagged', async () => {
  const result = await fromCSV('Item Name\nDemo', { mode: 'phase', name: 'Standard Bathroom' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.phases[0].phase_name, 'Standard Bathroom');
  const item = result.phases[0].items[0];
  assert.deepEqual([item.quantity, item.unit, item.unit_cost, item.unit_price, item.taxable, item.is_optional], [1, 'ea', 0, 0, true, false]);
  assert.equal(result.warnings.length, 1);
});

test('invalid rows are reported and block import rather than silently becoming zeros', async () => {
  const result = await fromCSV('Item Name,Quantity,Unit Selling Price,Taxable\nDemo,0,100,Yes\nPlumbing,1,not a price,Yes\nPainting,1,100,sometimes\nTotal,1,200,Yes\n,1,50,Yes\nTile,-2,10,Yes\nTrim,1,"1,50",Yes');
  assert.equal(result.errors.length, 7);
  assert.equal(result.itemCount, 0);
  assert.deepEqual(result.errors.map(issue => issue.row), [2, 3, 4, 5, 6, 7, 8]);
});

test('zero prices are preserved, conflicting costs and unsupported units are rejected', async () => {
  const result = await fromCSV('Item Name,Quantity,Unit,Material Cost,Labour Cost,Unit Cost,Unit Selling Price\nIncluded,1,ea,0,0,0,0\nConflict,1,ea,2,3,10,20\nUnit,1,unicorn,0,0,0,20');
  assert.equal(result.itemCount, 1);
  assert.equal(result.phases[0].items[0].unit_price, 0);
  assert.equal(result.warnings.length, 0);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0].message, /must equal/);
  assert.match(result.errors[1].message, /Unit must/);
});

test('an unquoted comma in a CSV amount cannot silently turn a 1,000 selling price into 1', async () => {
  const result = await fromCSV('Item,Quantity,Price\nTile,1,$1,000');
  assert.equal(result.itemCount, 0);
  assert.match(result.errors[0].message, /more values than column headers/);
});

test('phase imports reject files with multiple rooms', async () => {
  const result = await fromCSV('Room,Item,Price\nBathroom,Tile,100\nKitchen,Painting,100', { mode: 'phase' });
  assert.match(result.errors[0].message, /only one phase/);
});

test('blank rows are ignored and inconsistent phase scopes are reported', async () => {
  const result = await fromCSV('Room,Phase Scope,Item,Price\nBathroom,First scope,Demo,100\n,,,\nbathroom,Different scope,Tile,200');
  assert.equal(result.itemCount, 1);
  assert.equal(result.errors[0].row, 4);
  assert.match(result.errors[0].message, /conflicting scope/);
});

test('required, duplicate and unavailable column matches are rejected', () => {
  const table = { headers: ['Item', 'Price'], rows: [{ cells: ['Demo', 100], rowNumber: 2 }] };
  assert.match(buildQuoteSpreadsheetImport(table, {}).errors[0].message, /Item Name/);
  assert.match(buildQuoteSpreadsheetImport(table, { name: '0', unit_price: '0' }).errors[0].message, /only one field/);
  assert.match(buildQuoteSpreadsheetImport(table, { name: '9' }).errors[0].message, /unavailable/);
});

for (const mode of ['quote', 'phase']) {
  test(`${mode} Excel download contains blank, example and instruction sheets and can be uploaded`, async () => {
    const { filename, blob } = await createQuoteImportDownload(mode);
    assert.match(filename, /\.xlsx$/);
    const result = await readQuoteSpreadsheet(new File([blob], filename));
    assert.equal(result.selectedSheet, 0);
    assert.deepEqual(result.sheets.map(sheet => sheet.name), [mode === 'phase' ? 'Phase Import' : 'Quote Import', 'Example', 'Instructions']);
    const blank = getSheetTable(result.sheets[0]);
    assert.deepEqual(blank.headers, IMPORT_FIELDS.map(field => field.label));
    const empty = buildQuoteSpreadsheetImport(blank, suggestColumnMapping(blank.headers), { mode });
    assert.equal(empty.itemCount, 0);
    assert.match(empty.errors[0].message, /No line items/);
    const example = getSheetTable(result.sheets[1]);
    const filled = buildQuoteSpreadsheetImport(example, suggestColumnMapping(example.headers), { mode });
    assert.deepEqual(filled.errors, []);
    assert.equal(filled.itemCount, 3);
    assert.equal(filled.phases.length, mode === 'phase' ? 1 : 2);
  });
}

test('CSV download contains blank headers with a UTF-8 BOM and no example items', async () => {
  const { filename, blob } = await createQuoteImportDownload('quote', 'csv');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [239, 187, 191]);
  const result = await readQuoteSpreadsheet(new File([blob], filename));
  const table = getSheetTable(result.sheets[0]);
  assert.equal(table.headers.length, IMPORT_FIELDS.length);
  assert.ok(table.rows.every(row => row.cells.every(cell => !cell)));
});

test('Excel preserves rich text and formula results; formulas without cached results are rejected', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Data');
  sheet.addRow(['Room', 'Item', 'Qty', 'Price', 'Description']);
  sheet.addRow(['Bathroom', 'Tile', { formula: '1+1', result: 2 }, { formula: '100/2', result: 50 }, { richText: [{ text: 'Supply ' }, { text: 'tile' }] }]);
  sheet.addRow(['Bathroom', 'Painting', 1, { formula: '100/2' }, 'Painting']);
  const result = await readQuoteSpreadsheet(new File([await workbook.xlsx.writeBuffer()], 'formulas.xlsx'));
  const table = getSheetTable(result.sheets[0]);
  const preview = buildQuoteSpreadsheetImport(table, suggestColumnMapping(table.headers));
  assert.equal(preview.itemCount, 1);
  assert.equal(preview.subtotal, 100);
  assert.equal(preview.phases[0].items[0].description, 'Supply tile');
  assert.equal(preview.errors[0].row, 3);
  assert.match(preview.errors[0].message, /Formula has no saved result/);
});

test('unsupported, oversized, empty, malformed and excessive-row files are rejected', async () => {
  await assert.rejects(readQuoteSpreadsheet(new File(['x'], 'quote.xls')), /Choose an Excel/);
  await assert.rejects(readQuoteSpreadsheet({ name: 'large.csv', size: IMPORT_LIMITS.bytes + 1 }), /10 MB/);
  await assert.rejects(readQuoteSpreadsheet(new File([], 'empty.csv')), /empty/);
  await assert.rejects(readQuoteSpreadsheet(new File(['not an xlsx'], 'broken.xlsx')), /could not be opened/);
  await assert.rejects(readQuoteSpreadsheet(csv('Name,Price\n"unterminated,50')), /CSV row/);
  const result = await fromCSV(`Item Name,Price\n${Array.from({ length: 2001 }, () => 'Demo,100').join('\n')}`);
  assert.match(result.errors.at(-1).message, /2,000/);
});
