import React, { useMemo, useRef, useState } from 'react';
import { Download, Upload, FileSpreadsheet, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { IMPORT_FIELDS, buildQuoteSpreadsheetImport, downloadQuoteImportTemplate, getSheetTable, readQuoteSpreadsheet, suggestColumnMapping, suggestHeaderRow } from '@/lib/quoteSpreadsheet';
import { EXCEL_RUNTIME_ERROR_CODE } from '@/lib/spreadsheetRuntime';

const formatNumber = value => value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const selectClass = 'h-10 w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900';

export function SpreadsheetTemplateDownloads({ mode = 'quote' }) {
  const [downloading, setDownloading] = useState('');
  const [error, setError] = useState('');
  const download = async format => {
    setError('');
    setDownloading(format);
    try { await downloadQuoteImportTemplate(mode, format); }
    catch (issue) { setError(issue?.code === EXCEL_RUNTIME_ERROR_CODE ? issue.message : 'The template could not be downloaded. Please try again.'); }
    finally { setDownloading(''); }
  };
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => download('xlsx')} disabled={!!downloading}>
          {downloading === 'xlsx' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
          Download Excel Template
        </Button>
        <Button type="button" variant="outline" onClick={() => download('csv')} disabled={!!downloading}>CSV Template</Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

function ImportForm({ mode, onImport, onClose, actionLabel }) {
  const fileInput = useRef(null);
  const request = useRef(0);
  const [workbook, setWorkbook] = useState(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState({});
  const [name, setName] = useState('');
  const [filename, setFilename] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState('upload');
  const sheet = workbook?.sheets[sheetIndex];
  const table = useMemo(() => sheet ? getSheetTable(sheet, headerRow) : null, [sheet, headerRow]);
  const preview = useMemo(() => table ? buildQuoteSpreadsheetImport(table, mapping, { mode, name }) : null, [table, mapping, mode, name]);

  const chooseSheet = (data, index, row = suggestHeaderRow(data.sheets[index].rows)) => {
    setSheetIndex(index);
    setHeaderRow(row);
    setMapping(suggestColumnMapping(getSheetTable(data.sheets[index], row).headers));
    setStep('mapping');
  };
  const upload = async file => {
    if (!file) return;
    const id = ++request.current;
    setBusy(true);
    setError('');
    setWorkbook(null);
    setStep('upload');
    try {
      const data = await readQuoteSpreadsheet(file);
      if (request.current !== id) return;
      setWorkbook(data);
      setFilename(file.name);
      setName(file.name.replace(/\.(xlsx|csv)$/i, '').replace(/[_-]+/g, ' ').slice(0, 200));
      chooseSheet(data, data.selectedSheet);
    } catch (issue) { if (request.current === id) setError(issue.message); }
    finally { if (request.current === id) setBusy(false); }
  };
  const confirm = async () => {
    if (!preview || preview.errors.length || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onImport({ name: name.trim(), phases: preview.phases });
      onClose();
    } catch (issue) { setError(issue.message || 'Import failed. Please try again.'); }
    finally { setBusy(false); }
  };
  const previewRows = preview?.phases.flatMap(phase => phase.items.map(item => ({ phase, item }))) || [];
  return (
    <div className="min-w-0 space-y-5">
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
        <p className="text-sm font-medium text-slate-900">Start with a ready-made spreadsheet</p>
        <p className="text-xs text-slate-600">Excel includes a blank import sheet, a completed example and instructions. CSV contains the blank column headers.</p>
        <SpreadsheetTemplateDownloads mode={mode} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="quote-spreadsheet-file">Upload Excel or CSV</Label>
        <input id="quote-spreadsheet-file" ref={fileInput} type="file" accept=".xlsx,.csv" className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:font-medium" disabled={busy} onChange={event => { upload(event.target.files?.[0]); event.target.value = ''; }} />
        <p className="text-xs text-slate-500">Up to 10 MB and 2,000 line items. Use one row per item and remove subtotal and tax rows.</p>
        {busy && step === 'upload' && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Reading spreadsheet…</p>}
      </div>
      {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {table && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="spreadsheet-template-name">{mode === 'phase' ? 'Phase Template Name' : 'Quote / Template Name'} *</Label>
              <Input id="spreadsheet-template-name" value={name} maxLength={200} onChange={event => setName(event.target.value)} disabled={busy || step === 'preview'} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="spreadsheet-worksheet">Worksheet</Label>
              <select id="spreadsheet-worksheet" className={selectClass} value={sheetIndex} disabled={busy || step === 'preview'} onChange={event => chooseSheet(workbook, Number(event.target.value))}>
                {workbook.sheets.map((entry, i) => <option key={i} value={i}>{entry.name}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="spreadsheet-header-row">Column Headers on Row</Label>
              <select id="spreadsheet-header-row" className={selectClass} value={headerRow} disabled={busy || step === 'preview'} onChange={event => chooseSheet(workbook, sheetIndex, Number(event.target.value))}>
                {sheet.rows.slice(0, 20).map((row, i) => <option key={i} value={i}>{i + 1}: {row.map(cell => typeof cell === 'object' ? '' : String(cell)).join(' · ').slice(0, 100)}</option>)}
              </select>
            </div>
          </div>
          {step === 'mapping' && (
            <div className="space-y-3">
              <h3 className="font-semibold text-slate-900">Match your columns</h3>
              <p className="text-xs text-slate-600">Check the suggested matches. Costs and selling prices are per unit, before tax. Blank phase names continue the preceding phase.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {IMPORT_FIELDS.map(field => (
                  <div key={field.key} className="space-y-1 min-w-0">
                    <Label htmlFor={`import-field-${field.key}`}>{field.label}{field.required ? ' *' : ''}</Label>
                    <select id={`import-field-${field.key}`} className={selectClass} value={mapping[field.key] ?? ''} onChange={event => setMapping(current => ({ ...current, [field.key]: event.target.value }))}>
                      <option value="">{field.required ? 'Choose a column' : 'Use default / leave blank'}</option>
                      {table.headers.map((header, i) => <option key={i} value={String(i)} disabled={Object.entries(mapping).some(([key, value]) => key !== field.key && value === String(i))}>{i + 1}. {header}</option>)}
                    </select>
                    {mapping[field.key] !== '' && mapping[field.key] != null && <p className="truncate text-xs text-slate-500">Example: {String(table.rows.find(row => !isEmptyCell(row.cells[Number(mapping[field.key])]))?.cells[Number(mapping[field.key])] ?? '—')}</p>}
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-500">Defaults: quantity 1, unit ea, costs and selling price 0, taxable Yes, optional No. Missing selling prices are flagged in the preview.</p>
            </div>
          )}
          {step === 'preview' && preview && (
            <div className="space-y-3">
              <h3 className="font-semibold text-slate-900">Review import</h3>
              <p className="text-sm text-slate-600">{filename} · {sheet.name} · {preview.phases.length} phase(s) · {preview.itemCount} item(s)</p>
              {preview.errors.length > 0 && <IssueList issues={preview.errors} title="Fix these issues before importing" error />}
              {preview.warnings.length > 0 && <IssueList issues={preview.warnings} title="Check these items" />}
              <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm">
                <div>Cost subtotal <strong className="block">{formatNumber(preview.cost)}</strong></div>
                <div>Selling subtotal <strong className="block">{formatNumber(preview.subtotal)}</strong></div>
              </div>
              <p className="text-xs text-slate-500">Subtotals are before tax. Optional items count only when selected by default. Company tax settings apply in the editor.</p>
              <div className="overflow-x-auto rounded-md border border-slate-200">
                <table className="w-full min-w-[750px] text-left text-xs">
                  <thead className="bg-slate-100"><tr>{['Phase / Room', 'Item', 'Quantity', 'Unit Cost', 'Unit Selling Price', 'Line Total', 'Options'].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
                  <tbody>{previewRows.slice(0, 50).map(({ phase, item }) => (
                    <tr key={item.id} className="border-t align-top">
                      <td className="p-2 break-words max-w-40">{phase.phase_name}</td>
                      <td className="p-2 min-w-48 max-w-80 break-words"><span className="font-medium">{item.name}</span><p className="whitespace-pre-wrap text-slate-500">{item.description}</p></td>
                      <td className="p-2 whitespace-nowrap">{item.quantity} {item.unit}</td>
                      <td className="p-2">{formatNumber(item.unit_cost)}</td>
                      <td className="p-2">{formatNumber(item.unit_price)}</td>
                      <td className="p-2">{formatNumber(item.quantity * item.unit_price)}</td>
                      <td className="p-2">{item.taxable ? 'Taxable' : 'Non-taxable'}{item.is_optional ? (item.default_selected ? ' · Optional, selected' : ' · Optional, excluded') : ''}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {previewRows.length > 50 && <p className="text-xs text-slate-500">Showing the first 50 of {previewRows.length} items. All items have been validated and will be added.</p>}
              <p className="text-sm text-slate-600">Continue to the editor to make any final adjustments and save. {mode === 'quote' ? 'Imported phases are added after any existing phases.' : 'One phase/room is imported at a time.'}</p>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
            {step === 'preview' ? (
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setStep('mapping')}>Back to Column Matching</Button>
                <Button type="button" className="bg-amber-500 hover:bg-amber-600 text-slate-900" disabled={busy || !!preview.errors.length || !name.trim()} onClick={confirm}>{busy ? 'Adding…' : actionLabel}</Button>
              </>
            ) : <Button type="button" className="bg-amber-500 hover:bg-amber-600 text-slate-900" disabled={busy || !name.trim() || mapping.name === '' || mapping.name == null} onClick={() => setStep('preview')}><FileSpreadsheet className="mr-2 h-4 w-4" /> Preview Import</Button>}
          </div>
        </>
      )}
    </div>
  );
}

const isEmptyCell = value => value == null || value === '';

function IssueList({ issues, title, error = false }) {
  return (
    <div role={error ? 'alert' : 'status'} className={`rounded-md p-3 text-sm ${error ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
      <p className="font-medium">{title} ({issues.length})</p>
      <ul className="mt-1 list-disc pl-5 space-y-1">{issues.slice(0, 20).map((issue, i) => <li key={i}>{issue.row ? `Row ${issue.row}: ` : ''}{issue.message}</li>)}</ul>
      {issues.length > 20 && <p className="mt-1">Showing the first 20 issues. Correct the spreadsheet and upload it again.</p>}
    </div>
  );
}

export default function QuoteSpreadsheetImportDialog({ open, onOpenChange, mode = 'quote', onImport, actionLabel = 'Add to Editor' }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl" showAIHelp={false}>
        <DialogHeader>
          <DialogTitle><span className="inline-flex items-center gap-2"><Upload className="h-5 w-5" />Import {mode === 'phase' ? 'Phase / Room' : 'Quote'} from Spreadsheet</span></DialogTitle>
          <DialogDescription>Upload an Excel or CSV file, match its columns and preview the formatted line items.</DialogDescription>
        </DialogHeader>
        {open && <ImportForm key={mode} mode={mode} onImport={onImport} onClose={() => onOpenChange(false)} actionLabel={actionLabel} />}
      </DialogContent>
    </Dialog>
  );
}
