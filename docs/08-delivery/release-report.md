# Release report

**Release:** Datum 1.0.0  
**Date:** 2026-12-05  
**Repository:** `/home/darius/dev/datum`  
**Repository state:** working tree; no Git repository was initialized and no commit was made.

## What shipped

Datum is a private, single-owner personal information system. The release includes:

- Durable capture with threads, attachments, object context, evidence validation and optional
  clarifications.
- A runtime ontology of 73 core definitions, immutable definition revisions, typed values, role-based
  relations, attributed assertions, bitemporal scope and provenance.
- Foundation long-narrative ingestion with a document brief, bounded contextual sections, contextual
  identity reuse, durable checkpoints, whole-narrative reconciliation, automatic restart recovery and
  review-only re-reading. Long ordinary captures enter the same reader automatically.
- A semantic query engine with exact SQL, search, graph, timeline, aggregation, cursor snapshots,
  row-level lineage and contributing evidence.
- Safe-subset integration, proposals, conflicts, identity merge/unmerge/split and dependency-aware
  deletion.
- Finance and commitment projections that never aggregate incompatible currencies or invent a
  principal.
- A single React instrument: Desk, Explore, object lenses, Foundation, Perspectives, Decisions and
  Settings, with a contextual inspector, graph, timeline and command surface.
- HTTP API, typed SDK, CLI and a read-only MCP server.
- PostgreSQL and artifact backup/restore, portable ZIP export/import, source-only packaging and
  Docker Compose deployment.
- One canonical initial migration. Pre-squash databases have a separate, verified baseline procedure.

## Important architectural decisions

| Decision                                                   | Rationale                                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL is the only canonical store and job coordinator | Relational integrity, bitemporal queries, graph traversal, exact search and durable execution fit one operational component.                                  |
| Explicit work runs on leased `jobs` rows                   | Closing the browser or restarting the process must not abandon a requested capture interpretation, Foundation reading or embedding refresh.                   |
| Search candidates share the execution snapshot             | Lexical/semantic discovery and exact filters must observe one MVCC snapshot. Only the query embedding request happens before the transaction.                 |
| Query rows are distinct bindings of used variables         | An unused relation join must not duplicate an entity or inflate an aggregate.                                                                                 |
| Evidence follows row lineage                               | An excerpt that mentions an object is not evidence for every result involving that object.                                                                    |
| Identity is evidence, not similarity                       | A name and compatible type discover candidates; corroborating context establishes reuse. Ambiguity stays separate.                                            |
| Foundation and ordinary capture share the lifecycle        | Source preservation, proposals, clarifications, integration, retry and durable execution are one system.                                                      |
| AI remains optional and non-authoritative                  | Deterministic validation, exact queries and manual operation work without a model. Plain PostgreSQL cosine search avoids an ANN dependency at personal scale. |
| One canonical migration plus a separate baseline tool      | Fresh installs create the final schema correctly; existing data is never sacrificed to migration history.                                                     |
| MCP is a thin read-only adapter                            | External LLM clients use the same SDK, authorization, query service, lineage and warnings; no second business layer.                                          |

## Substantive defects corrected

1. **Foundation identity conflation.** The reader could reuse an entity from the same narrative on
   exact label plus compatible type, and accepted a model-supplied existing UUID without checking that
   it belonged to the run. Reuse now requires a valid reference quote and corroborating role,
   relationship, employer, place, alias or continuity; conflicting identifying facts keep identities
   separate; out-of-scope UUIDs are discarded. A conflicting same-name person remains a separate
   identity and a reconciliation question.
2. **In-process background work.** Capture interpretation, Foundation and embeddings used process-local
   queues; a restart required manual recovery. They now use transactional enqueueing, leased claims,
   heartbeats, bounded retry/backoff, cancellation, permanent-failure recording and automatic stale
   lease recovery. Settings exposes a diagnostic Processing panel.
3. **Evidence by object rather than by result.** Query evidence was every visible claim about any
   returned object. Rows now carry assertion lineage grouped by pattern/projection, and evidence is
   restricted to contributing assertions.
