import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createApp } from './server/app.js';
import { NotebookStore } from './server/store.js';
const store = new NotebookStore(),
  app = await createApp(store),
  headers = { 'x-notebook-key': 'a'.repeat(64) };
const page = await app.inject('/');
assert.equal(page.statusCode, 200);
assert.match(page.body, /Daymark/);
assert.ok(page.headers['content-security-policy']);
const worker = await app.inject('/sw.js');
assert.equal(worker.statusCode, 200);
assert.match(worker.body, /daymark-/);
assert.match(worker.body, /\/api\//);
assert.equal(worker.headers['cache-control'], 'no-cache');
const shell = JSON.parse(worker.body.match(/const SHELL = (\[[^;]+\]);/)![1]) as string[];
for (const asset of shell) assert.equal((await app.inject(asset)).statusCode, 200, asset);
assert.equal(
  JSON.parse(readFileSync('dist/client/manifest.webmanifest', 'utf8')).display,
  'standalone',
);
const snapshot = (await app.inject({ url: '/api/notes', headers })).json();
const original = snapshot.records[0];
const payload = {
  note: { ...original.note, body: 'Compiled smoke check.' },
  operationId: randomUUID(),
  expectedVersion: original.version,
};
assert.equal(
  (await app.inject({ method: 'POST', url: '/api/edits', headers, payload })).json().record.version,
  2,
);
assert.equal(
  (await app.inject({ method: 'POST', url: '/api/edits', headers, payload })).json().replayed,
  true,
);
await app.close();
store.close();
process.stdout.write(
  `Compiled app smoke passed; all ${shell.length} offline shell assets are available.\n`,
);
