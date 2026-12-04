import test from 'node:test';
import assert from 'node:assert/strict';
import { EXCEL_RUNTIME_ERROR_CODE, loadSpreadsheetRuntime } from '../../src/lib/spreadsheetRuntime.js';

const runtime = { Workbook: class Workbook {} };
const origin = 'https://app.fuzedflow.com';
const primaryFailure = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: old-excel-module.js'));
const manifest = value => new Response(JSON.stringify({ exportName: 'default', ...value }), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });

test('a working bundled Excel import returns immediately without requesting a manifest', async () => {
  const value = await loadSpreadsheetRuntime(async () => ({ default: runtime }), {
    fetchManifest() { assert.fail('A normal import must not fetch the recovery manifest.'); },
  });
  assert.equal(value, runtime);
});

test('an old deployment module recovers from the current same-origin manifest without a page reload', async () => {
  const imported = [];
  const value = await loadSpreadsheetRuntime(primaryFailure, {
    baseUrl: origin,
    async fetchManifest(url, options) {
      assert.equal(url, `${origin}/spreadsheet-runtime.json`);
      assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'same-origin');
      return manifest({ version: 1, excelModule: '/assets/exceljs.min-newRelease.js' });
    },
    async importModule(url) { imported.push(new URL(url)); return { default: runtime }; },
  });
  assert.equal(value, runtime);
  assert.equal(imported.length, 1);
  assert.equal(imported[0].origin, origin);
  assert.equal(imported[0].pathname, '/assets/exceljs.min-newRelease.js');
  assert.ok(imported[0].searchParams.has('excel-retry'), 'Bypass the cached failed module request.');
});

test('recovery uses the actual named namespace export emitted by Rollup', async () => {
  const value = await loadSpreadsheetRuntime(primaryFailure, {
    baseUrl: origin,
    fetchManifest: async () => manifest({ version: 1, excelModule: '/assets/exceljs.min-current.js', exportName: 'e' }),
    importModule: async () => ({ e: { default: runtime } }),
  });
  assert.equal(value, runtime);
});

test('a cached HTML fallback is rejected with safe instructions to save changes and refresh', async () => {
  await assert.rejects(loadSpreadsheetRuntime(primaryFailure, {
    baseUrl: origin,
    fetchManifest: async () => new Response('<html>Application shell</html>', { headers: { 'Content-Type': 'text/html' } }),
    importModule() { assert.fail('HTML must never be imported as Excel code.'); },
  }), error => error.code === EXCEL_RUNTIME_ERROR_CODE && /Save any open changes, refresh FuzedFlow/.test(error.message));
});

for (const excelModule of ['https://external.example/assets/exceljs.min-unsafe.js', '/assets/index-current.js', '/assets/exceljs.min-file.js?redirect=other', '/assets/exceljs.min-file.js#other']) {
  test(`the recovery manifest cannot import an unexpected URL: ${excelModule}`, async () => {
    await assert.rejects(loadSpreadsheetRuntime(primaryFailure, {
      baseUrl: origin, fetchManifest: async () => manifest({ version: 1, excelModule }),
      importModule() { assert.fail('An unexpected module URL must not be loaded.'); },
    }), error => error.code === EXCEL_RUNTIME_ERROR_CODE);
  });
}

test('network failure and an invalid runtime provide recovery text without exposing the raw module-fetch error', async () => {
  for (const overrides of [
    { fetchManifest: async () => { throw new Error('Network unavailable'); } },
    { importModule: async () => ({ default: {} }) },
  ]) {
    await assert.rejects(loadSpreadsheetRuntime(primaryFailure, {
      baseUrl: origin,
      fetchManifest: async () => manifest({ version: 1, excelModule: '/assets/exceljs.min-current.js' }),
      importModule: async () => ({ default: runtime }),
      ...overrides,
    }), error => error.code === EXCEL_RUNTIME_ERROR_CODE && !/Failed to fetch dynamically/.test(error.message));
  }
});
