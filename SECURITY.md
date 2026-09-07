# Security boundaries

Daymark is a local-first reference application with fictional starter notes. Do not use it as a private vault or give it client data, credentials, or regulated information.

## Included

- Browser-generated 256-bit notebook capabilities, kept out of URLs and hashed for server namespacing.
- Namespace-bound record queries and receipt keys. No cross-notebook listing route.
- Strict request schemas, a 48 KB request limit, note limits, and per-IP rate limiting.
- JSON-only mutation endpoints, origin checks, and no permissive CORS configuration.
- Parameterized SQL, transactional version checks, and receipt persistence with note writes.
- Plain-text React rendering. No Markdown, HTML injection, remote embeds, or inline script execution.
- A self-only CSP for the built app, `nosniff`, frame denial, and no-referrer headers.
- API `no-store`. The offline cache contains only static application files.
- Loopback-only server binding by default.

## Before a real deployment

Replace the anonymous capability model with a reviewed authentication and device-enrollment design. A stolen notebook key grants access to that notebook; an XSS or a malicious same-origin script could read both the key and notes. There is no key rotation, revocation, recovery, or user-facing server erasure workflow here.

Add HTTPS, deployment-specific origin configuration, durable server backups, restore drills, secret management, per-account quotas, and controlled notebook creation. Rate limiting is in-process and per-IP, not a distributed abuse prevention system. The demo second-writer route should not be included in a production product.

Define retention and tombstone compaction around a real device acknowledgement policy. Removing tombstones without that policy can allow old offline clients to resurrect deleted content. Receipts currently grow with accepted edits; add bounded retention only after deciding the retry guarantees.

Decide whether notes need encryption at rest or end-to-end encryption. Neither is implemented. JSON exports are plaintext too. Add an authenticated export/delete workflow and a documented recovery model before collecting real personal information.

Validate physical mobile devices, storage quotas, eviction, service-worker upgrades, browser recovery, network timeouts, and long-disconnected clients. `fake-indexeddb` tests exercise logic, not every browser's persistence behavior.

Report a reproducible issue without including any notebook keys or personal note content. Use synthetic data and describe the expected versus observed behavior.
