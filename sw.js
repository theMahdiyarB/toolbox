// ============================================================
//  Service Worker — جعبه‌ابزار آفلاین
//  Strategies:
//    - App navigations: Network-First, with cached HTML fallback
//    - Iran directory and most local assets: Stale-While-Revalidate
//    - Large on-demand downloads: Cache-First
//    - External/opaque requests: Network-only (skip)
// ============================================================

const CACHE_VERSION = 'toolbox-v13.0';
const CACHE_SHELL   = CACHE_VERSION + '-shell';
const CACHE_ASSETS  = CACHE_VERSION + '-assets';

// Pages that must be served as their own HTML (not redirected to index.html)
const STANDALONE_PAGES = ['/iran', '/iran/', '/iran.html'];

const SHELL_URLS = [
  '/',
  '/index.html',
  '/iran.html',
  '/manifest.json',
  '/static/locales/en.js?v=c7577bc5',
  // Match index.html's versioned URLs and iran.html's unversioned URLs.
  '/static/main.css?v=4886cc4b',
  '/static/tools.css?v=b793e638',
  '/static/icons.css?v=0b4af54b',
  '/static/main.js?v=13ee7d38',
  '/static/main.css',
  '/static/icons.css',
  '/static/main.js',
  '/static/favicon.png',
  '/static/icon-512.png',
  '/static/icon-maskable-512.jpg',
  '/static/Vazirmatn-VF.ttf',
  '/static/mah.png',
  '/static/constitution.json',
  '/static/constitution-us.json',
  '/static/emoticon_dict.json',
  '/static/pasban.json',
  '/static/world.svg',
  ...Array.from({ length: 31 }, (_, i) => '/static/holidays/' + (1390 + i) + '.json'),
  '/static/maps/tehran-metro.jpg',
  '/static/maps/shiraz-metro.jpg',
  '/static/maps/isfahan-metro.jpg',
  '/static/maps/mashhad-metro.jpg',
  '/static/maps/tehran-metro-stations.json',
  '/static/lib/jsQR.min.js',
  '/static/lib/qr-code-styling.js',
  '/static/lib/heic2any.min.js',
  '/static/lib/pdf.mjs',
  '/static/lib/pdf.worker.mjs',
  '/static/lib/pdf-lib.min.js',
  '/static/lib/function-plot.js',
  '/static/lib/math.js',
  '/static/lib/background-removal.mjs',
  '/static/lib/ort-bundled.mjs',
  '/static/lib/fflate.min.js',
  '/static/lib/UPNG.js',
  '/static/lib/scanic.mjs',
  '/static/lib/mozjpeg_enc.js',
  '/static/lib/mozjpeg_enc.wasm',
  '/static/poems/akhavan/structure.json',
  '/static/poems/ferdowsi/structure.json',
  '/static/poems/forugh/structure.json',
  '/static/poems/hafez/structure.json',
  '/static/poems/iraj/structure.json',
  '/static/poems/jami/structure.json',
  '/static/poems/khayyam/structure.json',
  '/static/poems/nizami/structure.json',
  '/static/poems/rumi/structure.json',
  '/static/poems/saadi/structure.json',
  '/static/poems/sanai/structure.json',
  '/static/poems/shahriar/structure.json',
  '/static/poems/shamlou/structure.json',
  '/static/poems/sohrab-sepehri/structure.json',
  '/static/poems/vahshi/structure.json',
];

// ── Install: cache app shell (resilient — one missing file won't abort) ───────
self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_SHELL).then(async function(cache) {
      // Bound the concurrent downloads to stay within browser request limits.
      var batchSize = 8;
      for (var start = 0; start < SHELL_URLS.length; start += batchSize) {
        await Promise.all(SHELL_URLS.slice(start, start + batchSize).map(function(url) {
          return cache.add(url).catch(function(err) {
            console.warn('[SW] Failed to cache:', url, err);
          });
        }));
      }
    }).then(function() {
      console.log('[SW] Install complete');
      return self.skipWaiting();
    })
  );
});

// ── Activate: delete old caches ───────────────────────────────────────────────
self.addEventListener('activate', function(event) {
  var KEEP = [CACHE_SHELL, CACHE_ASSETS];
  event.waitUntil(
    caches.keys()
      .then(function(names) {
        return Promise.all(
          names.filter(function(n) { return !KEEP.includes(n); })
               .map(function(n)    { return caches.delete(n); })
        );
      })
      .then(function() { return self.clients.claim(); })
      .then(function() { return self.clients.matchAll({ type: 'window' }); })
      .then(function(clients) {
        clients.forEach(function(client) {
          client.postMessage({ type: 'SW_UPDATED', version: CACHE_VERSION });
        });
      })
  );
});

