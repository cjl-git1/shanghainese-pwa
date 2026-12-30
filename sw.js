/* 阿宝讲上海话 Service Worker —— 外壳（3 个文件）+ 台词清单 + 音频全部离线可用 */
const VERSION = "shx-v4";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.bundle.js",
  "./audio/manifest.json",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) =>
        // 逐个装：个别文件（比如某个图标）失败也不至于整个离线外壳装不上
        Promise.all(SHELL.map((u) => cache.add(u).catch(() => {})))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 音频（台词 mp3）：缓存优先，听过一次就离线可用
  if (url.pathname.includes("/audio/") && !url.pathname.endsWith("manifest.json")) {
    event.respondWith(
      caches.match(req).then((hit) => {
        if (hit) return hit;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // 外壳（页面/样式/脚本/清单）：先给缓存（秒开、离线可用），后台再更新
  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => hit || (req.mode === "navigate" ? caches.match("./index.html") : Response.error()));
      return hit || network;
    })
  );
});
