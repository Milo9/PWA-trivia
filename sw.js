// Stamped by scripts/stamp-version.js — do not edit by hand.
// Changes automatically whenever app shell or question data changes,
// which forces old cached data to be replaced next time we're online.
const CACHE_VERSION = "v1-e8eedab3";

// Per-file content hashes for everything CACHE_VERSION covers. Lets
// precache() tell which files actually changed and copy the rest forward
// from the previous cache instead of re-downloading all of it on every
// ship. Files not listed here (icons, "./") are always re-fetched.
const FILE_HASHES = {
  "index.html": "70b8bec667dbe9bc",
  "styles.css": "4e210e834707f49d",
  "storage-logic.js": "6c5f21de4ccde535",
  "game-logic.js": "2329b5e451f4117f",
  "feedback-queue.js": "0f9dff1864cd05b6",
  "app.js": "f78e8a2ec4e5c69c",
  "manifest.webmanifest": "0095442db9e18c94",
  "version.json": "9d66aaf0bae81bb7",
  "data/categories.json": "4e6b24c669385702",
  "data/daily.json": "9c768a12afa8d150",
  "data/questions/animals-nature.json": "59cd0a627251678f",
  "data/questions/arts-literature.json": "b4f9c6172503e9fc",
  "data/questions/big-bang-theory.json": "aa4ef622651a9a78",
  "data/questions/business-brands.json": "abba9cd4ddc9005d",
  "data/questions/catchphrases.json": "f79e4f4ee7b3bd58",
  "data/questions/civics-law-economics.json": "089da46b48dd91cf",
  "data/questions/film-tv.json": "fa2c0497b31e62b6",
  "data/questions/food-drink.json": "121705543c011576",
  "data/questions/friends.json": "0be448868e2c245c",
  "data/questions/games-toys.json": "ea68442a9a625d57",
  "data/questions/general.json": "01703339d39b389e",
  "data/questions/geography.json": "6974dc7b2b2c97c0",
  "data/questions/history.json": "2c66c43be3e7e912",
  "data/questions/music.json": "1f9cb831480d3687",
  "data/questions/mythology-religion.json": "4fb63278cae59512",
  "data/questions/science-technology.json": "a967d54cb214dfbb",
  "data/questions/space-astronomy.json": "5f050c64fae7949f",
  "data/questions/sports.json": "89661d10977de0c8",
  "data/questions/tv-catchphrases.json": "2b584ea586dd4965",
  "data/questions/world-cultures.json": "c04e39de7a690eb2"
};

const CACHE_NAME = `trivia-cache-${CACHE_VERSION}`;

const APP_SHELL = [
  "./",
  "index.html",
  "styles.css",
  "game-logic.js",
  "storage-logic.js",
  "feedback-queue.js",
  "app.js",
  "manifest.webmanifest",
  "version.json",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "data/categories.json",
  "data/daily.json",
];

const MANIFEST_KEY = "__manifest__";
let offlineState = { type: "OFFLINE_STATUS", status: "checking", completed: 0, total: 0 };

// A stall timeout, not a total one: it restarts whenever bytes arrive, so a
// slow but steady connection always finishes, while one that stops
// delivering (dead hotel wifi) fails within this window and can be retried.
const STALL_TIMEOUT_MS = 30_000;
// Few enough parallel downloads that each file makes visible progress on a
// slow link, instead of ~26 trickling streams all finishing at the very end.
const DOWNLOAD_CONCURRENCY = 4;

async function fetchForOffline(url) {
  const controller = new AbortController();
  let timer;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
  };
  restartTimer();
  try {
    const response = await fetch(url, { cache: "no-store", signal: controller.signal });
    const chunks = [];
    if (!response.body) chunks.push(new Uint8Array(await response.arrayBuffer())); // no streaming support
    else {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        restartTimer();
      }
    }
    const body = await new Blob(chunks).arrayBuffer();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } finally { clearTimeout(timer); }
}

async function shortHash(response) {
  const digest = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

// Runs task(item) for every item with at most `limit` in flight; settles like
// Promise.allSettled so one failure doesn't abandon the other downloads (a
// retry then only needs the files that failed).
async function settleLimited(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { status: "fulfilled", value: await task(items[index]) }; }
      catch (reason) { results[index] = { status: "rejected", reason }; }
    }
  }));
  return results;
}

async function publishOfflineStatus(status, completed = 0, total = 0) {
  offlineState = { type: "OFFLINE_STATUS", status, completed, total };
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of clients) if (client.url.startsWith(self.registration.scope)) client.postMessage(offlineState);
}

async function offlineStatus() {
  if (offlineState.status === "downloading") return offlineState;
  const cache = await caches.open(CACHE_NAME);
  const urls = [...new Set([...APP_SHELL, ...Object.keys(FILE_HASHES).filter(url => url.startsWith("data/questions/"))])];
  const present = await Promise.all(urls.map(url => cache.match(url)));
  const ready = await cache.match(MANIFEST_KEY) && present.every(Boolean);
  return { type: "OFFLINE_STATUS", status: ready ? "ready" : "failed", completed: present.filter(Boolean).length, total: urls.length };
}

