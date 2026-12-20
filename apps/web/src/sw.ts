/// <reference lib="webworker" />
import { precacheAndRoute } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope;

precacheAndRoute(self.__WB_MANIFEST);

self.addEventListener('push', (event) => {
  let data: { title?: string; body?: string; url?: string } | undefined;
  if (event.data) {
    try {
      data = event.data.json() as { title?: string; body?: string; url?: string };
    } catch {
      data = { body: event.data.text() };
    }
  }
  event.waitUntil(
    self.registration.showNotification(data?.title ?? 'Krikbuzz Live Wicket!', {
      body: data?.body ?? 'A wicket just fell in the live match.',
      data: { url: data?.url ?? '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data?.url ?? '/'));
});