4. **Search outside the query snapshot.** Search candidates were prepared before the repeatable-read
   query transaction. Candidate lookup now runs inside the same snapshot.
5. **Join multiplicity and aggregate inflation.** Unused relation joins multiplied projected rows and
   `sum`/`count` aggregates. The compiler now builds a distinct binding set over the variables the
   result uses; `distinct: false` retains explicit bag semantics.
6. **Invalid aggregate SQL.** `avg`/`min`/`max` over a property emitted an invalid scalar-subquery
   shape; it now uses explicit parentheses.
7. **Migration history accumulation.** Nine incremental migrations encoded development corrections.
   They are consolidated into one canonical schema that was compared byte-for-byte (normalized) with
   the previous final schema.
8. **Misleading privacy claims.** The interface said “Private · local” regardless of configuration and
   implied all processing stayed on the device. It now reports the endpoint as loopback, network or
   unverified based on the configured URL, and explains that a remote endpoint receives captured text.
9. **Browser drafts.** Drafts persisted indefinitely and survived sign-out. They now expire after two
   weeks and are erased on sign-out.
10. **Accessibility.** Mobile navigation now traps Tab focus, closes on Escape and restores focus.
    Axe checks cover the main surfaces; contrast tokens and settings labels were corrected.
11. **Repository hygiene.** A real database backup was moved out of the source tree. `.env`, backups,
    data, build output and test output are excluded from Docker and source packaging. Backups now
    default outside the repository.

## Data preservation and migration

The live development database was **not reset**. Its migration history was baselined after verifying
that every required table already existed, preserving all users, sources, entities and definitions.
The exact migration procedure for another pre-squash database is:

```bash
# 1. Take a physical backup first.
scripts/backup.sh

# 2. Inspect the legacy history. This does not modify anything.
pnpm exec tsx scripts/baseline-initial-schema.ts

# 3. Record the canonical baseline once the dry run reports only obsolete history rows.
pnpm exec tsx scripts/baseline-initial-schema.ts --apply

# 4. Apply any later migrations.
pnpm migrate
```

The baseline tool never drops, rewrites or truncates canonical tables. A restored pre-squash backup
can be baselined the same way.

## Verification

