import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotebookStore, DomainError } from '../src/server/store';
import { createApp } from '../src/server/app';
import type { Note } from '../src/shared/types';
const stores: NotebookStore[] = [];
const open = (path?: string) => {
  const store = new NotebookStore(path);
  stores.push(store);
  return store;
};
const note = (): Note => ({
  id: randomUUID(),
  title: 'Platform thoughts',
  body: 'A little margin.',
  shelf: 'Everyday',
  deleted: false,
});
afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      /* already closed by restart test */
    }
  }
});

describe('server version contract', () => {
  it('seeds one independent notebook per owner', () => {
    const store = open();
    expect(store.snapshot('a')).toHaveLength(3);
    expect(store.snapshot('b')).toHaveLength(3);
    store.apply('a', { note: note(), operationId: randomUUID(), expectedVersion: 0 });
    expect(store.snapshot('a')).toHaveLength(4);
    expect(store.snapshot('b')).toHaveLength(3);
  });
  it('stores exact retry receipts across a real database restart', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'daymark-receipt-')), 'notes.db');
    const store = open(path),
      command = { note: note(), operationId: randomUUID(), expectedVersion: 0 };
    const first = store.apply('a', command);
    store.close();
    const next = open(path),
      replay = next.apply('a', command);
    expect(replay).toEqual({ ...first, replayed: true });
    expect(next.snapshot('a')).toHaveLength(4);
  });
  it('rejects retry keys reused for changed content', () => {
    const store = open(),
      command = { note: note(), operationId: randomUUID(), expectedVersion: 0 };
    store.apply('a', command);
    expect(() =>
      store.apply('a', { ...command, note: { ...command.note, body: 'Different' } }),
    ).toThrow('different edit');
  });
  it('serializes writers using two actual SQLite connections', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'daymark-race-')), 'notes.db');
    const first = open(path),
      second = open(path),
      record = first.snapshot('a')[0];
    first.apply('a', {
      note: { ...record.note, body: 'First writer' },
      operationId: randomUUID(),
      expectedVersion: 1,
    });
    try {
      second.apply('a', {
        note: { ...record.note, body: 'Second writer' },
        operationId: randomUUID(),
        expectedVersion: 1,
      });
      throw new Error('Expected conflict');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).current?.note.body).toBe('First writer');
    }
    expect(second.snapshot('a')[0].version).toBe(2);
  });
  it('persists deletion tombstones and rejects stale resurrection', () => {
    const store = open(),
      first = store.snapshot('a')[0];
    store.apply('a', {
      note: { ...first.note, deleted: true },
      operationId: randomUUID(),
      expectedVersion: 1,
    });
    expect(() =>
      store.apply('a', { note: first.note, operationId: randomUUID(), expectedVersion: 1 }),
    ).toThrow('Two versions');
    const restored = store.apply('a', {
      note: first.note,
      operationId: randomUUID(),
      expectedVersion: 2,
    });
    expect(restored.record.version).toBe(3);
    expect(restored.record.note.deleted).toBe(false);
  });
  it('rolls note and receipt back together on a receipt write failure', () => {
    const store = open();
    store.snapshot('a');
    store.db.exec(
      "CREATE TRIGGER fail_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'injected failure'); END",
    );
    expect(() =>
      store.apply('a', { note: note(), operationId: randomUUID(), expectedVersion: 0 }),
    ).toThrow('injected failure');
    expect(store.snapshot('a')).toHaveLength(3);
  });
  it('rejects absent tombstones, malformed fields, oversized notes and extra fields', () => {
    const store = open();
    expect(() =>
      store.apply('a', {
        note: { ...note(), deleted: true },
        operationId: randomUUID(),
        expectedVersion: 0,
      }),
    ).toThrow('no synced note');
    for (const change of [
      { title: ' ' },
      { body: 'x'.repeat(10001) },
      { shelf: 'Secret' },
      { admin: true },
    ]) {
      expect(() =>
        store.apply('a', {
          note: { ...note(), ...change } as Note,
          operationId: randomUUID(),
          expectedVersion: 0,
        }),
      ).toThrow();
    }
  });
  it('enforces the bounded demo notebook including tombstones', () => {
    const store = open();
    store.snapshot('a');
    for (let i = 3; i < 200; i++)
      store.apply('a', { note: note(), operationId: randomUUID(), expectedVersion: 0 });
    expect(() =>
      store.apply('a', { note: note(), operationId: randomUUID(), expectedVersion: 0 }),
    ).toThrow('200 notes');
    const current = store.snapshot('a')[0];
    expect(
      store.apply('a', {
        note: { ...current.note, body: 'Existing note still editable' },
        operationId: randomUUID(),
        expectedVersion: current.version,
      }).record.note.body,
    ).toBe('Existing note still editable');
  });
  it('isolates receipts and records across notebook keys', () => {
    const store = open(),
      command = { note: note(), operationId: randomUUID(), expectedVersion: 0 };
    store.apply('a', command);
    expect(store.apply('b', command).replayed).toBe(false);
    expect(store.snapshot('c').some((row) => row.note.id === command.note.id)).toBe(false);
  });
});
describe('HTTP boundary', () => {
  it('requires a notebook key and serves uncached API data', async () => {
    const app = await createApp(open());
    expect((await app.inject('/api/notes')).statusCode).toBe(401);
    const response = await app.inject({
      url: '/api/notes',
      headers: { 'x-notebook-key': 'a'.repeat(64) },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.json().records).toHaveLength(3);
    await app.close();
  });
  it('rejects cross-site changes, invalid JSON contracts and oversized bodies', async () => {
    const app = await createApp(open()),
      headers = { 'x-notebook-key': 'a'.repeat(64) },
      command = { note: note(), operationId: randomUUID(), expectedVersion: 0 };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/edits',
          headers: { ...headers, origin: 'https://unrelated.example' },
          payload: command,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/edits',
          headers,
          payload: { ...command, admin: true },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/edits',
          headers,
          payload: { text: 'x'.repeat(50000) },
        })
      ).statusCode,
    ).toBe(413);
    expect(
      (await app.inject({ method: 'POST', url: '/api/edits', headers, payload: 'hello' }))
        .statusCode,
    ).toBe(415);
    await app.close();
  });
  it('replays duplicate HTTP commands without adding another version', async () => {
    const app = await createApp(open()),
      headers = { 'x-notebook-key': 'a'.repeat(64) },
      payload = { note: note(), operationId: randomUUID(), expectedVersion: 0 };
    const first = await app.inject({ method: 'POST', url: '/api/edits', headers, payload });
    const second = await app.inject({ method: 'POST', url: '/api/edits', headers, payload });
    expect(first.statusCode).toBe(200);
    expect(second.json()).toEqual({ ...first.json(), replayed: true });
    await app.close();
  });
  it('returns the current version with conflicts and keeps notebook boundaries', async () => {
    const app = await createApp(open()),
      headers = { 'x-notebook-key': 'a'.repeat(64) },
      payload = { note: note(), operationId: randomUUID(), expectedVersion: 0 };
    await app.inject({ method: 'POST', url: '/api/edits', headers, payload });
    const response = await app.inject({
      method: 'POST',
      url: '/api/edits',
      headers,
      payload: { ...payload, operationId: randomUUID() },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().current.version).toBe(1);
    const other = await app.inject({
      url: '/api/notes',
      headers: { 'x-notebook-key': 'b'.repeat(64) },
    });
    expect(other.json().records).toHaveLength(3);
    await app.close();
  });
  it('does not accept the local dev origin on a hosted notebook', async () => {
    const app = await createApp(open(), 'https://notes.example');
    try {
      const result = await app.inject({
        url: '/api/notes',
        headers: { origin: 'http://127.0.0.1:5182', 'x-notebook-key': 'a'.repeat(64) },
      });
      expect(result.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
  it('replays an other-device edit even after a later change', () => {
    const store = open();
    const { note, version } = store.snapshot('alpha')[0];
    const key = randomUUID();
    const first = store.demoEdit('alpha', note.id, version, key);
    store.apply('alpha', {
      operationId: randomUUID(),
      note,
      expectedVersion: first.record.version,
    });
    expect(store.demoEdit('alpha', note.id, version, key)).toEqual({ ...first, replayed: true });
    expect(() => store.demoEdit('alpha', note.id, version + 1, key)).toThrow('different edit');
    expect(store.snapshot('alpha')[0].version).toBe(version + 2);
  });
});
