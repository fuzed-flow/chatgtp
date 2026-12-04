import Papa from 'papaparse';
import { loadSpreadsheetRuntime } from './spreadsheetRuntime.js';

export const IMPORT_LIMITS = { bytes: 10 * 1024 * 1024, rows: 2000, columns: 100, phases: 100 };
export const IMPORT_FIELDS = [
  { key: 'phase_name', label: 'Phase/Room', aliases: ['phase', 'room', 'phase name', 'room name', 'phase/room name', 'section'] },
  { key: 'scope_of_work', label: 'Phase Scope', aliases: ['scope of work', 'phase scope of work', 'room scope'] },
  { key: 'name', label: 'Item Name', required: true, aliases: ['name', 'item', 'product', 'product name', 'line item', 'service'] },
  { key: 'description', label: 'Description', aliases: ['item description', 'details'] },
  { key: 'quantity', label: 'Quantity', aliases: ['qty'] },
  { key: 'unit', label: 'Unit', aliases: ['uom', 'units'] },
  { key: 'material_cost', label: 'Material Cost', aliases: ['materials cost', 'material unit cost'] },
  { key: 'labor_cost', label: 'Labour Cost', aliases: ['labor cost', 'labour unit cost', 'labor unit cost'] },
  { key: 'unit_cost', label: 'Unit Cost', aliases: ['cost', 'total unit cost'] },
  { key: 'unit_price', label: 'Unit Selling Price', aliases: ['selling price', 'unit price', 'price', 'rate'] },
  { key: 'taxable', label: 'Taxable', aliases: ['taxable yes/no', 'is taxable'] },
  { key: 'is_optional', label: 'Optional', aliases: ['is optional', 'optional item'] },
  { key: 'default_selected', label: 'Selected by Default', aliases: ['default selected', 'selected'] },
];

const normalize = value => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const isBlank = value => value == null || (typeof value === 'string' && !value.trim());
const fieldMatches = (field, value) => [field.key, field.label, ...field.aliases].some(alias => normalize(alias) === normalize(value));

export function suggestColumnMapping(headers) {
  const used = new Set();
  return Object.fromEntries(IMPORT_FIELDS.map(field => {
    const index = headers.findIndex((header, i) => !used.has(i) && !isBlank(header) && fieldMatches(field, header));
    if (index >= 0) used.add(index);
    return [field.key, index >= 0 ? String(index) : ''];
  }));
}

export function suggestHeaderRow(rows) {
  let best = 0;
  let score = 0;
  rows.slice(0, 20).forEach((row, index) => {
    const mapping = suggestColumnMapping(row);
    const next = Object.values(mapping).filter(value => value !== '').length + (mapping.name !== '' ? 5 : 0);
    if (next > score) { score = next; best = index; }
  });
  return best;
}

export function getSheetTable(sheet, headerRow = suggestHeaderRow(sheet.rows)) {
  const headers = (sheet.rows[headerRow] || []).map((cell, i) => isBlank(cell) ? `Column ${i + 1}` : String(cell));
  return {
    headers,
    rows: sheet.rows.slice(headerRow + 1).map((cells, i) => ({ cells, rowNumber: headerRow + i + 2 })),
  };
}

// Excel formulas are read only through their saved results; no formula is evaluated.
function cellValue(value) {
  if (value == null) return '';
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if ('formula' in value || 'sharedFormula' in value) {
    return value.result == null ? { error: 'Formula has no saved result. Recalculate and save the workbook, or paste values.' } : cellValue(value.result);
  }
  if (value.error) return { error: `Spreadsheet error: ${value.error}` };
  if (value.richText) return value.richText.map(part => part.text).join('');
  if (value.text != null) return String(value.text);
  return { error: 'Unsupported cell value. Paste a text or numeric value.' };
}

async function readFile(file, type) {
  if (typeof file[type] === 'function') return file[type]();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The file could not be read. Please choose it again.'));
    if (type === 'text') reader.readAsText(file);
    else reader.readAsArrayBuffer(file);
  });
}

let excelPromise;
async function loadExcel() {
  // Use the browser bundle and load it only for Excel uploads/downloads.
  if (!excelPromise) {
    excelPromise = loadSpreadsheetRuntime(() => import('exceljs/dist/exceljs.min.js'))
      .catch(error => { excelPromise = null; throw error; });
  }
  return excelPromise;
}

