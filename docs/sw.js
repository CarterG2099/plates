/**
 * sw.js — offline shell.
 *
 * Local-first data is worthless if the app that reads it needs the network to
 * load. This caches the shell so a cold start in a gym with no signal still
 * opens.
 *
 * ── Bump CACHE_VERSION whenever a precached file changes. ────────────────────
 * Nothing else invalidates the cache. Forgetting means users keep an old shell.
 *
 * Deliberate choices, several of them learned from budget's service worker
 * (which reached v9 and eventually gave up on caching anything but icons):
 *
 * - **Navigations are network-first.** Cache-first HTML is how a deploy fails to
 *   land and you spend an afternoon wondering why. Offline falls back to cache.
 * - **Same-origin code is network-first**, like navigations. Stale-while-
 *   revalidate was tried and was a mistake: it serves the *previous* build on
 *   every load and fetches the new one for next time, so a fresh index.html can
 *   pair with month-old JS. That produced real bugs — missing functions
 *   rendering as "undefined" — that looked like application faults. A handful of
 *   small files are not worth that class of confusion.
 * - **Vendor and icons stay stale-while-revalidate**, because they're version-
 *   pinned and genuinely don't change.
 * - **Supabase and Open Food Facts are never intercepted.** Caching auth tokens
 *   or API responses would be actively harmful; those either reach the network
 *   or fail honestly, and the app already handles failing honestly.
 * - **Only GET.** A cached POST would be a silent data-loss bug.
 *
 * Budget's worker notes that Safari has had trouble when a service worker
 * intercepts ES module imports. That was the reason it stopped caching scripts.
 * This one does cache them, because offline is a hard requirement here rather
 * than a nice-to-have — if module loading ever misbehaves on iOS, the fix is to
 * add a `request.destination === 'script'` bail-out in `onFetch`, not to rework
 * the whole strategy.
 */

const CACHE_VERSION = 'plates-v336';

/** The shell. Everything needed to open the app and read local data. */
const SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/tokens.css',
  '/css/base.css',
  '/css/components.css',
  '/css/pages.css',
  '/js/app.js',
  '/js/supabase.js',
  '/js/local.js',
  '/js/sync.js',
  '/js/food.js',
  '/js/lookup.js',
  '/js/scanner.js',
  '/js/photo.js',
  '/js/progress.js',
  '/js/messages.js',
  '/js/e2ee.js',
  '/js/camera.js',
  '/js/workout.js',
  '/js/muscle-map.js',
  '/js/motion.js',
  '/js/back.js',
  '/js/keyboard.js',
  '/js/batch.js',
  '/js/cook.js',
  '/js/prices.js',
  '/js/week.js',
  '/js/recipe-nutrition.js',
  '/js/standards.js',
  '/js/import-hevy.js',
  '/js/stats.js',
  '/js/push.js',
  '/js/reminders.js',
  '/js/rings.js',
  '/js/grocery.js',
  '/js/measures.js',
  '/js/watch.js',
  '/js/recipes.js',
  '/js/vendor/alpine.esm.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
  '/icons/badge-96.png',
];

/**
 * supabase-js comes from a CDN, and app.js reads `window.supabase` at module
 * load — so without this, an offline cold start dies before rendering anything.
 * Cached separately because a CDN hiccup must not fail the whole install.
 */
const VENDOR = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.107.0/dist/umd/supabase.js',
  // The barcode reader on phones without a built-in one (iPhone). Fetched when
  // the scanner first opened, it wasn't there offline, which is when a store
  // aisle needs it. About 100 KB, once per version. Same URL as scanner.js.
  'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js',
];

/** Hosts that must always talk to the network, never the cache. */
const NEVER_CACHE = ['supabase.co', 'openfoodfacts.org', 'nal.usda.gov'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // Straight from the server: the browser's own cache keeps each file up to
    // ten minutes, and a new version filled from it mixed old files with new.
    await cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })));

    for (const url of VENDOR) {
      try {
        await cache.add(new Request(url, { mode: 'cors' }));
      } catch {
        // Offline install, or the CDN is down. The app still works online; it
        // just won't have this cached until the next successful visit.
      }
    }
    await self.skipWaiting();
  })());
});

// Every cache but this version's goes, except the exercise clips and stills the
// page saved itself (motion.js): they are downloads, not the app shell, and a
// new version of the app doesn't make them stale.
const KEEP = new Set(['plates-motion']);

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE_VERSION && !KEEP.has(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (NEVER_CACHE.some((host) => url.hostname.endsWith(host))) return;

  // Page loads: fresh if possible, cached if not, and cached after a few
  // seconds on a weak signal rather than a blank screen for as long as it takes.
  if (request.mode === 'navigate') {
    event.respondWith(openPage(event));
    return;
  }

  const sameOrigin = url.origin === self.location.origin;
  const isVendor = VENDOR.includes(url.href);

  // Pinned or immutable: serve instantly, refresh behind the scenes.
  if (isVendor || /\.(png|jpg|svg|webmanifest)$/.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // Our own code: correct beats fast. Offline still falls back to the cache.
  // A page that opened from the cache gets its code from the cache too, so it
  // never pairs with a newer build's modules.
  if (sameOrigin) {
    event.respondWith(fromCache.has(event.clientId) ? cacheFirst(request) : networkFirst(request));
  }
});

