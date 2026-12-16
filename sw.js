/* أذكار service worker: offline shell + notification display + best-effort background reminder check */
const CACHE = 'adhkar-v10';
const SHELL = [
  './', 'index.html', 'app.css', 'app.js', 'adhkar.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (req.mode === 'navigate') {
    // network-first: a fresh deploy lands immediately; offline falls back to the shell
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('index.html', copy)).catch(() => {});
        return res;
      }).catch(() => caches.match('index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  const sameOrigin = url.origin === location.origin;
  if (!sameOrigin && !/fonts\.(googleapis|gstatic)\.com/.test(url.host)) return;

  // stale-while-revalidate: fast from cache, refreshed in the background for the next open
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res && (res.ok || res.type === 'opaque')) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => hit || Response.error());
      return hit || net;
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) { if ('focus' in c) return c.focus(); }
      if (self.clients.openWindow) return self.clients.openWindow('./');
    })
  );
});

/* ---- IndexedDB helpers (localStorage is not visible to the SW) ---- */
function idbGet(key) {
  return new Promise((resolve) => {
    const req = indexedDB.open('adhkar', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction('kv', 'readonly');
        const g = tx.objectStore('kv').get(key);
        g.onsuccess = () => resolve(g.result);
        g.onerror = () => resolve(null);
      } catch (err) { resolve(null); }
    };
    req.onerror = () => resolve(null);
  });
}

function idbSet(key, val) {
  return new Promise((resolve) => {
    const req = indexedDB.open('adhkar', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (err) { resolve(false); }
    };
    req.onerror = () => resolve(false);
  });
}

const pad2 = (n) => (n < 10 ? '0' : '') + n;
const dayKey = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());

async function checkReminders(windowMinutes) {
  const reminders = (await idbGet('reminders')) || [];
  let fired = (await idbGet('fired')) || { date: dayKey(new Date()), ids: [] };
  if (fired.date !== dayKey(new Date())) fired = { date: dayKey(new Date()), ids: [] };
  const now = new Date();
  let changed = false;

  for (const r of reminders) {
    if (!r.on) continue;
    if (fired.ids.indexOf(r.id) !== -1) continue;
    const p = String(r.time || '00:00').split(':');
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), +p[0], +p[1], 0);
    const diff = (now - t) / 60000;
    if (diff >= 0 && diff <= windowMinutes) {
      fired.ids.push(r.id);
      changed = true;
      await self.registration.showNotification('أذكار', {
        body: r.text, icon: 'icon-192.png', badge: 'icon-192.png',
        dir: 'rtl', lang: 'ar', vibrate: [90, 60, 90], tag: 'adhkar-' + r.id, renotify: true
      });
    }
  }
  if (changed) await idbSet('fired', fired);
}

self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'adhkar-reminders') e.waitUntil(checkReminders(45));
});

self.addEventListener('sync', (e) => {
  if (e.tag === 'adhkar-reminders') e.waitUntil(checkReminders(10));
});
