const CACHE_NAME = "pioneers-library-v11";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./books.json",
  "./drive-files.json",
  "./css/style.css",
  "./js/app.js",
  "./js/library.js",
  "./js/offline-books.js",
  "./assets/vendor/pdfjs/pdf.min.mjs",
  "./assets/vendor/pdfjs/pdf.worker.min.mjs",
  "./assets/logo.png",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.pathname.includes("/api/pdf/")) return;
  if (url.hostname === "drive.google.com" || url.hostname === "lh3.googleusercontent.com") return;
  const networkFirst = request.mode === "navigate"
    || url.pathname.endsWith("/books.json")
    || url.pathname.endsWith("/drive-files.json");
  if (networkFirst) {
    event.respondWith(
      fetch(request).then((response) => {
        if (response.ok && url.origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(async () => {
        const cached = await caches.match(request);
        return cached || caches.match("./index.html");
      })
    );
    return;
  }
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok && url.origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => caches.match("./index.html"));
    })
  );
});
