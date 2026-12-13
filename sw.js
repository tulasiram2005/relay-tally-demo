const name = "relay-v9",
  files = [
    "index.html",
    "app.js",
    "team.html",
    "team.js",
    "identity.js",
    "protocol.js",
    "core.js",
    "blind.js",
    "seal.js",
    "qr.js",
    "style.css",
    "app.webmanifest",
    "192.png",
    "512.png",
  ];
const urls = files.map((x) => new URL(x, self.registration.scope).href);
self.addEventListener("install", (e) =>
  e.waitUntil(caches.open(name).then((c) => c.addAll(urls))),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => /^relay-v\d+$/.test(k) && k !== name)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  u.search = "";
  if (u.href === self.registration.scope) u.pathname += "index.html";
  if (e.request.method === "GET" && urls.includes(u.href))
    e.respondWith(
      caches
        .open(name)
        .then((c) => c.match(u.href))
        .then((r) => r || fetch(e.request)),
    );
});
