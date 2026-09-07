# Daymark

[![Verify](https://github.com/SirBrianIsBroke/daymark/actions/workflows/ci.yml/badge.svg)](https://github.com/SirBrianIsBroke/daymark/actions/workflows/ci.yml)

**Good ideas travel.**

The train goes underground. The signal disappears. The thought does not politely wait for a connection.

Daymark is a full stack, offline-first pocket notebook. Write a note, save it on your device, and let the server catch up when it can. If two devices change the same note, both versions get a seat at the table. Nobody wins just because their request arrived last.

Part of **SIRBRIANS FORGE**. Started September 2026. New public reference code, not a repackaged client project.

![Daymark pocket notebook](docs/daymark-desktop.jpg)

## Run it

Node.js **22.18 or newer** and npm. No API keys, Docker, paid service, or external database required. Node's built-in SQLite may print an experimental API warning.

```sh
npm ci
npm run build
npm start
```

Open **http://127.0.0.1:5181/**. Use the built app for offline testing. Its service worker caches the HTML, JavaScript, CSS, icon, and manifest after the first successful online visit.

For live development, `npm run dev` starts the API on 5181 and Vite on **5182**. Service workers are intentionally disabled on the Vite origin. The two origins have separate browser storage and separate demo notebooks.

The server binds to loopback. `PORT`, `DB_PATH`, and `PUBLIC_ORIGIN` can be configured. Persistent server data defaults to `data/daymark.db`, which is ignored by Git. Keep that directory between restarts.

## Take it off the happy path

1. Open the built app online. Expand **Take it off the happy path** and check that the offline app shell is cached.
2. Stop the server, reload the page, and write a note. Press **Save to device**. Reload again. The saved note and queued operation should still be there.
3. Restart the server. Press **Sync now**, refocus the tab, or let the foreground sync interval run. The note gets a server version without being created twice.
4. For a conflict, pause sync, edit an already synced note, and save locally. Press **Edit on another device**, then resume sync.
5. Review the last shared version, device copy, and other-device copy. Keep yours, accept the other version, or append both bodies. Every outgoing choice still uses a server version check.

The other-device button is an explicit simulation backed by a **real server write**. It bypasses the pause setting on purpose and needs a working connection. It is not a second account or a live collaborator.

## What this proves

- **Device-first writes.** A note and its queued intent commit together in IndexedDB. The UI only says saved after that transaction completes. An open, unsaved draft is labeled separately.
- **Durable in-flight requests.** Before sending, the exact operation ID, document, and expected server version are saved on the device. A reload or lost response retries that exact command.
- **Edits during sync.** A later local edit does not get erased by an earlier request's acknowledgement. The acknowledged version becomes the new base, while the newer intent remains queued.
- **Transactional server receipts.** A note update and its idempotency receipt share one SQLite transaction. The same key and same payload return the original receipt; the same key with different content is rejected.
- **Explicit conflict resolution.** Stale edits receive the current server record. The device retains its copy and its last shared base. Combining is deliberate concatenation, not an automatic merge algorithm or a CRDT.
- **Deletion with memory.** Synced deletions remain as versioned tombstones. An old device cannot silently resurrect a deleted note. Synced notes can be restored; a never-synced note with no request in flight can be removed locally.
- **Same-device tab safety.** IndexedDB serializes the shared queue. Web Locks avoid duplicate sync runners where supported; durable requests and server receipts remain the correctness boundary. Device revision checks stop stale editor tabs from replacing newer local saves.
- **Offline shell.** A generated service worker precaches only this app's versioned static shell. API requests are never cached or fabricated as successful saves.

![Daymark conflict review](docs/daymark-conflict.jpg)

## The shape of it

React + TypeScript on the client. IndexedDB through `idb` for the device notebook. Fastify + SQLite on the server. No external font request or illustration asset is required; the cover artwork is CSS and SVG.

`src/client/notebook.ts` owns local transactions, draft revisions, queued intent, in-flight snapshots, acknowledgements, and conflict choices. `src/client/sync.ts` owns transport and the push-then-pull sync cycle. `src/server/store.ts` owns compare-and-swap writes, tombstones, and durable receipts. `scripts/build-worker.mjs` assembles the offline shell from the actual build output.

Each record keeps a local document, its last acknowledged server base, an optional pending operation, an optional exact in-flight command, and an optional conflicting remote record. There is no separate “saved” flag that can get ahead of the storage transaction.

Server versions are per note. A stale edit to one note does not block unrelated notes. A transport failure stops that sync pass; a version conflict is retained for review and the pass continues with other notes. A pass processes one queued operation per note, then pulls a bounded full snapshot. Edits arriving during that pass remain for the next pass.

| Endpoint                      | Purpose                                                |
| ----------------------------- | ------------------------------------------------------ |
| `GET /api/health`             | Process health, no notebook access                     |
| `GET /api/notes`              | Current notebook snapshot, including tombstones        |
| `POST /api/edits`             | Version-checked edit with a durable retry receipt      |
| `POST /api/demo/other-device` | Explicit simulated second writer for the selected note |

The notebook endpoints require a random 256-bit `X-Notebook-Key`. The device generates and stores it in IndexedDB; the server uses its SHA-256 hash as the notebook namespace. That is a bearer capability for a bounded demo, **not account authentication or end-to-end encryption**. Never paste production secrets into this app.

## Verification

```sh
npm run verify
```

The gate checks formatting, lint, **31 tests**, an executable sync proof, TypeScript, the client/server build, and a compiled HTTP/static-shell smoke test. GitHub Actions runs the same gate on Node 22 and saves `artifacts/sync-proof.json` with the built app.

Tests use real SQLite transactions, two independent SQLite connections, database reopen checks, and `fake-indexeddb` for deterministic device-store tests. They cover lost responses, edits during requests, competing sync runners, stale editor tabs, receipt-key misuse, transactional rollback, deletion conflicts, notebook isolation, input boundaries, and explicit resolution.

`npm run demo` records a pause → divergent edit → conflict → combine → synced-v3 proof. It does not use a live browser or pretend to simulate a mobile OS. Browser QA is documented separately in [docs/QA.md](docs/QA.md).

![Daymark on a narrow screen](docs/daymark-mobile.jpg)

## Honest boundaries

- This is a single-host reference app, not a production private journal or a deployed sync service. There is no login, device enrollment, notebook-key recovery, sharing UI, encryption at rest, or account deletion workflow.
- Notes and conflict copies are plain text. React renders text, not HTML. A restrictive content security policy is applied to the built app. API responses use `no-store`; writes require JSON and reject unexpected browser origins.
- Each notebook is limited to **200 notes including tombstones**. Titles allow 100 characters, bodies 10,000. Receipts and tombstones are retained rather than garbage-collected; this is not an unbounded production retention strategy.
- Sync runs while a page is open, on a seven-second interval, focus, reconnect, and explicit actions. It does not rely on background sync support or promise work after the app closes. Pausing stops new requests; an already sent request can finish.
- Browser storage can be evicted, cleared, or blocked. The app can request persistence, but the browser decides. Export saved notes regularly. Clearing site data also clears the bearer key, so this UI cannot reconnect to the old server notebook afterward.
- Export is plaintext JSON containing saved local notes, bases, and conflict copies. It excludes the notebook key and unsaved drafts. There is no import/restore-from-file feature in this version.
- The first app visit needs a connection. Subsequent offline use needs a successfully installed shell. Service workers require a secure context; loopback works for local development, and a real deployment needs HTTPS.
- Shell versions stay consistent while a tab is open. After an updated worker has downloaded, close all Daymark tabs and reopen to activate it. Old app caches are removed on activation; notes are kept separately in IndexedDB.
- Mobile layouts and on-device input sizing are included. Physical iPhone/Safari, OS eviction behavior, and every browser's install-to-home-screen path are not certified by the automated tests.

For the production hardening path, see [SECURITY.md](SECURITY.md). The browser storage and lifecycle choices follow the platform contracts for [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB), [service workers](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers), and [Web Locks](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API).
