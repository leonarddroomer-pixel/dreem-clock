// Service worker: keeps the app and the Firebase SDK on the phone, so dreem Clock opens in the orchard with no signal.
const CACHE = "dreem-clock-v7";
const SDK = "https://www.gstatic.com/firebasejs/11.0.2/";
const SHELL = ["./", "index.html", "app.css", "js/ui.js", "js/store.js", "js/day.js", "js/nfc.js", "js/geo.js", "js/idscan.js", "js/vendor/zxing.min.js", "js/config.js", "manifest.json", "icon.svg", "icon-192.png", "icon-512.png",
  SDK + "firebase-app.js", SDK + "firebase-auth.js", SDK + "firebase-firestore.js"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url), mine = u.origin === location.origin, sdk = u.href.startsWith(SDK);
  if (!mine && !sdk) return; // Firestore and sign-in traffic go straight to the network
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request, { cache: "no-cache" }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