/** How long a page load waits on the network before opening from the cache. */
const NETWORK_WAIT_MS = 3000;

/** The pages (by client id) that opened from the cache. */
const fromCache = new Set();

async function openPage(event) {
  const { request } = event;
  const cache = await caches.open(CACHE_VERSION);
  const network = fetch(request.url, { cache: 'no-store' }).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  });
  network.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(() => resolve('slow'), NETWORK_WAIT_MS));
  try {
    const first = await Promise.race([network, slow]);
    if (first !== 'slow') return first;
  } catch {
    // Offline: the cache below.
  }
  const cached = (await cache.match(request)) ?? (await cache.match('/index.html'));
  if (cached) {
    if (event.resultingClientId) fromCache.add(event.resultingClientId);
    return cached;
  }
  // Nothing saved yet (a first visit): all there is to do is wait.
  return network.catch(() => Response.error());
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  return (await cache.match(request)) ?? networkFirst(request);
}

/**
 * @param {boolean} indexFallback  only for navigations. Falling back to the page
 *   for *any* request would hand HTML to a <script> tag, turning an offline miss
 *   into a syntax error.
 */
async function networkFirst(request, indexFallback = false) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    // `no-store`, or this is network-first in name only. GitHub Pages serves our
    // code with max-age=600, and a plain fetch() here is happily answered from
    // the browser's HTTP cache — so a deploy could take ten minutes to land even
    // though this function looks like it always asks the network. Measured: a
    // page loaded minutes after a deploy was still running the previous build.
    const response = await fetch(request.url, { cache: 'no-store' });
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    return indexFallback ? (await cache.match('/index.html')) ?? Response.error() : Response.error();
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);

  const network = fetch(request)
    .then((response) => {
      // Opaque responses have status 0 and would poison the cache.
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);

  return cached ?? (await network) ?? Response.error();
}

/** Lets the page force an update without waiting for a reload cycle. */
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

// ---- push --------------------------------------------------------------------

/**
 * "You left a workout running", sent by the notify-idle-workouts function.
 *
 * A worker woken for a push must show a notification — Chrome subscribed us
 * with userVisibleOnly, and swallowing one silently eventually revokes the
 * permission. So a malformed payload still surfaces something rather than
 * nothing.
 */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data?.json() ?? {}; } catch { /* falls through to defaults */ }

  event.waitUntil(self.registration.showNotification(data.title || 'Plates', {
    body: data.body || 'You have a workout still running.',
    icon: '/icons/icon-192.png',
    // Not the app icon. Android throws the badge's colour away and fills its
    // opaque part with the system accent, so an image with no alpha channel —
    // which every icon here is — arrives as a solid white box. badge-96 is the
    // same logo cut as a silhouette; see tools/badge.mjs.
    badge: '/icons/badge-96.png',
    // Replaces its predecessor rather than stacking, so a second reminder about
    // the same session does not become two things to dismiss.
    tag: data.tag || 'plates',
    renotify: true,
    // A meds reminder's Taken button. The token in `taken` is the only
    // authority the button carries: the worker has no sign-in to send.
    actions: Array.isArray(data.actions) ? data.actions : [],
    data: { url: data.url || '/#train', taken: data.taken ?? null },
  }));
});

/** Focus the tab that is already open rather than opening a second one. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  // Taken is answered here, without opening the app.
  const taken = event.notification.data?.taken;
  if (event.action === 'taken' && taken?.url && taken?.token) {
    event.waitUntil(fetch(taken.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: taken.token }),
    }).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      // A 200 that marked nothing (a code it didn't know) is not taken either:
      // open the app, where the button works, rather than say nothing.
      const answer = await r.json().catch(() => ({}));
      if (answer?.taken !== true) throw new Error('not recorded');
      // An open app shows the tick now rather than at its next start.
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clients) client.postMessage('reminder-taken');
    })
      // Not recorded, so open the app, where the same reminder has a button.
      .catch(() => self.clients.openWindow('/#reminders')));
    return;
  }

  // A tap on the notification itself goes to the reminder's Taken button.
  // iPhone shows no buttons on a web app's notification, so this is the only
  // way to it there. An open window is already past reading its address, so
  // it is told instead.
  const target = taken ? '/#reminders' : (event.notification.data?.url || '/');

  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        if (taken) client.postMessage('open-reminders');
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
