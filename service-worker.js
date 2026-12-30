const SHEWAY_CACHE = 'sheway-shell-v6';
const SHEWAY_SHELL = [
  './', './index.html', './auth.html', './shared-trip.html',
  './css/theme.css', './css/landing.css', './css/auth.css', './css/dashboard.css', './css/shared-trip.css',
  './js/api-config.js', './js/auth.js', './js/dashboard.js', './js/landing.js', './js/shared-trip.js',
  './sheway-icon.svg', './manifest.webmanifest'
];
const THIRD_PARTY_ASSETS = [
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHEWAY_CACHE).then(async (cache) => {
    await cache.addAll(SHEWAY_SHELL);
    await Promise.all(THIRD_PARTY_ASSETS.map((asset) => cache.add(asset).catch(() => {})));
  }).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith('sheway-shell-') && key !== SHEWAY_CACHE).map((key) => caches.delete(key))
  )));
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const requestUrl = new URL(event.request.url);
  if (requestUrl.pathname.includes('/socket.io/')) return;
  const isLeafletAsset = requestUrl.hostname === 'cdn.jsdelivr.net'
    && requestUrl.pathname.startsWith('/npm/leaflet@1.9.4/dist/leaflet.');
  if (event.request.method !== 'GET' || (requestUrl.origin !== self.location.origin && !isLeafletAsset)
      || requestUrl.pathname.includes('/api/')
      || requestUrl.pathname.endsWith('/shared-trip.html')
      || requestUrl.pathname.endsWith('/dashboard.html')) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).then((response) => {
      if (response.ok && !response.redirected) {
        const copy = response.clone();
        caches.open(SHEWAY_CACHE).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(async () => {
      const cached = await caches.match(event.request);
      return cached || caches.match('./index.html');
    }));
    return;
  }

  event.respondWith(caches.match(event.request).then((cached) => {
    const network = fetch(event.request).then((response) => {
      if (response.ok && !response.redirected) {
        caches.open(SHEWAY_CACHE).then((cache) => cache.put(event.request, response.clone()));
      }
      return response;
    });
    return cached || network;
  }));
});
