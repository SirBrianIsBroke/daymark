import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { shelves, type Mutation, type Receipt, type RemoteNote } from '../shared/types.js';
import { starterNotes } from '../shared/seed.js';

export const noteSchema = z
  .object({
    id: z.uuid(),
    title: z.string().trim().min(1).max(100),
    body: z.string().max(10000),
    shelf: z.enum(shelves),
    deleted: z.boolean(),
  })
  .strict();
export const mutationSchema = z
  .object({ operationId: z.uuid(), expectedVersion: z.number().int().min(0), note: noteSchema })
  .strict();
export class DomainError extends Error {
  constructor(
    public status: number,
    message: string,
    public current?: RemoteNote,
  ) {
    super(message);
  }
}
export class NotebookStore {
  db: DatabaseSync;
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS notebooks (owner TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS notes (owner TEXT NOT NULL REFERENCES notebooks(owner), id TEXT NOT NULL, version INTEGER NOT NULL, document TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(owner,id));
      CREATE TABLE IF NOT EXISTS receipts (owner TEXT NOT NULL REFERENCES notebooks(owner), operation_id TEXT NOT NULL, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(owner,operation_id));`);
  }
  close() {
    this.db.close();
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  ensure(owner: string) {
    const exists = this.db.prepare('SELECT owner FROM notebooks WHERE owner=?').get(owner);
    if (exists) return;
    this.db.prepare('INSERT INTO notebooks(owner) VALUES(?)').run(owner);
    const at = new Date().toISOString();
    for (const note of starterNotes) this.write(owner, { note, version: 1, updatedAt: at });
  }
  private write(owner: string, record: RemoteNote) {
    this.db
      .prepare(
        'INSERT INTO notes(owner,id,version,document,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET version=excluded.version,document=excluded.document,updated_at=excluded.updated_at',
      )
      .run(owner, record.note.id, record.version, JSON.stringify(record.note), record.updatedAt);
  }
  private read(owner: string, id: string): RemoteNote | null {
    const row = this.db
      .prepare('SELECT version,document,updated_at FROM notes WHERE owner=? AND id=?')
      .get(owner, id);
    return row
      ? {
          note: JSON.parse(String(row.document)),
          version: Number(row.version),
          updatedAt: String(row.updated_at),
        }
      : null;
  }
  snapshot(owner: string): RemoteNote[] {
    return this.transaction(() => {
      this.ensure(owner);
      return this.db
        .prepare('SELECT version,document,updated_at FROM notes WHERE owner=? ORDER BY id')
        .all(owner)
        .map((row) => ({
          note: JSON.parse(String(row.document)),
          version: Number(row.version),
          updatedAt: String(row.updated_at),
        }));
    });
  }
  apply(owner: string, input: Mutation): Receipt {
    return this.commit(owner, mutationSchema.parse(input));
  }

  demoEdit(owner: string, id: string, expectedVersion: number, operationId: string): Receipt {
    return this.commit(owner, {
      id: z.uuid().parse(id),
      expectedVersion: z.int().positive().parse(expectedVersion),
      operationId: z.uuid().parse(operationId),
    });
  }

  private commit(
    owner: string,
    command: Mutation | { id: string; operationId: string; expectedVersion: number },
  ): Receipt {
    const fingerprint = createHash('sha256').update(JSON.stringify(command)).digest('hex');
    return this.transaction(() => {
      this.ensure(owner);
      const prior = this.db
        .prepare('SELECT fingerprint,receipt FROM receipts WHERE owner=? AND operation_id=?')
        .get(owner, command.operationId);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new DomainError(409, 'This retry key belongs to a different edit.');
        return { ...JSON.parse(String(prior.receipt)), replayed: true };
      }
      const current = this.read(owner, 'note' in command ? command.note.id : command.id);
      if (!('note' in command) && !current) throw new DomainError(404, 'Note not found.');
      if ((current?.version ?? 0) !== command.expectedVersion)
        throw new DomainError(
          409,
          'Two versions of this note need a little attention.',
          current ?? undefined,
        );
      const note =
        'note' in command
          ? command.note
          : noteSchema.parse({
              ...current?.note,
              body: `${current?.note.body}\n\nA thought from the other device: leave room for the unexpected.`,
            });
      if (!current && note.deleted)
        throw new DomainError(422, 'There is no synced note to delete.');
      if (
        !current &&
        Number(
          this.db.prepare('SELECT COUNT(*) AS count FROM notes WHERE owner=?').get(owner)?.count,
        ) >= 200
      )
        throw new DomainError(
          422,
          'This demo notebook is full: 200 notes including deleted notes. Export a copy before starting elsewhere.',
        );
      const receipt: Receipt = {
        operationId: command.operationId,
        record: {
          note,
          version: (current?.version ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        },
        replayed: false,
      };
      this.write(owner, receipt.record);
      this.db
        .prepare('INSERT INTO receipts(owner,operation_id,fingerprint,receipt) VALUES(?,?,?,?)')
        .run(owner, command.operationId, fingerprint, JSON.stringify(receipt));
      return receipt;
    });
  }
}