export async function readQuoteSpreadsheet(file) {
  if (!file || !/\.(xlsx|csv)$/i.test(file.name)) throw new Error('Choose an Excel (.xlsx) or CSV (.csv) file.');
  if (file.size > IMPORT_LIMITS.bytes) throw new Error('Choose a file smaller than 10 MB.');
  if (!file.size) throw new Error('The file is empty.');
  let sheets;
  if (/\.csv$/i.test(file.name)) {
    const parsed = Papa.parse(await readFile(file, 'text'), { skipEmptyLines: false });
    const error = parsed.errors.find(issue => issue.code !== 'UndetectableDelimiter');
    if (error) throw new Error(`CSV row ${(error.row ?? 0) + 1}: ${error.message}`);
    sheets = [{ name: 'CSV', rows: parsed.data }];
  } else {
    const Excel = await loadExcel();
    const workbook = new Excel.Workbook();
    try {
      await workbook.xlsx.load(await readFile(file, 'arrayBuffer'), {
        ignoreNodes: ['picture', 'drawing', 'legacyDrawing', 'extLst', 'dataValidations'],
      });
    } catch {
      throw new Error('This Excel file could not be opened. Save it as .xlsx or CSV and try again.');
    }
    sheets = workbook.worksheets.filter(sheet => sheet.state === 'visible').map(sheet => {
      if (sheet.rowCount > IMPORT_LIMITS.rows + 21 || sheet.columnCount > IMPORT_LIMITS.columns) {
        throw new Error(`Sheet "${sheet.name}" exceeds the limit of 2,000 data rows or 100 columns. Remove unused rows and columns.`);
      }
      const rows = [];
      for (let row = 1; row <= sheet.rowCount; row += 1) {
        rows.push(Array.from({ length: sheet.columnCount }, (_, col) => cellValue(sheet.getRow(row).getCell(col + 1).value)));
      }
      return { name: sheet.name, rows };
    });
  }
  sheets = sheets.filter(sheet => sheet.rows.some(row => row.some(value => !isBlank(value))));
  for (const sheet of sheets) {
    if (sheet.rows.length > IMPORT_LIMITS.rows + 21 || sheet.rows.some(row => row.length > IMPORT_LIMITS.columns)) {
      throw new Error('The file exceeds the limit of 2,000 data rows or 100 columns.');
    }
  }
  if (!sheets.length) throw new Error('No visible worksheets with data were found.');
  const preferred = sheets.findIndex(sheet => /^(quote|phase) import$/i.test(sheet.name));
  return { sheets, selectedSheet: preferred >= 0 ? preferred : 0 };
}

function numberValue(value, fallback, label) {
  if (isBlank(value)) return fallback;
  const text = String(value).trim().replace(/^(?:CAD|USD)\s*/i, '').replace(/^\$\s*/, '');
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(text)) throw new Error(`${label} must be a positive number or zero (for example 1250.50).`);
  const number = Number(text.replace(/,/g, ''));
  if (!Number.isFinite(number) || number > 1e9) throw new Error(`${label} is too large.`);
  return number;
}

function booleanValue(value, fallback, label) {
  if (isBlank(value)) return fallback;
  const text = String(value).trim().toLowerCase();
  if (['yes', 'true', '1', 'y'].includes(text)) return true;
  if (['no', 'false', '0', 'n'].includes(text)) return false;
  throw new Error(`${label} must be Yes or No.`);
}

const UNIT_ALIASES = { each: 'ea', 'sq ft': 'sqft', 'sq. ft.': 'sqft', 'sq ft.': 'sqft', 'ft2': 'sqft', 'sq m': 'sqm', 'm2': 'sqm', 'linear ft': 'lft', lf: 'lft', hours: 'hr', hour: 'hr', feet: 'ft' };
const UNITS = new Set(['ea', 'ft', 'sqft', 'hr', 'lft', 'm', 'sqm', 'bag', 'box', 'roll']);
const tempId = prefix => `temp-${prefix}-${globalThis.crypto.randomUUID()}`;

