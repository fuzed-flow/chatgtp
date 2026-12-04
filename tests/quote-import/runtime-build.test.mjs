import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { spreadsheetRuntimeManifest, stableRuntimeChunks } from '../../build/spreadsheetRuntime.mjs';
import { loadSpreadsheetRuntime } from '../../src/lib/spreadsheetRuntime.js';

const require = createRequire(import.meta.url);

test('unrelated app updates keep the lazy Excel asset stable and its recovery manifest points to the emitted file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fuzedflow-excel-build-'));
  try {
    await fs.writeFile(path.join(root, 'index.html'), '<html><body><script type="module" src="/main.js"></script></body></html>');
    const output = [];
    for (const revision of ['First application release', 'Unrelated contact details update']) {
      await fs.writeFile(path.join(root, 'main.js'), `
        import Papa from 'papaparse';
        window.parseCsv = Papa.parse;
        window.releaseLabel = ${JSON.stringify(revision)};
        window.loadExcel = () => import('exceljs/dist/exceljs.min.js');
      `);
      const result = await build({
        root, configFile: false, logLevel: 'silent', plugins: [spreadsheetRuntimeManifest()],
        resolve: { alias: { papaparse: require.resolve('papaparse'), 'exceljs/dist/exceljs.min.js': require.resolve('exceljs/dist/exceljs.min.js') } },
        build: { write: false, reportCompressedSize: false, rollupOptions: { output: { manualChunks: stableRuntimeChunks } } },
      });
      output.push(result.output);
    }
    const excel = output.map(files => files.find(file => file.type === 'chunk' && /exceljs\.min-/.test(file.fileName)));
    const entry = output.map(files => files.find(file => file.type === 'chunk' && file.isEntry));
    assert.notEqual(entry[0].fileName, entry[1].fileName, 'The unrelated app update changes its entry asset.');
    assert.equal(excel[0].fileName, excel[1].fileName, 'The Excel module remains available under the same URL.');
    assert.equal(excel[0].code, excel[1].code);
    for (let i = 0; i < output.length; i += 1) {
      const recovery = output[i].find(file => file.fileName === 'spreadsheet-runtime.json');
      const manifest = JSON.parse(String(recovery.source));
      assert.deepEqual(manifest, { version: 1, excelModule: `/${excel[i].fileName}`, exportName: excel[i].exports.includes('default') ? 'default' : excel[i].exports[0] });
      assert.ok(!excel[i].imports.includes(entry[i].fileName), 'Loading Excel must not import or reinitialize the app.');
      assert.ok(!entry[i].imports.includes(excel[i].fileName), 'Excel must remain lazy.');
      assert.ok(entry[i].dynamicImports.includes(excel[i].fileName));

      const release = path.join(root, `release-${i}`);
      await fs.mkdir(path.join(release, 'assets'), { recursive: true });
      await fs.writeFile(path.join(release, 'package.json'), '{"type":"module"}');
      for (const file of output[i]) {
        await fs.writeFile(path.join(release, file.fileName), file.type === 'chunk' ? file.code : file.source);
      }
      const Excel = await loadSpreadsheetRuntime(() => Promise.reject(new Error('Expired module URL')), {
        baseUrl: 'https://app.fuzedflow.com',
        fetchManifest: async () => new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json' } }),
        importModule: url => import(pathToFileURL(path.join(release, new URL(url).pathname)).href),
      });
      const original = new Excel.Workbook();
      original.addWorksheet('Phase Import').addRow(['Item Name', 'Quantity']);
      const loaded = new Excel.Workbook();
      await loaded.xlsx.load(await original.xlsx.writeBuffer());
      assert.equal(loaded.getWorksheet('Phase Import').getCell('A1').value, 'Item Name', 'The recovered built module can read an actual workbook.');
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
