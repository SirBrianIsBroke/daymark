import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const assets = (await readdir('dist/client/assets')).map((file) => `/assets/${file}`);
const shell = ['/', '/index.html', '/icon.svg', '/manifest.webmanifest', ...assets];
const hash = createHash('sha256')
  .update(await readFile('dist/client/index.html'))
  .digest('hex')
  .slice(0, 12);
const source = `const CACHE = 'daymark-${hash}';
const SHELL = ${JSON.stringify(shell)};
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL))); });
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('daymark-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (event.request.mode === 'navigate') { event.respondWith(caches.open(CACHE).then(async cache => (await cache.match('/index.html')) || fetch(event.request))); return; }
  if (SHELL.includes(url.pathname)) event.respondWith(caches.open(CACHE).then(async cache => (await cache.match(url.pathname)) || fetch(event.request)));
});\n`;
await writeFile('dist/client/sw.js', source);
process.stdout.write(`Prepared offline shell: ${shell.length} files, ${hash}\n`);
