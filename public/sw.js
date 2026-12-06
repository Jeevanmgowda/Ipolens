/* IPOLENS service worker: shows allotment push notifications. No caching, no fetch interception. */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'IPOLENS', body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' ? data.title.slice(0, 120) : 'IPOLENS';
  const options = {
    body: typeof data.body === 'string' ? data.body.slice(0, 400) : '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    vibrate: [100, 50, 100],
    tag: typeof data.tag === 'string' ? data.tag : undefined,
    renotify: Boolean(typeof data.tag === 'string' && data.tag),
    data: { url: typeof data.url === 'string' ? data.url : '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever open pages on this site.
  let target = '/';
  try {
    const url = new URL(event.notification.data && event.notification.data.url ? event.notification.data.url : '/', self.location.origin);
    if (url.origin === self.location.origin) target = url.pathname + url.search;
  } catch {
    target = '/';
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ('focus' in w && new URL(w.url).origin === self.location.origin) {
          w.navigate(target);
          return w.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
