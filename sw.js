const CACHE_NAME = "pioneers-library-v19";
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
  "./assets/wood-floor.webp",
  "./assets/icons/favicon.svg",
  "./assets/icons/favicon.ico",
  "./assets/icons/icon-16.png",
  "./assets/icons/icon-32.png",
  "./assets/icons/icon-48.png",
  "./assets/icons/icon-180.png",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/vendor/lucide/lucide.min.js",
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
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/api/pdf/")) return;
  const networkFirst = request.mode === "navigate"
    || url.pathname.endsWith("/books.json")
    || url.pathname.endsWith("/drive-files.json");
  if (networkFirst) {
    event.respondWith(
      fetch(request).then(async (response) => {
        if (response.ok && url.origin === self.location.origin) {
          await caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
        }
        return response;
      }).catch(async () => {
        const cached = await caches.match(request);
        return cached || (request.mode === "navigate" ? caches.match("./index.html") : Response.error());
      })
    );
    return;
  }
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then(async (response) => {
        if (response.ok && url.origin === self.location.origin) {
          await caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
        }
        return response;
      }).catch(async () => {
        const cached = await caches.match(request);
        return cached || (request.mode === "navigate" ? caches.match("./index.html") : Response.error());
      });
    })
  );
});
