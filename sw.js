const CACHE_PREFIX = "pioneers-library-";
const CACHE_NAME = `${CACHE_PREFIX}v29`;
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./books.json",
  "./drive-files.json",
  "./css/style.css?v=13",
  "./js/app.js",
  "./js/library.js",
  "./js/offline-books.js",
  "./js/pdf-validation.js",
  "./js/pwa-state.js",
  "./assets/vendor/pdfjs/pdf.min.mjs",
  "./assets/vendor/pdfjs/pdf.worker.min.mjs",
  "./assets/logo.png",
  "./assets/wood-floor.webp",
  "./assets/covers/quran-grade-1-page-2.webp",
  "./assets/covers/quran-grade-2-page-2.webp",
  "./assets/covers/quran-grade-3-page-2.webp",
  "./assets/covers/quran-grade-4-page-2.webp",
  "./assets/covers/quran-grade-5-page-2.webp",
  "./assets/covers/quran-grade-6-page-2.webp",
  "./assets/covers/quran-grade-7-page-2.webp",
  "./assets/covers/quran-grade-8-page-2.webp",
  "./assets/covers/quran-grade-9-page-2.webp",
  "./assets/icons/favicon.svg?v=3",
  "./assets/icons/favicon.ico?v=3",
  "./assets/icons/icon-16.png?v=3",
  "./assets/icons/icon-32.png?v=3",
  "./assets/icons/icon-48.png?v=3",
  "./assets/icons/icon-180.png?v=3",
  "./assets/icons/icon-192.png?v=3",
  "./assets/icons/icon-512.png?v=3",
  "./assets/vendor/lucide/lucide.min.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

async function cacheResponse(request, response) {
  if (!response.ok || response.status !== 200 || response.type === "opaque") return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch (error) {
    console.warn("Could not update the application cache.", error);
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin
    || url.pathname.includes("/api/pdf/")
    || url.pathname.toLowerCase().endsWith(".pdf")) return;

  const networkFirst = request.mode === "navigate"
    || url.pathname.endsWith("/books.json")
    || url.pathname.endsWith("/drive-files.json");

  if (networkFirst) {
    event.respondWith(
      fetch(request).then(async (response) => {
        await cacheResponse(request, response);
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
        await cacheResponse(request, response);
        return response;
      }).catch(async () => {
        const cached = await caches.match(request);
        return cached || (request.mode === "navigate" ? caches.match("./index.html") : Response.error());
      });
    })
  );
});
