import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { NotebookStore } from './store.js';
import { createApp } from './app.js';
const path = process.env.DB_PATH ?? 'data/daymark.db';
mkdirSync(dirname(path), { recursive: true });
const store = new NotebookStore(path);
const port = Number(process.env.PORT ?? 5181);
const app = await createApp(store, process.env.PUBLIC_ORIGIN ?? `http://127.0.0.1:${port}`);
await app.listen({ port, host: '127.0.0.1' });
process.stdout.write(`Daymark is open at http://127.0.0.1:${port}\n`);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await app.close();
    store.close();
    process.exit(0);
  });
