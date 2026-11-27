const CACHE = "pollution-v1";
const FILES = ["./", "./index.html", "./app.js", "./store.js", "./manifest.json", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png",
  "./vendor/leaflet/leaflet.js", "./vendor/leaflet/leaflet.css"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 網路優先（有更新就拿新的），沒網路用快取，讓 App 在戶外沒訊號也打得開
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return; // 地圖圖磚等外部資源不快取
  e.respondWith(
    fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("./")))
  );
});