| Check                            | Result                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` | Passed; lockfile current.                                                                                                     |
| `pnpm typecheck`                 | Passed.                                                                                                                       |
| `pnpm lint`                      | Passed with zero errors and zero warnings across 222 files.                                                                   |
| `pnpm test`                      | **133 passed** in 20 files (47 unit, 86 PostgreSQL integration).                                                              |
| `pnpm test:e2e`                  | **23 passed** in Chromium, including long-capture routing, Foundation, axe and focus-trap workflows.                          |
| `pnpm build`                     | Web, server and CLI built; CLI bundle 1.4 MB.                                                                                 |
| `pnpm verify`                    | Passed; typecheck, lint, 133 tests and build in one command.                                                                  |
| `pnpm audit --prod`              | No known vulnerabilities.                                                                                                     |
| Fresh database                   | One `001_initial` migration; 73 definitions, 4 default views, 39 public tables and `datum_cosine` present.                    |
| Existing database preservation   | Baselined; migration history reduced to `001_initial` while 1 user, 4 sources, 9 entities and 73 definitions remained.        |
| Host production server           | `/healthz` 200, index 200, first-run setup 200.                                                                               |
| Docker image                     | Built; fresh database; health 200, index 200, setup 200; 73 definitions and `jobs` present.                                   |
| Docker Compose                   | PostgreSQL + app healthy; health 200, setup 200; volumes removed after verification.                                          |
| Backup and isolated restore      | Checksums passed; restored database matched the source (1 migration, 73 definitions, 1 user, 4 sources, 9 entities).          |
| Source-only archive              | `.env`, backups and data absent; `.env.example`, canonical migration, release docs and repository standards present.          |
| CLI / MCP                        | CLI capture/search/query/status worked; MCP listed six tools and returned status and search results with a read-scoped token. |
| Real-model extraction evaluation | 5/5 valid after the production-style retry; see below.                                                                        |

## Real-model evaluation

`pnpm eval:model` evaluates the configured endpoint on synthetic captures only; no private records
were sent. The run used `deepseek-v4.1-flash` through the configured OpenAI-compatible endpoint.

| Case                          | Valid           | Entity recall | Relation recall | Claim recall | Evidence grounded | Distinguishing evidence | Clarifications |
| ----------------------------- | --------------- | ------------- | --------------- | ------------ | ----------------- | ----------------------- | -------------- |
| Family and work history       | Yes             | 1.00          | 1.00            | 1.00         | 1.00              | Yes                     | 0              |
| Reported claim                | Yes             | 1.00          | 1.00            | 0.00         | 1.00              | Yes                     | 1              |
| Past intention                | Yes after retry | 1.00          | 1.00            | 1.00         | 1.00              | Yes                     | 1              |
| Uncertain date and negation   | Yes             | 1.00          | 1.00            | 1.00         | 1.00              | Yes                     | 0              |
| Two people with the same name | Yes             | 0.67          | 0.00            | 1.00         | 1.00              | Yes                     | 0              |

Observations:

- Every valid output had 100% grounded quotes; no invented quote was observed.
- On the first pass the past-intention case exhausted the 8,192 completion-token budget and returned
  truncated JSON. The production retry corrected it. This is a real failure mode and the reason the
  provider path retries invalid output once before failing the attempt.
- The reported-compensation case was handled conservatively: the model kept the reported number as a
  reported note and did not invent an employer or a `core.compensation` relation. The fixture expected
  a claim, so claim recall is 0; the behaviour is epistemically safer than the expectation.
- The same-name case kept the two Daniels separate and explicitly refused to conflate them. It did not
  emit an employment relation from “Daniel from Bosch”; that misses the fixture's relation expectation
  but avoids inventing an employment claim. Entity recall was 0.67 because one affiliation name was
  not emitted as an entity.
- Latency ranged from about 14 s to 95 s per case, with roughly 4.6k prompt tokens and 1.3k–8.2k
  completion tokens. This is a local/remote endpoint characteristic, not a Datum benchmark.
- Clarification counts stayed at 0–1 per capture, so the model did not turn extraction into an
  interview.

This is one model on one synthetic corpus. It is evidence that the prompt and validation work with a
real model, not a general accuracy claim.

## Credential and repository hygiene

`.env` remains mode 600 and outside every source archive and Docker build. The prior in-repository
backup directory was moved to `~/backups/datum-repo-manual-20261205`; it was not deleted. If an older
working-tree archive was shared while `.env` contained live credentials, rotate the model API key and
any exposed database password. This release did not transmit private records to the configured model
endpoint; the evaluation used synthetic text only.

## Remaining limitations

- Single owner and single deployment; no multi-tenant access control.
- Semantic search is exact bounded cosine in PostgreSQL, not ANN. Appropriate for a personal corpus;
  benchmark before changing it.
- A narrative above the configured section cap must be split into related narratives.
- Re-reading is review-only by design; it does not silently rewrite accepted knowledge.
- There is no run-wide destructive undo. Imported objects remain inspectable and removable through
  normal dependency-previewed object actions.
- A permanent application failure requires a deliberate retry; the system does not retry invalid work
  forever.
- The interface is verified in Chromium at desktop and phone widths with automated axe checks; a full
  screen-reader certification and cross-browser matrix are not claimed.
- Artifacts rely on host disk permissions and encryption; there is no application-level encryption.
- Backups are owner-managed with no automatic retention; deleted records persist in older backups until
  those copies are retired.

## Deployment

```bash
cp .env.example .env
# set POSTGRES_PASSWORD, APP_ORIGIN, COOKIE_SECURE
docker compose up -d --build
curl http://127.0.0.1:3000/healthz
```

Open `APP_ORIGIN`, create the owner and begin. PostgreSQL and artifact data live in named volumes.
For remote access, put authenticated TLS in front of the loopback application port. Do not expose
PostgreSQL or the model endpoint.
