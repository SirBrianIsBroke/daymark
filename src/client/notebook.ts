import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { LocalNote, Mutation, Note, Receipt, RemoteNote } from '../shared/types';

interface NotebookDB extends DBSchema {
  notes: { key: string; value: LocalNote };
  meta: { key: string; value: string };
}
export class DeviceNotebook {
  private constructor(public db: IDBPDatabase<NotebookDB>) {}
  static async open(name = 'daymark-v1') {
    const db = await openDB<NotebookDB>(name, 1, {
      upgrade(db) {
        db.createObjectStore('notes', { keyPath: 'note.id' });
        db.createObjectStore('meta');
      },
    });
    const tx = db.transaction('meta', 'readwrite');
    if (!(await tx.store.get('key')))
      await tx.store.put(
        Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
          byte.toString(16).padStart(2, '0'),
        ).join(''),
        'key',
      );
    await tx.done;
    return new DeviceNotebook(db);
  }
  close() {
    this.db.close();
  }
  async key() {
    return (await this.db.get('meta', 'key'))!;
  }
  async paused() {
    return (await this.db.get('meta', 'paused')) === 'yes';
  }
  async pause(value: boolean) {
    await this.db.put('meta', value ? 'yes' : 'no', 'paused');
  }
  async lastSync() {
    return (await this.db.get('meta', 'lastSync')) ?? '';
  }
  async markSynced() {
    await this.db.put('meta', new Date().toISOString(), 'lastSync');
  }
  async all() {
    return (await this.db.getAll('notes')).sort(
      (a, b) => b.savedAt.localeCompare(a.savedAt) || a.note.id.localeCompare(b.note.id),
    );
  }
  async save(note: Note, expectedDeviceVersion?: number) {
    if (!note.title.trim() || note.title.trim().length > 100 || note.body.length > 10000)
      throw new Error('Give this note a title, up to 100 characters. Body limit: 10,000.');
    const tx = this.db.transaction('notes', 'readwrite');
    const prior = await tx.store.get(note.id);
    if (
      expectedDeviceVersion !== undefined &&
      (prior?.deviceVersion ?? 0) !== expectedDeviceVersion
    ) {
      await tx.done;
      throw new Error(
        'Another tab updated this note while your draft was open. Keep your draft as a separate note, or discard it to see the latest saved version.',
      );
    }
    if (!prior && (await tx.store.count()) >= 200) {
      await tx.done;
      throw new Error(
        'This notebook holds 200 notes, including deleted notes. Export a copy to keep your work.',
      );
    }
    const next: LocalNote = {
      note: { ...note, title: note.title.trim() },
      base: prior?.base ?? null,
      pendingId: crypto.randomUUID(),
      conflict: prior?.conflict ?? null,
      inflight: prior?.inflight ?? null,
      savedAt: new Date().toISOString(),
      deviceVersion: (prior?.deviceVersion ?? 0) + 1,
    };
    await tx.store.put(next);
    await tx.done;
    return next;
  }
  async remove(id: string, expectedDeviceVersion?: number) {
    const tx = this.db.transaction('notes', 'readwrite');
    const row = await tx.store.get(id);
    if (
      expectedDeviceVersion !== undefined &&
      (row?.deviceVersion ?? 0) !== expectedDeviceVersion
    ) {
      await tx.done;
      throw new Error('Another tab updated this note. Review the latest copy before deleting it.');
    }
    if (row) {
      if (!row.base && !row.inflight) await tx.store.delete(id);
      else
        await tx.store.put({
          ...row,
          note: { ...row.note, deleted: true },
          pendingId: crypto.randomUUID(),
          savedAt: new Date().toISOString(),
          deviceVersion: (row.deviceVersion ?? 0) + 1,
        });
    }
    await tx.done;
  }
  async begin(id: string): Promise<Mutation | null> {
    const tx = this.db.transaction('notes', 'readwrite');
    const row = await tx.store.get(id);
    if (!row || row.conflict || !row.pendingId) {
      await tx.done;
      return null;
    }
    const command = row.inflight ?? {
      operationId: row.pendingId,
      expectedVersion: row.base?.version ?? 0,
      note: row.note,
    };
    await tx.store.put({ ...row, inflight: command });
    await tx.done;
    return command;
  }
  async acknowledge(receipt: Receipt) {
    const tx = this.db.transaction('notes', 'readwrite');
    const row = await tx.store.get(receipt.record.note.id);
    if (row?.inflight?.operationId === receipt.operationId) {
      const unchanged = row.pendingId === receipt.operationId;
      await tx.store.put({
        ...row,
        note: unchanged ? receipt.record.note : row.note,
        base: receipt.record,
        pendingId: unchanged ? null : row.pendingId,
        inflight: null,
        conflict: null,
      });
    }
    await tx.done;
  }
  async conflict(id: string, operationId: string, remote: RemoteNote) {
    const tx = this.db.transaction('notes', 'readwrite');
    const row = await tx.store.get(id);
    if (row?.inflight?.operationId === operationId)
      await tx.store.put({ ...row, conflict: remote, inflight: null });
    await tx.done;
  }
  async resolve(
    id: string,
    choice: 'device' | 'server' | 'combine',
    expectedDeviceVersion?: number,
    expectedRemoteVersion?: number,
  ) {
    const tx = this.db.transaction('notes', 'readwrite');
    const row = await tx.store.get(id);
    if (
      (expectedDeviceVersion !== undefined &&
        (row?.deviceVersion ?? 0) !== expectedDeviceVersion) ||
      (expectedRemoteVersion !== undefined && row?.conflict?.version !== expectedRemoteVersion)
    ) {
      await tx.done;
      throw new Error(
        'These versions changed in another tab. Review the latest copies before choosing.',
      );
    }
    if (!row?.conflict) {
      await tx.done;
      return;
    }
    const other = row.conflict;
    let note = choice === 'server' ? other.note : row.note;
    if (choice === 'combine') {
      if (note.deleted || other.note.deleted) {
        await tx.done;
        throw new Error('A deleted note cannot be combined. Choose which version to keep.');
      }
      note = { ...note, body: `${note.body}\n\n── From the other device ──\n\n${other.note.body}` };
      if (note.body.length > 10000) {
        await tx.done;
        throw new Error('Those versions are too long to combine. Shorten your device copy first.');
      }
    }
    await tx.store.put({
      ...row,
      note,
      base: other,
      pendingId: choice === 'server' ? null : crypto.randomUUID(),
      conflict: null,
      inflight: null,
      savedAt: new Date().toISOString(),
      deviceVersion: (row.deviceVersion ?? 0) + 1,
    });
    await tx.done;
  }
  async pull(records: RemoteNote[]) {
    const tx = this.db.transaction('notes', 'readwrite');
    for (const remote of records) {
      const row = await tx.store.get(remote.note.id);
      if (row?.inflight) continue;
      if (row?.pendingId) {
        if (remote.version > (row.base?.version ?? 0))
          await tx.store.put({ ...row, conflict: remote });
      } else if (!row || remote.version > (row.base?.version ?? 0)) {
        await tx.store.put({
          note: remote.note,
          base: remote,
          pendingId: null,
          conflict: null,
          inflight: null,
          savedAt: remote.updatedAt,
          deviceVersion: (row?.deviceVersion ?? 0) + 1,
        });
      }
    }
    await tx.done;
  }
}
