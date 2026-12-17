const CACHE_NAME = '__LOTUS_CACHE_NAME__';
const FALLBACK_SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'lotus-icon.svg',
  'apple-touch-icon.png',
  'icon-192.png',
  'OFL-1.1.txt',
  'THIRD-PARTY-NOTICES.txt',
  'PRIVACY.txt',
];
const NAV_TIMEOUT_MS = 2500;

function resolveScopeUrl(relPath) {
  const scope = self.registration?.scope || `${self.location.origin}/`;
  const clean = relPath === '/' ? './' : relPath.replace(/^\/+/, '');
  return new URL(clean, scope).href;
}

function isHtmlResponse(res) {
  if (!res || !res.ok) return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html');
}

function escapeHtmlAttr(val) {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function fetchAndCacheWithRetry(cache, relUrl, retries = 1) {
  const fullUrl = resolveScopeUrl(relUrl);
  const expectHtml = relUrl === './' || relUrl === 'index.html';
  let lastReason = 'network error';
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(fullUrl, { cache: 'reload' });
      if (res && res.ok && (!expectHtml || isHtmlResponse(res))) {
        await cache.put(fullUrl, res.clone());
        return;
      }
      lastReason = res ? `HTTP ${res.status}` : 'empty response';
    } catch (err) {
      lastReason = err instanceof Error ? err.message : 'fetch failed';
    }
  }
  throw new Error(`Precache failed for ${relUrl} (${lastReason})`);
}

async function precacheAppAssets() {
  let urls = FALLBACK_SHELL;
  const manifestUrl = resolveScopeUrl('precache-manifest.json');
  const manifestResp = await fetch(manifestUrl, { cache: 'no-store' });
  if (manifestResp.ok) {
    const data = await manifestResp.json();
    if (!Array.isArray(data?.urls) || data.urls.length === 0) {
      throw new Error('Precache manifest has no URLs');
    }
    urls = data.urls;
  } else if (manifestResp.status !== 404) {
    throw new Error(`Precache manifest failed with HTTP ${manifestResp.status}`);
  }

  const cache = await caches.open(CACHE_NAME);
  try {
    // Bounded batching (4 at a time) avoids socket exhaustion; ANY failed asset rejects install atomically (LP-29)
    const BATCH_SIZE = 4;
    for (let i = 0; i < urls.length; i += BATCH_SIZE) {
      const slice = urls.slice(i, i + BATCH_SIZE);
      await Promise.all(slice.map((u) => fetchAndCacheWithRetry(cache, u, 1)));
    }

    // Verify every required asset is actually stored in CACHE_NAME before allowing skipWaiting()
    for (const u of urls) {
      const hit = await cache.match(resolveScopeUrl(u));
      if (!hit) {
        throw new Error(`Precache verification missing ${u}`);
      }
    }
  } catch (err) {
    // Clean up incomplete cache so broken partial caches never linger or replace a working cache
    await caches.delete(CACHE_NAME).catch(() => undefined);
    throw err;
  }
}

async function isCurrentCacheComplete() {
  const hasCache = await caches.has(CACHE_NAME);
  if (!hasCache) return false;
  const cache = await caches.open(CACHE_NAME);
  const indexHit = await cache.match(resolveScopeUrl('index.html'));
  const rootHit = await cache.match(resolveScopeUrl('./'));
  if (!isHtmlResponse(indexHit) || !isHtmlResponse(rootHit)) return false;
  const keys = await cache.keys();
  const hasJs = keys.some((req) => new URL(req.url).pathname.endsWith('.js'));
  const hasCss = keys.some((req) => new URL(req.url).pathname.endsWith('.css'));
  return keys.length >= FALLBACK_SHELL.length && hasJs && hasCss;
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppAssets().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Only purge older caches once CACHE_NAME is verified complete (LP-29 defense-in-depth)
      const complete = await isCurrentCacheComplete();
      if (complete) {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      }
      await self.clients.claim();
    })()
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

async function buildOfflineShellResponse(cachedShell, reqUrl, scopePathname, rootHref) {
  const relPath = reqUrl.pathname.startsWith(scopePathname)
    ? reqUrl.pathname.slice(scopePathname.length)
    : reqUrl.pathname.replace(/^\/+/, '');
  // For nested missing routes (e.g. /deep/nested/route or /lotuspay/deep/nested/route),
  // inject same-origin <base href="rootHref" /> so relative ./assets/* resolve to scope root (LP-45)
  if (relPath.includes('/')) {
    const html = await cachedShell.text();
    const safeBase = escapeHtmlAttr(rootHref);
    const patched = /<base\s/i.test(html)
      ? html
      : html.replace(/<head>/i, () => `<head><base href="${safeBase}" />`);
    return new Response(patched, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  return cachedShell;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const rootHref = resolveScopeUrl('./');
  const indexHref = resolveScopeUrl('index.html');
  const scopePathname = new URL(rootHref).pathname;

  // Never intercept precache-manifest.json so freshness checks hit network directly
  if (url.pathname === `${scopePathname}precache-manifest.json`) return;

  // Network-first with 2.5s timeout for HTML navigations; ONLY cache text/html into app shell (LP-28)
  if (req.mode === 'navigate' || url.href === rootHref || url.href === indexHref) {
    event.respondWith(
      fetchWithTimeout(req, NAV_TIMEOUT_MS)
        .then((resp) => {
          if (resp && resp.ok && resp.type === 'basic' && isHtmlResponse(resp)) {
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
          if (url.href !== rootHref && url.href !== indexHref) {
            const exact = (await cache.match(req)) || (await cache.match(url.href));
            if (exact && !isHtmlResponse(exact)) {
              return exact;
            }
          }
          const cachedShell =
            (await cache.match(indexHref)) ||
            (await cache.match(rootHref)) ||
            (await cache.match(req));
          if (cachedShell && isHtmlResponse(cachedShell)) {
            return buildOfflineShellResponse(cachedShell, url, scopePathname, rootHref);
          }
          return cachedShell || new Response('LotusPay offline shell unavailable.', { status: 503 });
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
        // If an older working cache was preserved (BLUE-NEW-02), serve matching assets offline before failing
        const preserved = (await caches.match(req)) || (await caches.match(url.href));
        if (preserved) {
          return preserved;
        }
        // Optional font fallback requested offline returns spec-valid empty 204 (null body!)
        if (url.pathname.endsWith('.woff') || url.pathname.endsWith('.woff2')) {
          return new Response(null, { status: 204 });
        }
        return new Response('Asset unavailable offline.', { status: 503 });
      }
    })
  );
});
