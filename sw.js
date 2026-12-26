const cachePrefix = `vivlia:${self.registration.scope}:`;
const cacheName = cachePrefix + "2026-12-26T08:19:21Z";
const assets = ["./", "index.html", "style.css", "start.js", "app.js", "build.js", "epub.js", "pdf.js",
  "manifest.webmanifest", "vendor/fflate.js", "icon-192.png", "icon-512.png"];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const manifest = await fetch("vendor/pdfjs/offline-assets.json", { cache: "reload" });
    if (!manifest.ok) throw Error("PDF resources could not be cached.");
    const files = [...assets, ...await manifest.json()];
    for (let index = 0; index < files.length; index += 12) {
      await cache.addAll(files.slice(index, index + 12).map(asset => new Request(asset, { cache: "reload" })));
    }
  })());
});
// The old version keeps its own files until the page is ready to switch.
self.addEventListener("message", event => {
  if (event.data === "activate") self.skipWaiting();
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(cachePrefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    return await cache.match(request.mode === "navigate" ? "./" : request) ?? fetch(request);
  }));
});
