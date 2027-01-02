// New Monis Store Bill - service worker: lets the app open with no internet.
// Change VERSION whenever you upload new app files.
const VERSION = "nm-store-bill-v1.1.0";
const SHELL = ["./", "./index.html", "./styles.css", "./app.js", "./config.js", "./logo.jpg",
  "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))));
});

// Stock and Snacks live on the same web address and an update of theirs may empty this cache: fill it again when that happens.
async function ensureShell() {
  const c = await caches.open(VERSION);
  for (const u of SHELL) if (!(await c.match(u))) { try { const r = await fetch(u, { cache: "reload" }); if (r.ok) await c.put(u, r); } catch (_) {} }
}

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("nm-store-bill-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// App files: answer from the cache at once (works offline), and refresh the cache
// in the background when online. Database calls (other domain) are never cached.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  const key = req.mode === "navigate" ? "./index.html" : req;
  if (req.mode === "navigate") e.waitUntil(ensureShell());
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(key, { ignoreSearch: true });
      const network = fetch(req)
        .then((res) => { if (res && res.ok) cache.put(key, res.clone()); return res; })
        .catch(() => null);
      if (cached) return cached;
      const res = await network;
      return res || new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
    })
  );
});
