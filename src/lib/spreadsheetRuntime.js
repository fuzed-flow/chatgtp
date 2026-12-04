export const EXCEL_RUNTIME_ERROR_CODE = 'EXCEL_RUNTIME_UNAVAILABLE';
const recoveryMessage = 'Excel support could not be loaded. Save any open changes, refresh FuzedFlow, then try again. Your spreadsheet has not been changed.';

function excelRuntime(module) {
  const runtime = module?.default || module;
  if (typeof runtime?.Workbook !== 'function') throw new Error('The Excel module is unavailable.');
  return runtime;
}

// An open tab can outlive its deployment's hashed assets. Recover the current
// standalone Excel module without reloading the app or discarding draft quotes.
export async function loadSpreadsheetRuntime(primaryImport, {
  baseUrl = globalThis.location?.origin,
  fetchManifest = (url, options) => fetch(url, options),
  importModule = url => import(/* @vite-ignore */ url),
} = {}) {
  let primaryError;
  try { return excelRuntime(await primaryImport()); }
  catch (error) { primaryError = error; }

  try {
    if (!baseUrl) throw primaryError;
    const origin = new URL(baseUrl).origin;
    const response = await fetchManifest(`${origin}/spreadsheet-runtime.json`, {
      cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' },
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('The current Excel module could not be located.');
    }
    const manifest = await response.json();
    if (manifest.version !== 1 || typeof manifest.excelModule !== 'string' ||
      typeof manifest.exportName !== 'string' || !/^[a-zA-Z_$][\w$]*$/.test(manifest.exportName)) {
      throw new Error('The Excel module manifest is invalid.');
    }
    const url = new URL(manifest.excelModule, origin);
    if (url.origin !== origin || !/^\/assets\/exceljs\.min-[\w-]+\.js$/.test(url.pathname) || url.search || url.hash) {
      throw new Error('The Excel module URL is invalid.');
    }
    // A failed dynamic import is cached by the browser. Use a fresh module URL
    // for this recovery attempt, including when a transient request failed.
    url.searchParams.set('excel-retry', String(Date.now()));
    const module = await importModule(url.href);
    if (!Object.hasOwn(module, manifest.exportName)) throw new Error('The Excel module export is unavailable.');
    return excelRuntime(module[manifest.exportName]);
  } catch (error) {
    throw Object.assign(new Error(recoveryMessage, { cause: error }), { code: EXCEL_RUNTIME_ERROR_CODE });
  }
}
