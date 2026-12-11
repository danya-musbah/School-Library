const CACHE = "libyan-school-library-shell-v7";
const SHELL = ["./", "./index.html", "./offline.html", "./manifest.webmanifest", "./assets/css/main.css", "./assets/js/app.js", "./assets/js/reader.js", "./assets/vendor/pdfjs/pdf.min.mjs", "./assets/vendor/pdfjs/pdf.worker.min.mjs", "./assets/logo.png", "./assets/fonts/Amiri-Regular.ttf", "./assets/favicon_io/favicon-32x32.png", "./data/library.json"];
self.addEventListener("install", (event) => event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== "school-library-books-v1").map((key) => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  const url = new URL(request.url);
  if (/\.pdf$/i.test(url.pathname)) {
    event.respondWith(caches.open("school-library-books-v1").then((cache) => cache.match(request).then((cached) => cached || fetch(request))));
    return;
  }
  if (url.pathname.endsWith("/data/library.json")) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) await (await caches.open(CACHE)).put(request, response.clone());
        return response;
      } catch (error) {
        const cached = await caches.match(request);
        if (cached) return cached;
        throw error;
      }
    })());
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(request).then((cached) => cached || caches.match("./offline.html"))));
    return;
  }
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request).then((response) => {
    if (response.ok && url.pathname.includes("/covers/")) caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
    return response;
  })));
});
