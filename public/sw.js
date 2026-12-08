const CACHE_NAME = '__LOTUS_CACHE_NAME__';
const FALLBACK_SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'lotus-icon.svg',
  'apple-touch-icon.png',
  'icon-192.png',
];
const NAV_TIMEOUT_MS = 2500;

function resolveScopeUrl(relPath) {
  const scope = self.registration?.scope || `${self.location.origin}/`;
  const clean = relPath === '/' ? './' : relPath.replace(/^\/+/, '');
  return new URL(clean, scope).href;
}

async function fetchAndCacheWithRetry(cache, relUrl, retries = 1) {
  const fullUrl = resolveScopeUrl(relUrl);
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(fullUrl, { cache: 'reload' });
      if (res && res.ok) {
        await cache.put(fullUrl, res.clone());
        return true;
      }
    } catch {
      // Retry once cleanly
    }
  }
  return false;
}

async function precacheAppAssets() {
  const cache = await caches.open(CACHE_NAME);
  let urls = FALLBACK_SHELL;
  try {
    const resp = await fetch(resolveScopeUrl('precache-manifest.json'), { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data?.urls) && data.urls.length > 0) {
        urls = data.urls;
      }
    }
  } catch {
    // Use fallback list when manifest is absent
  }

  // Bounded batching (4 at a time) avoids socket exhaustion / dropped 503 assets on mobile or local preview servers
  const BATCH_SIZE = 4;
  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    const slice = urls.slice(i, i + BATCH_SIZE);
    await Promise.all(slice.map((u) => fetchAndCacheWithRetry(cache, u, 1)));
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppAssets().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(req, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(req, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const rootHref = resolveScopeUrl('./');
  const indexHref = resolveScopeUrl('index.html');
  const scopePathname = new URL(rootHref).pathname;

  // Network-first with 2.5s timeout for HTML navigations; updates BOTH scope root & index.html cleanly!
  if (req.mode === 'navigate' || url.href === rootHref || url.href === indexHref) {
    event.respondWith(
      fetchWithTimeout(req, NAV_TIMEOUT_MS)
        .then((resp) => {
          if (resp && resp.ok && resp.type === 'basic') {
            const copyA = resp.clone();
            const copyB = resp.clone();
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((c) => Promise.all([c.put(indexHref, copyA), c.put(rootHref, copyB)]))
            );
          }
          return resp;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const cached =
            (await cache.match(indexHref)) ||
            (await cache.match(rootHref)) ||
            (await cache.match(req));
          return cached || new Response('LotusPay offline shell unavailable.', { status: 503 });
        })
    );
    return;
  }

  // Immutable Vite hashed assets (<scope>/assets/*): pure cache-first (zero wasted offline revalidation!)
  const isHashedAsset = url.pathname.startsWith(`${scopePathname}assets/`);
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = (await cache.match(req)) || (await cache.match(url.href));
      if (cached) {
        if (!isHashedAsset) {
          const revalidate = fetch(req)
            .then((resp) => {
              if (resp && resp.ok && resp.type === 'basic') {
                return cache.put(url.href, resp.clone()).then(() => resp);
              }
              return resp;
            })
            .catch(() => null);
          event.waitUntil(revalidate);
        }
        return cached;
      }

      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok && fresh.type === 'basic') {
          await cache.put(url.href, fresh.clone());
        }
        return fresh;
      } catch {
        // Optional font fallback requested offline returns spec-valid empty 204 (null body!)
        if (url.pathname.endsWith('.woff') || url.pathname.endsWith('.woff2')) {
          return new Response(null, { status: 204 });
        }
        return new Response('Asset unavailable offline.', { status: 503 });
      }
    })
  );
});
