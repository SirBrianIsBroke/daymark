export const shelves = ['Everyday', 'Ideas', 'Soundcheck', 'Build notes'] as const;
export type Shelf = (typeof shelves)[number];
export type Note = { id: string; title: string; body: string; shelf: Shelf; deleted: boolean };
export type RemoteNote = { note: Note; version: number; updatedAt: string };
export type LocalNote = {
  note: Note;
  base: RemoteNote | null;
  pendingId: string | null;
  conflict: RemoteNote | null;
  inflight: Mutation | null;
  savedAt: string;
  deviceVersion: number;
};
export type Mutation = { operationId: string; expectedVersion: number; note: Note };
export type Receipt = { operationId: string; record: RemoteNote; replayed: boolean };
export type SyncResult = { sent: number; conflicts: number; pulled: number };
