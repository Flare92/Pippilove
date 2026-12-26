// Service worker: l'app parte subito dalla copia sul telefono, anche offline.
// La versione viene scritta dalla pubblicazione su GitHub: a ogni modifica il telefono scarica la nuova.
// I dati (Supabase, Selene) passano sempre dalla rete e non vengono mai salvati qui.
const VERSION = 'pippilove-dev';
const SHELL = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/config.js', 'js/motion.js', 'js/vendor/supabase.js',
  'fonts/fraunces-latin-wght-normal.woff2', 'fonts/fraunces-latin-wght-italic.woff2', 'fonts/inter-latin-wght-normal.woff2',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  // cache: 'reload' = file freschi dal sito, non le copie che il browser tiene per 10 minuti
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('pippilove') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req.mode === 'navigate' ? 'index.html' : req, { ignoreSearch: true });
    return hit || fetch(req);
  })());
});