// ── Fetch ─────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', function(event) {
  if (event.request.method !== 'GET') return;

  var url = new URL(event.request.url);

  // Skip cross-origin (Bale SDK, CDN, external APIs)
  if (url.origin !== self.location.origin) return;

  var path = url.pathname;

  // Large on-demand files: Cache-First
  if (path.startsWith('/maps/') || path.endsWith('.pdf')) {
    event.respondWith(cacheFirst(event.request, CACHE_ASSETS));
    return;
  }

  // ── Navigation requests ──────────────────────────────────────────────────────
  if (event.request.mode === 'navigate') {

    // Standalone pages (/iran) must be served as themselves, not as index.html
    if (STANDALONE_PAGES.includes(path)) {
      event.respondWith(
        caches.match('/iran.html', { cacheName: CACHE_SHELL })
          .then(function(cached) {
            if (cached) {
              fetch(event.request)
                .then(function(r) {
                  if (r && r.ok) {
                    caches.open(CACHE_SHELL).then(function(c) { c.put('/iran.html', r); });
                  }
                }).catch(function() {});
              return cached;
            }
            return fetch(event.request).catch(function() {
              return new Response(
                '<h1 dir="rtl" style="font-family:sans-serif;text-align:center;padding:40px">برای اولین بار باید آنلاین باشید</h1>',
                { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
              );
            });
          })
      );
      return;
    }

    // All other navigations → SPA shell (index.html): NETWORK-FIRST (4s timeout), cache fallback.
    // The fresh copy is always stored under '/index.html' so the offline shell never goes stale.
    event.respondWith(
      new Promise(function(resolve) {
        var settled = false;
        function fallback() {
          caches.match('/index.html', { cacheName: CACHE_SHELL }).then(function(cached) {
            if (settled) return;
            if (cached) { settled = true; resolve(cached); return; }
          });
        }
        var timer = setTimeout(fallback, 4000);
        fetch(event.request).then(function(response) {
          clearTimeout(timer);
          if (response && response.ok) {
            var copy = response.clone();
            caches.open(CACHE_SHELL).then(function(c) { c.put('/index.html', copy); });
            if (!settled) { settled = true; resolve(response); }
          } else if (!settled) {
            caches.match('/index.html', { cacheName: CACHE_SHELL }).then(function(c) {
              if (!settled) { settled = true; resolve(c || response); }
            });
          }
        }).catch(function() {
          clearTimeout(timer);
          caches.match('/index.html', { cacheName: CACHE_SHELL }).then(function(cached) {
            if (settled) return; settled = true;
            resolve(cached || new Response(
              '<h1 dir="rtl" style="font-family:sans-serif;text-align:center;padding:40px">برای اولین بار باید آنلاین باشید تا اپ کش شود</h1>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
          });
        });
      })
    );
    return;
  }

  // All other same-origin requests: Stale-While-Revalidate
  event.respondWith(staleWhileRevalidate(event, CACHE_SHELL));
});

function offlineAsset(request) {
  return new Response(JSON.stringify({ error: 'offline', url: request.url }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' }
  });
}

// ── Strategy: Cache-First ─────────────────────────────────────────────────────
function cacheFirst(request, cacheName) {
  return caches.open(cacheName).then(function(cache) {
    return cache.match(request).then(function(cached) {
      if (cached) return cached;
      return fetch(request).then(function(response) {
        if (response && response.ok) cache.put(request, response.clone());
        return response;
      }).catch(function() {
        return offlineAsset(request);
      });
    });
  });
}

// ── Strategy: Stale-While-Revalidate ─────────────────────────────────────────
function staleWhileRevalidate(event, cacheName) {
  var request = event.request;
  var cachePromise = caches.open(cacheName).catch(function() { return null; });
  var network = fetch(request).then(function(response) {
    var write = Promise.resolve();
    if (response.ok && response.type !== 'opaque') {
      var copy = response.clone();
      write = cachePromise.then(function(cache) {
        return cache && cache.put(request, copy);
      }).catch(function() {});
    }
    return { response: response, write: write };
  }).catch(function() {
    return { response: offlineAsset(request) };
  });
  event.waitUntil(network.then(function(result) { return result.write; }));
  return cachePromise.then(function(cache) {
    return cache && cache.match(request);
  }).catch(function() { return null; }).then(function(cached) {
    return cached || network.then(function(result) {
      return result.response;
    });
  });
}
