import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DeviceNotebook } from '../src/client/notebook';
import { syncNotebook, SyncConflict, type Transport } from '../src/client/sync';
import { NotebookStore, DomainError } from '../src/server/store';
import type { Note, RemoteNote } from '../src/shared/types';
const devices: DeviceNotebook[] = [],
  stores: NotebookStore[] = [];
async function setup(name = randomUUID()) {
  const device = await DeviceNotebook.open(name);
  devices.push(device);
  return device;
}
function server() {
  const store = new NotebookStore();
  stores.push(store);
  const transport: Transport = {
    async push(command) {
      try {
        return store.apply('test', command);
      } catch (error) {
        if (error instanceof DomainError && error.current) throw new SyncConflict(error.current);
        throw error;
      }
    },
    async pull() {
      return store.snapshot('test');
    },
  };
  return { store, transport };
}
const newNote = (): Note => ({
  id: randomUUID(),
  title: 'Between stops',
  body: 'Still writing.',
  shelf: 'Ideas',
  deleted: false,
});
afterEach(() => {
  for (const d of devices.splice(0)) d.close();
  for (const s of stores.splice(0)) s.close();
});

describe('persistent on-device queue', () => {
  it('rejects an older tab’s save or deletion without replacing the newer device copy', async () => {
    const name = randomUUID(),
      a = await setup(name),
      b = await setup(name),
      note = newNote();
    const original = await a.save(note, 0);
    await b.save({ ...note, body: 'A newer tab edit' }, original.deviceVersion);
    await expect(a.save({ ...note, body: 'Stale draft' }, original.deviceVersion)).rejects.toThrow(
      'Another tab',
    );
    await expect(a.remove(note.id, original.deviceVersion)).rejects.toThrow('Another tab');
    expect((await a.all())[0].note.body).toBe('A newer tab edit');
  });
  it('persists the notebook key, pause setting, note and queue across reopen', async () => {
    const name = randomUUID(),
      device = await setup(name),
      key = await device.key(),
      note = newNote();
    await device.save(note);
    await device.pause(true);
    device.close();
    const reopened = await setup(name);
    expect(await reopened.key()).toBe(key);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(await reopened.paused()).toBe(true);
    expect((await reopened.all())[0].note).toEqual(note);
    expect((await reopened.all())[0].pendingId).toBeTruthy();
  });
  it('shares one key when two tabs initialize the database together', async () => {
    const name = randomUUID(),
      [a, b] = await Promise.all([setup(name), setup(name)]);
    expect(await a.key()).toBe(await b.key());
  });
  it('saves first while offline and drains after reconnect', async () => {
    const d = await setup(),
      { transport } = server(),
      note = newNote();
    await d.save(note);
    await expect(
      syncNotebook(d, {
        ...transport,
        async push() {
          throw new Error('offline');
        },
      }),
    ).rejects.toThrow('offline');
    expect((await d.all())[0].pendingId).toBeTruthy();
    await syncNotebook(d, transport);
    expect((await d.all()).find((row) => row.note.id === note.id)?.pendingId).toBeNull();
  });
  it('retries the exact in-flight command after a lost response and a later local edit', async () => {
    const d = await setup(),
      { store, transport } = server(),
      note = newNote();
    await d.save(note);
    await expect(
      syncNotebook(d, {
        ...transport,
        async push(command) {
          store.apply('test', command);
          throw new Error('response lost');
        },
      }),
    ).rejects.toThrow('response lost');
    const firstCommand = (await d.all())[0].inflight;
    await d.save({ ...note, body: 'A newer device edit' });
    expect((await d.all())[0].inflight).toEqual(firstCommand);
    await syncNotebook(d, transport);
    const queued = (await d.all()).find((row) => row.note.id === note.id)!;
    expect(queued.base?.version).toBe(1);
    expect(queued.pendingId).toBeTruthy();
    expect(queued.note.body).toBe('A newer device edit');
    expect(queued.conflict).toBeNull();
    await syncNotebook(d, transport);
    expect(store.snapshot('test').find((row) => row.note.id === note.id)?.version).toBe(2);
  });
  it('preserves edits made while a successful request is in flight', async () => {
    const d = await setup(),
      { transport } = server(),
      note = newNote();
    await d.save(note);
    await syncNotebook(d, {
      ...transport,
      async push(command) {
        await d.save({ ...note, body: 'Written during the request' });
        return transport.push(command);
      },
    });
    const row = (await d.all()).find((row) => row.note.id === note.id)!;
    expect(row.note.body).toBe('Written during the request');
    expect(row.base?.version).toBe(1);
    expect(row.pendingId).toBeTruthy();
    await syncNotebook(d, transport);
    expect((await d.all()).find((row) => row.note.id === note.id)?.pendingId).toBeNull();
  });
  it('gives competing workers the same durable in-flight command', async () => {
    const name = randomUUID(),
      a = await setup(name),
      b = await setup(name),
      note = newNote();
    await a.save(note);
    const [first, second] = await Promise.all([a.begin(note.id), b.begin(note.id)]);
    expect(first).toEqual(second);
    const { transport } = server();
    const receipt = await transport.push(first!);
    await Promise.all([a.acknowledge(receipt), b.acknowledge(receipt)]);
    expect((await a.all())[0].pendingId).toBeNull();
  });
  it('leaves the queue untouched when sync is paused', async () => {
    const d = await setup(),
      note = newNote();
    await d.save(note);
    await d.pause(true);
    const result = await syncNotebook(d, {
      async push() {
        throw new Error('must not send');
      },
      async pull() {
        throw new Error('must not fetch');
      },
    });
    expect(result.sent).toBe(0);
    expect((await d.all())[0].inflight).toBeNull();
  });
  it('allows deleting an unsynced note without sending a tombstone', async () => {
    const d = await setup(),
      note = newNote();
    await d.save(note);
    await d.remove(note.id);
    expect(await d.all()).toHaveLength(0);
  });
  it('queues a tombstone when deletion happens during first creation', async () => {
    const d = await setup(),
      { store, transport } = server(),
      note = newNote();
    await d.save(note);
    await syncNotebook(d, {
      ...transport,
      async push(command) {
        await d.remove(note.id);
        return transport.push(command);
      },
    });
    expect((await d.all()).find((row) => row.note.id === note.id)?.note.deleted).toBe(true);
    await syncNotebook(d, transport);
    expect(store.snapshot('test').find((row) => row.note.id === note.id)?.note.deleted).toBe(true);
  });
  it('rejects invalid local drafts before calling them saved', async () => {
    const d = await setup();
    await expect(d.save({ ...newNote(), title: ' ' })).rejects.toThrow();
    await expect(d.save({ ...newNote(), body: 'x'.repeat(10001) })).rejects.toThrow();
    expect(await d.all()).toHaveLength(0);
  });
});
describe('conflict review', () => {
  async function diverge() {
    const d = await setup(),
      { store, transport } = server();
    await syncNotebook(d, transport);
    const shared = (await d.all())[0].base!;
    await d.save({ ...shared.note, body: 'Device version' });
    const remote = store.apply('test', {
      note: { ...shared.note, body: 'Other version' },
      expectedVersion: shared.version,
      operationId: randomUUID(),
    }).record;
    await syncNotebook(d, transport);
    return { d, store, transport, shared, remote };
  }
  it('keeps the base, device and server versions without choosing a winner', async () => {
    const { d, shared, remote } = await diverge(),
      row = (await d.all()).find((row) => row.note.id === shared.note.id)!;
    expect(row.note.body).toBe('Device version');
    expect(row.base).toEqual(shared);
    expect(row.conflict).toEqual(remote);
  });
  it('accepts the other version without another mutation', async () => {
    const { d, shared, remote } = await diverge();
    await d.resolve(shared.note.id, 'server');
    const row = (await d.all()).find((row) => row.note.id === shared.note.id)!;
    expect(row.note).toEqual(remote.note);
    expect(row.pendingId).toBeNull();
    expect(row.conflict).toBeNull();
  });
  it('keeps this device through a new compare-and-swap mutation', async () => {
    const { d, store, transport, shared } = await diverge();
    await d.resolve(shared.note.id, 'device');
    await syncNotebook(d, transport);
    const row = store.snapshot('test').find((row) => row.note.id === shared.note.id)!;
    expect(row.note.body).toBe('Device version');
    expect(row.version).toBe(3);
  });
  it('combines both bodies and keeps this device title and shelf', async () => {
    const { d, shared } = await diverge();
    await d.resolve(shared.note.id, 'combine');
    const row = (await d.all()).find((row) => row.note.id === shared.note.id)!;
    expect(row.note.body).toContain('Device version');
    expect(row.note.body).toContain('Other version');
    expect(row.note.title).toBe(shared.note.title);
    expect(row.pendingId).toBeTruthy();
  });
  it('reconflicts instead of overwriting a server edit made during review', async () => {
    const { d, store, transport, shared, remote } = await diverge();
    await d.resolve(shared.note.id, 'device');
    store.apply('test', {
      note: { ...remote.note, body: 'A third version' },
      expectedVersion: remote.version,
      operationId: randomUUID(),
    });
    await syncNotebook(d, transport);
    expect((await d.all()).find((row) => row.note.id === shared.note.id)?.conflict?.note.body).toBe(
      'A third version',
    );
  });
  it('does not apply a stale pull to a clean note', async () => {
    const d = await setup(),
      note = newNote(),
      latest: RemoteNote = { note, version: 3, updatedAt: new Date().toISOString() };
    await d.pull([latest]);
    await d.pull([{ ...latest, note: { ...note, body: 'Old data' }, version: 2 }]);
    expect((await d.all())[0].note).toEqual(note);
  });
  it('turns a remote delete into a review instead of erasing local edits', async () => {
    const d = await setup(),
      { store, transport } = server();
    await syncNotebook(d, transport);
    const shared = (await d.all())[0].base!;
    await d.save({ ...shared.note, body: 'Still important' });
    store.apply('test', {
      note: { ...shared.note, deleted: true },
      expectedVersion: 1,
      operationId: randomUUID(),
    });
    await syncNotebook(d, transport);
    const row = (await d.all()).find((row) => row.note.id === shared.note.id)!;
    expect(row.note.deleted).toBe(false);
    expect(row.conflict?.note.deleted).toBe(true);
    await expect(d.resolve(shared.note.id, 'combine')).rejects.toThrow('deleted note');
  });
});
