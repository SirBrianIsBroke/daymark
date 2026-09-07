# Browser QA

Checked September 2026 against the built application, not just Vite or a static mockup.

- Desktop: 1280 × 720. Reviewed the hero, notebook shelves, editor, sync controls, and three-column conflict comparison.
- Mobile widths: 390 × 844 and 320 × 740. Confirmed the document width equals the viewport width; note cards and shelves scroll inside their own containers. Body input and shelf selector use 16px text on mobile.
- Stopped the actual Fastify process after the app reported its shell cached. Reloaded successfully, created a note, saved it on the device, and reloaded a second time while the server remained down. The note and queued operation persisted.
- Restarted the server and observed the queued note become synced. The server did not need to receive the note before the UI could save it locally.
- At mobile width, paused sync, changed a synced note, saved locally, triggered the explicit second-device server edit, and resumed sync. The base, device copy, and remote copy were all visible in the conflict review.
- Reloaded with a conflict pending and confirmed that the conflict and both versions survived.
- Combined both versions on mobile and observed the note return to synced status.
- Put the synthetic test note in Deleted, restored it, and put it aside again. The three starter notes are left intact. The test note remains recoverable in Deleted, not permanently purged.
- Verified that a newly downloaded shell activates after leaving all Daymark pages and reopening; the device notebook and its queued/conflict state remain intact.

The 31 automated tests add deterministic device-store, multi-tab, server transaction, retry, and HTTP boundary coverage. IndexedDB tests use `fake-indexeddb`; they are not claims about every browser's storage implementation.

Physical iPhone/Safari, screen-reader operation, operating-system storage eviction, and platform-specific PWA installation prompts were not exercised. Those remain a separate device acceptance pass. The server-stop test verifies real application reachability loss, not a simulated airplane-mode toggle.

Screenshots show the running app with synthetic data. No client content, notebook keys, or credentials are included.
