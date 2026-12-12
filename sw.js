/**
 * AETHER RIFT v2.0 Service Worker
 * - Atomic versioned precache (aether-rift-v8) using relative ./ paths for GitHub Pages subpath compatibility
 * - Coherent version-locked cache-first graph for HTML navigations & core static assets (zero mixed-version skew)
 * - Post-precache skipWaiting + clients.claim so returning tabs receive v2.1 immediately on reload
 */

const CACHE_NAME = 'aether-rift-v10';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './styles/main.css',
  './src/app.js',
  './src/input/controller.js',
  './src/engine/constants.js',
  './src/engine/prng.js',
  './src/engine/spatialHash.js',
  './src/engine/physics.js',
  './src/engine/entities.js',
  './src/engine/biomes.js',
  './src/engine/odyssey.js',
  './src/engine/narrative.js',
  './src/engine/upgrades.js',
  './src/engine/waves.js',
  './src/engine/boss.js',
  './src/engine/simulation.js',
  './src/engine/aiPilot.js',
  './src/engine/replay.js',
  './src/engine/dailySeed.js',
  './src/engine/storage.js',
  './src/render/spacetimeGrid.js',
  './src/render/particles.js',
  './src/render/hudCanvas.js',
  './src/render/renderer.js',
  './src/audio/synth.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        CORE_ASSETS.map(async (assetUrl) => {
          const res = await fetch(new Request(assetUrl, { cache: 'reload' }));
          if (!res.ok) {
            throw new Error(`Failed to precache ${assetUrl}: HTTP ${res.status}`);
          }
          await cache.put(assetUrl, res);
        })
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('aether-rift-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

async function serveFromVersionedCache(request, isNavigation) {
  const cache = await caches.open(CACHE_NAME);

  if (isNavigation) {
    const cachedNav =
      (await cache.match(request, { ignoreSearch: true })) ||
      (await cache.match('./index.html')) ||
      (await cache.match('./'));
    if (cachedNav) {
      return cachedNav;
    }
    try {
      return await fetch(request);
    } catch {
      return new Response('Offline — Aether Rift cache unavailable.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  }

  const cachedAsset = await cache.match(request);
  if (cachedAsset) {
    return cachedAsset;
  }

  try {
    return await fetch(request);
  } catch {
    return new Response('Resource unavailable offline.', {
      status: 504,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  const isNavigation =
    request.mode === 'navigate' ||
    request.destination === 'document' ||
    (request.headers.get('accept') || '').includes('text/html');

  event.respondWith(serveFromVersionedCache(request, isNavigation));
});
