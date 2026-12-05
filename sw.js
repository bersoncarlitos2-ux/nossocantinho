// Service worker: guarda o app para abrir mesmo sem internet (tenta sempre a rede primeiro)
// e mostra as notificações fofas do cantinho quando chegam do servidor.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then(function (res) {
      var copy = res.clone();
      caches.open('cantinho-v3').then(function (c) { c.put(req, copy); }).catch(function () {});
      return res;
    }).catch(function () { return caches.match(req); })
  );
});

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Nosso Cantinho 💕', body: e.data ? e.data.text() : 'Tens um carinho novo, mor' }; }
  var title = d.title || 'Nosso Cantinho 💕';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    list.forEach(function (c) { c.postMessage({ type: 'push', data: d }); });
    var aberto = list.some(function (c) { return c.visibilityState === 'visible'; });
    if (aberto) return; // com o app aberto o próprio app avisa (com som)
    return self.registration.showNotification(title, {
      body: d.body || 'Abre o cantinho pra ver 💕',
      icon: 'icon-192.png',
      badge: 'badge-96.png',
      tag: d.tag || 'cantinho',
      renotify: true,
      vibrate: [120, 60, 120, 60, 260],
      timestamp: d.ts || Date.now(),
      data: { tab: d.tab || 'home' }
    });
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var tab = (e.notification.data && e.notification.data.tab) || 'home';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      if ('focus' in list[i]) { list[i].postMessage({ type: 'open', tab: tab }); return list[i].focus(); }
    }
    return self.clients.openWindow('./?tab=' + encodeURIComponent(tab));
  }));
});
