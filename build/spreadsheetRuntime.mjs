// Shared CommonJS helpers must not live in the app entry. Otherwise the lazy
// Excel chunk imports the app and changes its hash after unrelated UI updates.
export function stableRuntimeChunks(id) {
  if (id.includes('commonjsHelpers.js')) return 'vendor-runtime';
}

export function spreadsheetRuntimeManifest() {
  return {
    name: 'spreadsheet-runtime-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const excel = Object.values(bundle).find(file => file.type === 'chunk' && file.isDynamicEntry &&
        file.moduleIds.some(id => id.replaceAll('\\', '/').includes('/exceljs/dist/exceljs.min.js')));
      if (!excel) this.error('The standalone Excel module was not generated.');
      // Rollup may expose the CommonJS namespace through a short named export
      // instead of default. Record its actual export rather than guessing it.
      const exportName = excel.exports.includes('default') ? 'default' : excel.exports.length === 1 ? excel.exports[0] : null;
      if (!exportName) this.error('The standalone Excel module export is ambiguous.');
      this.emitFile({ type: 'asset', fileName: 'spreadsheet-runtime.json', source: JSON.stringify({ version: 1, excelModule: `/${excel.fileName}`, exportName }) });
    },
  };
}
