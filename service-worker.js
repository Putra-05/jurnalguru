/* =====================================================================
   Service Worker — Jurnal Guru PWA (Offline-First)
   Strategi:
   - App Shell & aset CDN statis: Cache First / Stale-While-Revalidate
   - Navigasi halaman (index.html): Network First dengan fallback Cache
   - Permintaan API/Auth Supabase: Network Only (sinkronisasi ditangani Dexie.js)
   ===================================================================== */

// Naikkan versi setiap kali ada perubahan pada index.html / manifest.json / SW
const CACHE_NAME = 'jurnal-guru-pwa-v10';

// Aset lokal & library CDN yang di-cache agar aplikasi tetap bisa dibuka offline
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  'https://cdn.tailwindcss.com',
  'https://cdn.jsdelivr.net/npm/dexie@4.0.8/dist/dexie.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js',
  'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js',
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap'
];

/**
 * Helper: menyimpan respons ke cache hanya jika valid (status 2xx atau opaque).
 * Respons partial (206) dan error gagal cache diabaikan agar SW tetap stabil.
 */
function safeCachePut(cacheName, request, response) {
  if (!response) return;
  const isCacheable = (response.ok && response.status !== 206) || response.type === 'opaque';
  if (!isCacheable) return;

  const copy = response.clone();
  caches.open(cacheName)
    .then((cache) => cache.put(request, copy))
    .catch(() => {
      // Abaikan jika penyimpanan cache browser penuh atau ditolak
    });
}

// 1. INSTALL: Pre-cache aset aplikasi & library CDN satu per satu
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        await Promise.allSettled(
          PRECACHE_ASSETS.map(async (url) => {
            const isExternal = url.startsWith('http');
            try {
              const res = await fetch(url, { mode: isExternal ? 'cors' : 'same-origin' });
              if (res && ((res.ok && res.status !== 206) || res.type === 'opaque')) {
                await cache.put(url, res);
                return;
              }
            } catch (_err) {
              // Lanjut ke fallback no-cors untuk CDN eksternal tertentu (mis. Tailwind Play CDN)
            }

            if (isExternal) {
              try {
                const opaqueRes = await fetch(url, { mode: 'no-cors' });
                if (opaqueRes && (opaqueRes.ok || opaqueRes.type === 'opaque')) {
                  await cache.put(url, opaqueRes);
                }
              } catch (_err2) {
                // Abaikan jika 1 CDN sedang tidak terjangkau agar instalasi SW tetap sukses
              }
            }
          })
        );
      })
      .then(() => self.skipWaiting())
  );
});

// 2. ACTIVATE: Bersihkan cache versi lama & langsung kendalikan tab terbuka
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// 3. FETCH: Atur strategi offline-first untuk aset statis & lewati endpoint Supabase
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_err) {
    return;
  }

  // Lewati protokol non-HTTP (mis. chrome-extension://, data:, blob:)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Jangan pernah meng-cache endpoint API, Auth, Storage, atau Realtime Supabase
  const isSupabaseRequest =
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('supabase.in') ||
    url.pathname.includes('/rest/v1/') ||
    url.pathname.includes('/auth/v1/') ||
    url.pathname.includes('/storage/v1/') ||
    url.pathname.includes('/realtime/v1/');

  if (isSupabaseRequest) return;

  // Navigasi halaman (index.html): Network-First dengan fallback Cache
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          // Hanya perbarui cache index.html jika server merespons OK (bukan 404/500)
          if (res && res.ok) {
            safeCachePut(CACHE_NAME, './index.html', res);
          }
          return res;
        })
        .catch(async () => {
          const cachedIndex = await caches.match('./index.html', { ignoreSearch: true });
          if (cachedIndex) return cachedIndex;
          const cachedRoot = await caches.match('./', { ignoreSearch: true });
          if (cachedRoot) return cachedRoot;
          return new Response(
            '<!DOCTYPE html><html lang="id"><meta charset="utf-8"><title>Offline</title><body style="font-family:sans-serif;padding:24px;text-align:center;"><h2>Sedang Offline</h2><p>Halaman belum tersimpan di cache. Hubungkan internet sekali lalu muat ulang aplikasi.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
    return;
  }

  // Aset statis (JS/CSS/Fonts/Manifest): Stale-While-Revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          safeCachePut(CACHE_NAME, req, res);
          return res;
        })
        .catch(() => cached || Response.error());

      return cached || networkFetch;
    })
  );
});