export function buildQuoteSpreadsheetImport(table, mapping, { mode = 'quote', name = 'Imported Template' } = {}) {
  const errors = [];
  const warnings = [];
  const groups = new Map();
  const issues = (row, message) => errors.push({ row, message });
  if (mapping.name === '' || mapping.name == null) issues(null, 'Match the Item Name column before continuing.');
  const mapped = Object.values(mapping).filter(index => index !== '' && index != null);
  if (new Set(mapped.map(String)).size !== mapped.length) issues(null, 'Match each spreadsheet column to only one field.');
  if (mapped.some(index => !/^\d+$/.test(String(index)) || Number(index) >= table.headers.length)) issues(null, 'One of the matched columns is unavailable. Match the columns again.');
  if (errors.length) return { phases: [], errors, warnings, itemCount: 0, subtotal: 0, cost: 0, optionalCount: 0 };
  let currentPhase = mode === 'phase' ? name.trim() || 'Imported Phase' : 'Imported Phase';
  let itemCount = 0;
  let optionalCount = 0;
  let subtotal = 0;
  let cost = 0;
  let dataRows = 0;
  for (const { cells, rowNumber } of table.rows) {
    if (cells.every(isBlank)) continue;
    dataRows += 1;
    if (dataRows > IMPORT_LIMITS.rows) { issues(rowNumber, 'Import up to 2,000 data rows at a time.'); break; }
    const row = Object.fromEntries(IMPORT_FIELDS.map(field => [field.key, mapping[field.key] !== '' && mapping[field.key] != null ? cells[Number(mapping[field.key])] ?? '' : '']));
    try {
      if (cells.slice(table.headers.length).some(value => !isBlank(value))) throw new Error('This row has more values than column headers. Put values containing commas inside quotes, or correct the spreadsheet row.');
      for (const [key, value] of Object.entries(row)) {
        if (value && typeof value === 'object') throw new Error(`${IMPORT_FIELDS.find(field => field.key === key).label}: ${value.error || 'Unsupported cell value.'}`);
      }
      if (Object.values(row).every(isBlank)) throw new Error('This row has data only in unmatched columns. Match its columns or remove the row.');
      const itemName = String(row.name).trim();
      if (!itemName) throw new Error('Item Name is required. Remove headings and subtotal rows.');
      if (/^(sub\s*total|grand\s*total|total|sales tax|tax|gst|pst|hst)$/i.test(itemName)) throw new Error('Remove subtotal and tax rows. FuzedFlow calculates these automatically.');
      if (!isBlank(row.phase_name)) currentPhase = String(row.phase_name).trim();
      const phaseName = currentPhase;
      if (phaseName.length > 200 || itemName.length > 200) throw new Error('Phase and item names must be 200 characters or fewer.');
      const description = String(row.description).trim();
      const scope = String(row.scope_of_work).trim();
      if (description.length > 10000 || scope.length > 10000) throw new Error('Descriptions and phase scopes must be 10,000 characters or fewer.');
      const quantity = numberValue(row.quantity, 1, 'Quantity');
      if (quantity <= 0) throw new Error('Quantity must be greater than zero.');
      const materialCost = numberValue(row.material_cost, 0, 'Material Cost');
      const laborCost = numberValue(row.labor_cost, 0, 'Labour Cost');
      const unitCost = numberValue(row.unit_cost, materialCost + laborCost, 'Unit Cost');
      if (!isBlank(row.unit_cost) && (!isBlank(row.material_cost) || !isBlank(row.labor_cost)) && Math.abs(unitCost - materialCost - laborCost) > 0.005) {
        throw new Error('Unit Cost must equal Material Cost plus Labour Cost. Leave Unit Cost blank to calculate it.');
      }
      const unitPrice = numberValue(row.unit_price, 0, 'Unit Selling Price');
      const rawUnit = String(row.unit).trim().toLowerCase() || 'ea';
      const unit = UNIT_ALIASES[rawUnit] || rawUnit;
      if (!UNITS.has(unit)) throw new Error('Unit must be ea, ft, sqft, hr, lft, m, sqm, bag, box or roll.');
      const taxable = booleanValue(row.taxable, true, 'Taxable');
      const optional = booleanValue(row.is_optional, false, 'Optional');
      const selected = booleanValue(row.default_selected, false, 'Selected by Default');
      const key = phaseName.toLowerCase();
      let phase = groups.get(key);
      if (phase && scope && phase.scope_of_work && scope !== phase.scope_of_work) throw new Error('This phase has conflicting scope descriptions. Use the same scope for each row in the phase.');
      if (!phase) {
        phase = { id: tempId('phase'), phase_name: phaseName, scope_of_work: scope, show_scope_to_client: true, internal_notes: '', photos: [], sort_order: groups.size, is_optional: false, default_selected: false, items: [] };
        groups.set(key, phase);
      } else if (scope) phase.scope_of_work = scope;
      phase.items.push({ id: tempId('item'), name: itemName, description, quantity, unit, unit_cost: unitCost, unit_price: unitPrice, material_cost: materialCost, labor_cost: laborCost, taxable, is_optional: optional, default_selected: optional && selected, product_id: '', photo_url: '', is_material: false, supplier: null, display_order: phase.items.length });
      itemCount += 1;
      if (optional) optionalCount += 1;
      if (!optional || selected) { subtotal += quantity * unitPrice; cost += quantity * unitCost; }
      if (isBlank(row.unit_price)) warnings.push({ row: rowNumber, message: 'No selling price supplied; this item will have a unit selling price of 0.' });
    } catch (error) { issues(rowNumber, error.message); }
  }
  if (!itemCount && !errors.length) issues(null, 'No line items were found. Fill in the blank import sheet, then upload it again.');
  if (groups.size > IMPORT_LIMITS.phases) issues(null, 'Import up to 100 phases at a time.');
  if (mode === 'phase' && groups.size > 1) issues(null, 'A phase template can contain only one phase/room. Use Quote Templates to import a full quote.');
  return { phases: [...groups.values()], errors, warnings, itemCount, subtotal, cost, optionalCount };
}

