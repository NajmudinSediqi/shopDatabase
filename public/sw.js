/* Generated build replaces the version token. Private API/HTML is never cached. */
const CACHE = "noor-offline-__NOOR_BUILD__";
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const response = await fetch("/offline-assets.json", { cache: "no-store", credentials: "omit" });
    if (!response.ok) throw Error("Offline assets unavailable");
    const assets = await response.json();
    const cache = await caches.open(CACHE);
    await cache.addAll(["/_shell.html", "/offline.html", "/manifest.webmanifest", "/branding/noor-logo.svg", ...assets]);
  })());
});
self.addEventListener("activate", event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith("noor-offline-") && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/_server")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request, { signal: AbortSignal.timeout(7000) }).then(response => response.status >= 500 ? caches.match("/_shell.html").then(cached => cached || response) : response).catch(async () => await caches.match("/_shell.html") || await caches.match("/offline.html")));
    return;
  }
  if (url.pathname.startsWith("/assets/") || ["/manifest.webmanifest", "/offline.html"].includes(url.pathname))
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
});
self.addEventListener("sync", event => {
  if (event.tag === "noor-pending") event.waitUntil(self.clients.matchAll({ type: "window" }).then(clients => { for (const client of clients) client.postMessage({ type: "sync-pending" }); }));
});
