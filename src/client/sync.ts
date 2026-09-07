import { DeviceNotebook } from './notebook';
import type { Mutation, Receipt, RemoteNote, SyncResult } from '../shared/types';

export class SyncConflict extends Error {
  constructor(public current: RemoteNote) {
    super('Two versions need review.');
  }
}
export interface Transport {
  push(command: Mutation): Promise<Receipt>;
  pull(): Promise<RemoteNote[]>;
}
export function httpTransport(
  key: string,
): Transport & { otherDevice(id: string, expectedVersion: number): Promise<Receipt> } {
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Notebook-Key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 409 && result.current) throw new SyncConflict(result.current);
      throw new Error(
        result.message || 'The connection took the scenic route. Your device copy is safe.',
      );
    }
    return result;
  }
  return {
    push: (command) => request('/api/edits', command),
    pull: async () => (await request<{ records: RemoteNote[] }>('/api/notes')).records,
    otherDevice: (id, expectedVersion) =>
      request('/api/demo/other-device', { id, expectedVersion, operationId: crypto.randomUUID() }),
  };
}
export async function syncNotebook(
  device: DeviceNotebook,
  transport: Transport,
): Promise<SyncResult> {
  const result = { sent: 0, conflicts: 0, pulled: 0 };
  for (const row of await device.all()) {
    if (await device.paused()) return result;
    const command = await device.begin(row.note.id);
    if (!command) continue;
    try {
      await device.acknowledge(await transport.push(command));
      result.sent++;
    } catch (error) {
      if (!(error instanceof SyncConflict)) throw error;
      await device.conflict(row.note.id, command.operationId, error.current);
      result.conflicts++;
    }
  }
  if (!(await device.paused())) {
    const records = await transport.pull();
    await device.pull(records);
    await device.markSynced();
    result.pulled = records.length;
  }
  return result;
}
