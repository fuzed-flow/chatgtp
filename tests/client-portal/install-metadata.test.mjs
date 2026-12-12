import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { clientPortalManifest, portalAssetUrl } from '../../src/lib/clientPortalManifest.js';

const html = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
const bootstrap = await readFile(new URL('../../public/app-install-metadata.js', import.meta.url), 'utf8');
const CLIENT = '00000000-0000-4000-8000-000000000003';
const TOKEN = 'a'.repeat(64);

async function openPage(path) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  const resources = new class extends ResourceLoader {
    fetch(url) {
      assert.equal(new URL(url).pathname, '/app-install-metadata.js');
      return Promise.resolve(Buffer.from(bootstrap));
    }
  }();
  const dom = new JSDOM(html, {
    url: `https://app.example${path}`, runScripts: 'dangerously', resources, virtualConsole: console,
  });
  await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
  assert.deepEqual(errors, []);
  return dom;
}

test('the HTML never advertises the subscriber manifest before selecting the entry point', () => {
  const dom = new JSDOM(html);
  try {
    assert.equal(dom.window.document.querySelector('link[rel="manifest"]').getAttribute('href'), null);
    const scripts = [...dom.window.document.querySelectorAll('script')];
    assert.equal(scripts[0].src, '/app-install-metadata.js');
    assert.equal(scripts[0].type, '');
    assert.equal(scripts[0].hasAttribute('defer'), false);
    assert.equal(scripts[0].hasAttribute('async'), false);
  } finally { dom.window.close(); }
});

for (const parameter of ['portal_token', 'quote_token', 'invoice_token', 'co_token']) {
  test(`a Safari portal install uses ${parameter} before the React app or portal data loads`, async () => {
    const dom = await openPage(`/ClientPortal?id=${CLIENT}&${parameter}=${TOKEN}`);
    try {
      const document = dom.window.document;
      assert.equal(document.querySelector('link[rel="manifest"]').getAttribute('href'), portalAssetUrl(CLIENT, TOKEN));
      assert.equal(document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'), portalAssetUrl(CLIENT, TOKEN, 'icon', 192));
      assert.equal(document.title, 'Client Portal');
      assert.equal(document.querySelector('meta[name="apple-mobile-web-app-title"]').content, 'Client Portal');
      assert.equal(document.querySelector('meta[name="application-name"]').content, 'Client Portal');
      assert.equal(document.getElementById('root').childElementCount, 0);
    } finally { dom.window.close(); }
  });
}

test('a fresh Home Screen launch preserves the private client link without a subscriber session', async () => {
  const manifest = clientPortalManifest(CLIENT, TOKEN, { name: 'Contractor' });
  const target = new URL(manifest.start_url, 'https://app.example');
  assert.equal(target.pathname, '/ClientPortal');
  assert.equal(target.searchParams.get('id'), CLIENT);
  assert.equal(target.searchParams.get('portal_token'), TOKEN);
  const dom = await openPage(manifest.start_url);
  try {
    assert.equal(dom.window.document.querySelector('link[rel="manifest"]').getAttribute('href'), portalAssetUrl(CLIENT, TOKEN));
    assert.equal(dom.window.localStorage.length, 0);
    assert.equal(dom.window.document.cookie, '');
  } finally { dom.window.close(); }
});

test('canonical portal credentials take precedence over older document tokens', async () => {
  const dom = await openPage(`/ClientPortal?id=${CLIENT}&quote_token=old-token&portal_token=${TOKEN}`);
  try {
    assert.equal(dom.window.document.querySelector('link[rel="manifest"]').getAttribute('href'), portalAssetUrl(CLIENT, TOKEN));
  } finally { dom.window.close(); }
});

for (const path of ['/ClientPortal', `/ClientPortal?id=${CLIENT}`, `/ClientPortal?portal_token=${TOKEN}`]) {
  test(`an incomplete portal link cannot install the subscriber app: ${path.split('?')[1] || 'no query'}`, async () => {
    const dom = await openPage(path);
    try {
      assert.equal(dom.window.document.querySelector('link[rel="manifest"]').getAttribute('href'), null);
      assert.equal(dom.window.document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'), null);
      assert.equal(dom.window.document.title, 'Client Portal');
    } finally { dom.window.close(); }
  });
}

for (const path of ['/', '/login', '/Dashboard', '/PublicQuoteView?id=quote&token=document-token']) {
  test(`subscriber and other pages retain the FuzedFlow install metadata: ${path}`, async () => {
    const dom = await openPage(path);
    try {
      assert.equal(dom.window.document.querySelector('link[rel="manifest"]').getAttribute('href'), '/manifest.json');
      assert.equal(dom.window.document.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'), '/fuzedflow-apple-touch-icon.png');
      assert.equal(dom.window.document.title, 'Fuzed Flow');
    } finally { dom.window.close(); }
  });
}