const examples = mode => [
  ['Main Bathroom', 'Renovate the existing bathroom.', 'Demolition', 'Remove the existing fixtures and affected finishes.', 1, 'ea', 0, 600, '', 900, 'Yes', 'No', 'No'],
  ['Main Bathroom', '', 'Shower tile', 'Supply and install selected shower wall tile.', 120, 'sqft', 5, 8, '', 20, 'Yes', 'No', 'No'],
  [mode === 'phase' ? 'Main Bathroom' : 'Kitchen', '', 'Painting', 'Prepare and paint walls.', 1, 'ea', 100, 300, '', 650, 'Yes', 'Yes', 'No'],
];

export async function createQuoteImportDownload(mode = 'quote', format = 'xlsx') {
  const prefix = `FuzedFlow_${mode === 'phase' ? 'Phase' : 'Quote'}_Import_Template`;
  const headers = IMPORT_FIELDS.map(field => field.label);
  if (format === 'csv') {
    return { filename: `${prefix}.csv`, blob: new Blob(['\uFEFF', Papa.unparse([headers]) + '\r\n'], { type: 'text/csv;charset=utf-8' }) };
  }
  const Excel = await loadExcel();
  const workbook = new Excel.Workbook();
  workbook.creator = 'FuzedFlow';
  for (const [sheetName, rows] of [[mode === 'phase' ? 'Phase Import' : 'Quote Import', []], ['Example', examples(mode)]]) {
    const sheet = workbook.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.addRow(headers);
    rows.forEach(row => sheet.addRow(row));
    sheet.columns.forEach((column, i) => { column.width = [0, 1, 2, 3].includes(i) ? 32 : 20; });
    sheet.getRow(1).font = { bold: true, color: { argb: 'FF0F172A' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFBBF24' } };
    sheet.getRow(1).height = 30;
    sheet.getRow(1).alignment = { vertical: 'middle', wrapText: true };
    [7, 8, 9, 10].forEach(col => { sheet.getColumn(col).numFmt = '#,##0.00'; });
    sheet.autoFilter = { from: 'A1', to: 'M1' };
  }
  const instructions = workbook.addWorksheet('Instructions');
  const lines = [
    ['FuzedFlow Import Template', 'Fill in the blank import sheet. The Example sheet is a guide and is not imported automatically.'],
    ['How to import', 'Save this workbook, upload it in FuzedFlow, check column matching and preview, then continue to the editor and save.'],
    ['One row per item', 'Keep the header row. Do not add subtotal, tax, discount or grand total rows. Blank rows are ignored.'],
    ['Phase/Room', mode === 'phase' ? 'Use one phase/room per file. Enter its name on each row.' : 'Repeat the same phase/room name for items in that phase. Blank phase cells continue the preceding phase.'],
    ['Item Name', 'Required. Use Description for the detailed scope of each line item.'],
    ['Phase Scope', 'Optional client-facing scope for the phase. Enter once, or repeat the same text for that phase.'],
    ['Quantity and Unit', 'Quantity must be greater than 0; blank defaults to 1. Units: ea, ft, sqft, hr, lft, m, sqm, bag, box, roll. Blank defaults to ea.'],
    ['Costs and selling price', 'Enter amounts PER UNIT, before tax, using decimal points. Leave out currency symbols. Material Cost and Labour Cost are added to calculate Unit Cost when Unit Cost is blank.'],
    ['Unit Cost', 'Optional. If cost breakdowns are supplied, Unit Cost must equal their sum. Do not enter a line total here.'],
    ['Unit Selling Price', 'Your selling price per unit, before tax. Blank becomes 0 and is flagged for review. FuzedFlow applies the company tax settings.'],
    ['Taxable', 'Yes or No. Blank defaults to Yes.'],
    ['Optional', 'Yes or No. Blank defaults to No. Optional items are excluded from totals unless selected by default.'],
    ['Selected by Default', 'Yes or No. Applies to optional items. Blank defaults to No.'],
    ['Formulas', 'Use values where possible. Formulas must have saved results: recalculate and save the workbook before uploading.'],
    ['Limits', 'Excel .xlsx or CSV. Maximum 10 MB, 2,000 data rows, 100 columns and 100 phases.'],
  ];
  lines.forEach(row => instructions.addRow(row));
  instructions.getColumn(1).width = 28;
  instructions.getColumn(2).width = 110;
  instructions.getColumn(2).alignment = { wrapText: true, vertical: 'top' };
  instructions.getColumn(1).font = { bold: true };
  instructions.eachRow(row => { row.height = 42; });
  workbook.views = [{ activeTab: 0 }];
  return { filename: `${prefix}.xlsx`, blob: new Blob([await workbook.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) };
}

export async function downloadQuoteImportTemplate(mode, format) {
  const { filename, blob } = await createQuoteImportDownload(mode, format);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
