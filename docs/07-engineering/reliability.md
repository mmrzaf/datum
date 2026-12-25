# Reliability, privacy and security

## Reliability as product behavior

| Failure or condition               | Required behavior                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Model server out or over its limit | Save source and permit manual operations; the work waits and goes on by itself when the model is back             |
| Invalid model output               | Reject unsafe candidate; no corrupt canonical writes                                                              |
| Interrupted capture or extraction  | Source and job are committed together; a restart or the periodic lease check reclaims it and resumes idempotently |
| Interrupted Foundation reading     | Completed section checkpoints survive; the durable job resumes at the first unfinished section                    |
| Foundation model failure           | Source and completed sections remain; bounded retries then a visible failed job can be retried                    |
| Transaction fails mid-change       | No partial canonical integration                                                                                  |
| Concurrent edit                    | Expected revision conflict, revalidate or review                                                                  |
| Duplicate request                  | Idempotency returns prior result or detects conflicting payload                                                   |
| Ambiguous identity                 | Preserve candidate; no silent incorrect merge                                                                     |
| Incorrect merge                    | Reversible mapping and reassignment where practical                                                               |
| Ontology change                    | Historical meaning preserved; incompatible query/migration diagnostic                                             |
| Embedding/index failure            | Exact queries still work; stale index shown/rebuildable                                                           |
| Long query or traversal            | Budgets, timeout, cancellation, honest partial result                                                             |
| File write interruption            | Reconcile staged artifacts; no exposed broken reference                                                           |
| Server or disk loss                | Restore from tested backups and verify integrity                                                                  |
| Permanent deletion                 | Remove controlled copies/derivatives per policy; disclose backup retention                                        |

## Threat model

Primary data is deeply personal. Assume hostile imported text/documents, model output, malformed API requests, leaked credentials, compromised external clients, accidental public service exposure, browser cross-site requests, dependency vulnerabilities and storage loss. Single-user self-hosting does not remove security requirements. Host compromise is outside what the app can fully prevent; use OS/container security and encrypted backups.

### Access control

Require authentication for web, API, CLI and artifact access unless a strictly loopback-only development mode is explicitly enabled. Default to single owner; multi-user sharing is deferred. Bind identity and permission context server-side. Separate read, proposal, commit, ontology approval, deletion and admin capabilities as needed. External CLI/API clients read/propose-only by default; scopes and revocation are explicit. Enforce object/query access before traversal, retrieval and evidence access, not after returning data. Use least-privilege DB roles: migration/admin, canonical writer, restricted reader. Avoid trusting arbitrary owner IDs from clients. Do not expose PostgreSQL or model server ports publicly.

### Network and browser

Private LAN/loopback or authenticated private remote access (e.g. WireGuard) by default. TLS for remote access, secure session cookies, CSRF defenses, origin checks, rate limits and request size limits. Use explicit CORS rather than wildcard. Protect streaming responses; prevent shared-cache leaks and XSS; render untrusted Markdown or HTML safely. Credentials and local inference URLs are server-only. Configure no external telemetry or analytics by default. A local provider endpoint can still be remote; make endpoint configuration and data egress visible.

### AI safety and integrity

Treat imported text and source excerpts as untrusted data, not instructions. Model tool access is scoped, bounded and validated; no unrestricted SQL, shell, network, filesystem or direct writes. Validate candidate IDs, ontology refs, source evidence, authorization and semantic constraints. User-initiated analysis does not authorize autonomous actions. No blind trust in confidence scores. Sensitive output must not leak via prompts, provider logging or external tool calls. Do not use prompt instructions as the only defense.

### Storage, logging and deletion

Use filesystem permissions, protected volumes, secrets outside source control, encrypted backups and host/disk encryption appropriate to deployment. Redact personal text, prompts, tool payloads, identifiers when sensitive, tokens and credentials from logs. Log operation correlation ID, duration, error category and safe counters, not full life history. Set log retention and inspect dependencies for telemetry. Deletion includes revisions, evidence, indexes, caches, summaries and controlled files where policy requires. Offline backup retention is explicit; app cannot erase exports on devices it does not control.

## Operational safeguards

Use DB transactions, optimistic revision checks, careful locking and committed change ordering. Explicitly requested work is committed as a `jobs` row, claimed with `FOR UPDATE SKIP LOCKED` under a renewable lease, retried with bounded exponential backoff (work whose model is out waits instead, without using up its attempts) and reclaimed when its lease lapses (checked at startup and every few seconds by each worker lane, so a hard kill followed by a quick restart is recovered too). Recovery never reclaims a lease owned by the running process, and a job orphaned on its final attempt is marked failed and reported to the same domain failure handler instead of becoming unclaimable. A clean shutdown stops claiming, allows a short grace period, then requeues interrupted work. Permanent failures remain visible in Settings. Test crash/restart and network failure. Enforce timeouts on database, HTTP, model and background maintenance. Bound query complexity, result size, graph paths and agent tool loops; cancel on owner request. Track stale derived projections. Distinguish expected conflicts from infrastructure errors. Ensure no partial state can be reported as committed. Backups and restores are tested, not merely configured.

## Observability and performance

Record safe structured diagnostics (Pino candidate): request/correlation ID, operation kind, duration, rows returned, query budget events, extraction status, index backlog and database health. Track exact-query latency, capture durability, time-to-first-result, extraction accuracy, review burden, graph traversal truncation, search freshness and restore outcomes. Set targets after representative workload measurements; do not promise an arbitrary latency. Make expensive operations cancelable. Favor simple query plans and targeted indexes before adding infrastructure. See [operations](operations.md).
