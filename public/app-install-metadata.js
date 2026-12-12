// This must run synchronously in <head>. Advertising the workspace manifest even
// briefly can make Safari save its start_url (/) instead of the private portal.
(() => {
  const manifest = document.querySelector('link[rel="manifest"]');
  const icon = document.querySelector('link[rel="apple-touch-icon"]');
  if (!/^\/ClientPortal\/?$/i.test(window.location.pathname)) {
    for (const element of [manifest, icon]) {
      if (element) element.setAttribute('href', element.dataset.appHref);
    }
    return;
  }

  document.title = 'Client Portal';
  for (const name of ['application-name', 'apple-mobile-web-app-title']) {
    document.querySelector(`meta[name="${name}"]`)?.setAttribute('content', 'Client Portal');
  }

  const params = new URLSearchParams(window.location.search);
  const clientId = params.get('id');
  const token = ['portal_token', 'quote_token', 'invoice_token', 'co_token']
    .map(key => params.get(key)).find(Boolean);
  // Links without a usable credential must never fall back to installing the
  // subscriber app. The portal can supply metadata after validating its access.
  if (!clientId || !token) return;

  const assetParams = new URLSearchParams({ client: clientId, token, kind: 'manifest' });
  manifest?.setAttribute('href', `/api/client-portal-assets?${assetParams}`);
  assetParams.set('kind', 'icon');
  assetParams.set('size', '192');
  icon?.setAttribute('href', `/api/client-portal-assets?${assetParams}`);
})();
