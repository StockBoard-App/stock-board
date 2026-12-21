var SHELL_CACHE = 'live-inventory-shell-v11';
var SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css?v=11',
  './config.js?v=11',
  './color-lookup.js?v=11',
  './app.js?v=11',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return Promise.all(
        SHELL_ASSETS.map(function (url) {
          return fetch(new Request(url, { cache: 'reload' })).then(function (resp) {
            if (!resp.ok) throw new Error('Failed to fetch ' + url);
            return cache.put(url, resp);
          });
        })
      );
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== SHELL_CACHE; })
          .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  // Never cache POST requests or any Apps Script API/data traffic
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.hostname === 'script.google.com' || url.hostname === 'script.googleusercontent.com') {
    return;
  }

  // Only handle same-origin static shell files and Google Fonts
  var isSameOrigin = url.origin === self.location.origin;
  var isGoogleFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!isSameOrigin && !isGoogleFont) return;

  if (isGoogleFont) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(function (cache) {
        return cache.match(req).then(function (cached) {
          if (cached) return cached;
          return fetch(req).then(function (resp) {
            if (resp && resp.ok) cache.put(req, resp.clone());
            return resp;
          });
        });
      })
    );
    return;
  }

  // Network-first bypassing HTTP disk cache so phone updates arrive immediately; fall back to cache offline
  event.respondWith(
    fetch(new Request(req, { cache: 'no-cache' })).then(function (resp) {
      if (resp && resp.ok) {
        var copy = resp.clone();
        caches.open(SHELL_CACHE).then(function (cache) { cache.put(req, copy); });
      }
      return resp;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true });
    })
  );
});
