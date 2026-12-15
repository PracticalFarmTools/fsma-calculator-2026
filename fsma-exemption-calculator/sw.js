const CACHE_NAME = 'fsma-calculator-v20';
const NETWORK_TIMEOUT_MS = 4000;

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './fonts.css',
  './calc.js',
  './app.js',
  './thresholds.json',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  // Self-hosted fonts. We precache the 'latin' subset (normal English text) so
  // the app renders correctly offline immediately. The 'latin-ext' subset
  // (accented names) is cached on demand by the fetch handler below.
  './fonts/Inter-300-latin.woff2',
  './fonts/Inter-400-latin.woff2',
  './fonts/Inter-500-latin.woff2',
  './fonts/Inter-600-latin.woff2',
  './fonts/Inter-700-latin.woff2',
  './fonts/Outfit-400-latin.woff2',
  './fonts/Outfit-500-latin.woff2',
  './fonts/Outfit-600-latin.woff2',
  './fonts/Outfit-700-latin.woff2',
  './fonts/Outfit-800-latin.woff2',
  // Farmer walkthrough — available offline after first install
  './user-guide/',
  './user-guide/index.html',
  './user-guide/images/guide-01-farm-info.png',
  './user-guide/images/guide-02-sales-records.png',
  './user-guide/images/guide-04-planner.png',
  './user-guide/images/guide-05-letter-preview.png',
  './user-guide/images/guide-06-letter-signature.png',
  './user-guide/images/guide-07-status-qualified.png'
];

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

function isThresholds(url) {
  return url.pathname.endsWith('/thresholds.json');
}

function isNavigation(request) {
  return request.mode === 'navigate' || request.destination === 'document';
}

function cacheableResponse(res) {
  return res && res.status === 200 && res.type === 'basic';
}

// Chromium rejects cached responses with `redirected === true` when served to a
// navigation request (which happens on Vercel cleanUrls when `/index.html`
// redirects to `/`). Re-wrap redirected responses into a clean Response so
// cached navigations (including query-string URLs like /?utm=...) never fail.
async function stripRedirect(res) {
  if (!res || !res.redirected) return res;
  const body = await res.arrayBuffer();
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers
  });
}

async function putInCache(request, response) {
  if (!cacheableResponse(response)) return;
  const clean = await stripRedirect(response);
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, clean);
}

// Always try the network for thresholds so online users get the latest FDA figures.
async function networkFirst(request, event) {
  try {
    const res = await fetch(request);
    if (cacheableResponse(res)) {
      event.waitUntil(putInCache(request, res.clone()));
    }
    return res;
  } catch {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    throw new Error('Network error and no cache match');
  }
}

async function matchCached(request) {
  const cache = await caches.open(CACHE_NAME);
  const direct = await cache.match(request, { ignoreSearch: true });
  if (direct) return direct;

  if (isNavigation(request)) {
    const url = new URL(request.url);
    if (url.pathname.includes('user-guide')) {
      return (await cache.match('./user-guide/')) || (await cache.match('./user-guide/index.html'));
    }
    return (await cache.match('./')) || (await cache.match('./index.html'));
  }
  return null;
}

// Serve the versioned precached app shell atomically (HTML + JS + CSS always
// match the active CACHE_NAME, preventing mixed-version skew). Updates arrive
// cleanly via the in-app update prompt + SKIP_WAITING lifecycle.
async function cacheFirstAppShell(request, event) {
  const cached = await matchCached(request);
  if (cached) return cached;

  const res = await fetch(request);
  if (cacheableResponse(res)) {
    event.waitUntil(putInCache(request, res.clone()));
  }
  return stripRedirect(res);
}

// For non-precached same-origin assets (e.g. latin-ext fonts or the PDF guide):
// try the network briefly, fall back to cache on slow rural connections, and
// reuse the single in-flight fetch if neither completes before timeout.
async function networkFirstWithTimeout(request, timeoutMs, event) {
  const cache = await caches.open(CACHE_NAME);
  const fetchPromise = fetch(request).then((res) => {
    if (cacheableResponse(res)) {
      event.waitUntil(putInCache(request, res.clone()));
    }
    return res;
  });

  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });

  try {
    const res = await Promise.race([fetchPromise, timeoutPromise]);
    clearTimeout(timerId);
    return res;
  } catch {
    clearTimeout(timerId);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) {
      // Keep the SW alive so the in-flight request can still populate cache.
      event.waitUntil(fetchPromise.catch(() => null));
      return cached;
    }
    // No cached copy exists — await the SAME in-flight fetch (no double fetch).
    return fetchPromise;
  }
}

// Install Event - cache assets cleanly (stripping any cleanUrls redirect flag).
// We intentionally do NOT skipWaiting here: the new worker waits until the user
// accepts the in-app update prompt.
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      console.log('[Service Worker] Caching files...');
      await Promise.all(
        ASSETS.map(async (assetUrl) => {
          const res = await fetch(new Request(assetUrl, { cache: 'reload' }));
          if (!res.ok) throw new Error(`Failed to precache ${assetUrl}: ${res.status}`);
          const clean = await stripRedirect(res);
          await cache.put(assetUrl, clean);
        })
      );
    })
  );
});

// Activate immediately when the page asks us to (via the update prompt)
self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Activate Event - clean old caches
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[Service Worker] Removing old cache:', key);
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  if (!isSameOrigin(url)) return;
  if (url.pathname === '/sw.js' || url.pathname.startsWith('/_vercel/')) return;

  if (isThresholds(url)) {
    e.respondWith(networkFirst(e.request, e));
    return;
  }

  // Precached shell & navigations are served atomically from CACHE_NAME to
  // guarantee HTML/JS/CSS version parity; other assets use timeout-bounded network-first.
  e.respondWith(
    matchCached(e.request).then((cached) => {
      if (cached) return cached;
      if (isNavigation(e.request)) return cacheFirstAppShell(e.request, e);
      return networkFirstWithTimeout(e.request, NETWORK_TIMEOUT_MS, e);
    })
  );
});
