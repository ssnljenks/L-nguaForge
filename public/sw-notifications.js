/* Imported by the generated service worker (vite.config.ts workbox.importScripts).
 * A tap on a review reminder focuses an open LinguaForge window and asks it to open Vocab › Recall,
 * or opens the app there if no window is open. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const open = (event.notification.data && event.notification.data.open) || 'vocab-recall';
  event.waitUntil(
    self.clients.matchAll({type: 'window', includeUncontrolled: true}).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.postMessage({type: 'linguaforge:notification-click', open});
          return client.focus();
        }
      }
      return self.clients.openWindow('/?open=' + encodeURIComponent(open));
    })
  );
});