// Picks the previous cache that actually carries a hash manifest (an
// interrupted install can leave a partial, manifest-less cache behind that
// would otherwise win by being listed first).
async function findPreviousCache() {
  const names = (await caches.keys()).filter((n) => n.startsWith("trivia-cache-") && n !== CACHE_NAME);
  for (const name of names) {
    const cache = await caches.open(name);
    if (await cache.match(MANIFEST_KEY)) return cache;
  }
  return names.length ? caches.open(names[0]) : null;
}

async function readManifest(cache) {
  const res = await cache.match(MANIFEST_KEY);
  if (!res) return null;
  try {
    return await res.json();
  } catch (e) {
    return null;
  }
}

async function precache() {
  await publishOfflineStatus("downloading");
  const cache = await caches.open(CACHE_NAME);

  // Every category's question file too, so a fresh install has all data
  // cached before the user ever opens a category. FILE_HASHES lists exactly
  // the question files categories.json names (stamp-version.js builds it
  // from there), so there's no need to download categories.json first.
  const dataUrls = Object.keys(FILE_HASHES).filter(url => url.startsWith("data/questions/"));

  const oldCache = await findPreviousCache();
  const oldManifest = oldCache ? await readManifest(oldCache) : null;
  const urls = [...new Set([...APP_SHELL, ...dataUrls])];
  let completed = 0;
  await publishOfflineStatus("downloading", completed, urls.length);

  const downloads = await settleLimited(urls, DOWNLOAD_CONCURRENCY, async (url) => {
    const hash = FILE_HASHES[url === "./" ? "index.html" : url];
    if (hash) {
      // Already in this build's cache from an interrupted install or an
      // earlier repair? Keep it if it's intact. (The fetch handler can also
      // put unverified copies here, hence the hash check.)
      const existing = await cache.match(url);
      if (existing && await shortHash(existing) === hash) {
        await publishOfflineStatus("downloading", ++completed, urls.length);
        return;
      }
      if (oldCache && oldManifest && oldManifest[url] === hash) {
        const cached = await oldCache.match(url);
        if (cached) {
          await cache.put(url, cached.clone());
          await publishOfflineStatus("downloading", ++completed, urls.length);
          return;
        }
      }
    }
    // Deliberately NOT caught here: if this fails, install must fail
    // too, so the browser keeps the previous (working) cache instead
    // of activating a new one that's missing app shell or question data.
    const fresh = await fetchForOffline(url);
    if (!fresh.ok) throw new Error(`Precache fetch failed for ${url}: ${fresh.status}`);
    if (hash && await shortHash(fresh) !== hash) throw new Error(`File changed during download: ${url}`);
    await cache.put(url, fresh);
    await publishOfflineStatus("downloading", ++completed, urls.length);
  });
  const failed = downloads.find(result => result.status === "rejected");
  if (failed) throw failed.reason;

  await cache.put(MANIFEST_KEY, new Response(JSON.stringify(FILE_HASHES)));
  await publishOfflineStatus("ready", completed, urls.length);
}

// No skipWaiting() here: a new build installs (and precaches) in the
// background, then waits until either the page asks for it (the "update
// ready" toast in app.js posts SKIP_WAITING) or every tab of the old version
// is closed — so a session never runs the old app.js against a swapped-out
// cache, and a fresh launch always comes up on the newest version.
let precacheTask = null;
function downloadOffline() {
  if (!precacheTask) precacheTask = precache().catch(async error => {
    await publishOfflineStatus("failed");
    throw error;
  }).finally(() => { precacheTask = null; });
  return precacheTask;
}

self.addEventListener("install", (event) => {
  event.waitUntil(downloadOffline());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
  if (event.data && event.data.type === "GET_OFFLINE_STATUS") {
    event.waitUntil(offlineStatus().then(status => {
      if (event.ports[0]) event.ports[0].postMessage(status);
      else if (event.source) event.source.postMessage(status);
    }));
  }
  if (event.data && event.data.type === "REPAIR_OFFLINE_CACHE") {
    event.waitUntil(downloadOffline().catch(() => {}));
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith("trivia-cache-") && n !== CACHE_NAME)
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

// Cache-first, no background revalidation. Everything the app needs is
// precached and content-hashed: freshness comes from a new build stamping a
// new CACHE_VERSION (the browser re-checks sw.js on every launch), not from
// re-fetching files that can't have changed under the same version. The old
// stale-while-revalidate handler re-downloaded the entire ~7.6MB question
// corpus in the background on every single online launch.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(event.request);
      if (cached) return cached;

      // Not precached (or precache still in flight on a first visit): go to
      // the network and keep a copy so a later offline load has it.
      try {
        const res = await fetch(event.request);
        if (res && res.ok && new URL(event.request.url).origin === self.location.origin) {
          cache.put(event.request, res.clone());
        }
        return res;
      } catch (e) {
        if (event.request.mode === "navigate") {
          const fallback = await cache.match("index.html");
          if (fallback) return fallback;
        }
        return new Response("Offline and not cached.", { status: 503 });
      }
    })()
  );
});
