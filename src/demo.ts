import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DeviceNotebook } from './client/notebook';
import { syncNotebook, SyncConflict, type Transport } from './client/sync';
import { NotebookStore, DomainError } from './server/store';
const device = await DeviceNotebook.open(`proof-${randomUUID()}`),
  store = new NotebookStore();
const transport: Transport = {
  async pull() {
    return store.snapshot('proof');
  },
  async push(command) {
    try {
      return store.apply('proof', command);
    } catch (error) {
      if (error instanceof DomainError && error.current) throw new SyncConflict(error.current);
      throw error;
    }
  },
};
await syncNotebook(device, transport);
const original = (await device.all())[0].base!;
await device.pause(true);
await device.save({ ...original.note, body: 'A thought saved without the server.' });
const paused = await syncNotebook(device, transport);
assert.equal(paused.sent, 0);
store.apply('proof', {
  note: { ...original.note, body: 'A different thought from another device.' },
  operationId: randomUUID(),
  expectedVersion: original.version,
});
await device.pause(false);
const result = await syncNotebook(device, transport);
assert.equal(result.conflicts, 1);
await device.resolve(original.note.id, 'combine');
await syncNotebook(device, transport);
const final = store.snapshot('proof').find((row) => row.note.id === original.note.id)!;
assert.match(final.note.body, /saved without the server/);
assert.match(final.note.body, /another device/);
assert.equal(final.version, 3);
mkdirSync('artifacts', { recursive: true });
writeFileSync(
  'artifacts/sync-proof.json',
  JSON.stringify(
    {
      recordedAt: new Date().toISOString(),
      pausedSends: paused.sent,
      conflictsDetected: result.conflicts,
      resolvedVersion: final.version,
      bothBodiesPreserved: true,
    },
    null,
    2,
  ),
);
process.stdout.write(
  'Proof passed: offline queue → divergent edit → explicit resolution → synced v3.\n',
);
device.close();
store.close();
