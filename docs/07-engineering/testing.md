# Testing and semantic verification

**Status:** implemented. Tests are permanent repository assets; no ad-hoc verification scripts are
kept in the tree.

## Commands

```bash
pnpm typecheck          # tsc --noEmit across apps, packages, scripts and tests
pnpm lint               # Biome check (format, lint and assist)
pnpm lint:fix           # apply safe Biome fixes
pnpm test               # Vitest unit + PostgreSQL integration
pnpm test:unit          # Vitest tests/unit
pnpm test:integration   # Vitest tests/integration
pnpm test:e2e           # Playwright browser workflows
pnpm build              # production server bundles, web SPA and CLI
pnpm verify             # typecheck + lint + tests + build
pnpm verify:full        # verify + Playwright
pnpm eval:life          # replay the synthetic-life evaluation (add --live to ask the model, --ask for questions)
pnpm eval:talk          # talk to Datum for ten invented days; every reply is judged
```

`pnpm test` uses the development PostgreSQL at `DATABASE_URL_TEST` (default
`postgres://datum:datum_dev_password@127.0.0.1:55432/datum_test`). It creates the database if needed
and resets only the `datum_test` schema. The E2E runner creates `datum_e2e` and starts an isolated API
on port 3001 plus Vite on port 5173. Neither touches the `datum` database.

`playwright.config.ts` starts both servers; it requires ports 3001 and 5173 to be free, or set `E2E_API_PORT` and `E2E_WEB_PORT` to use others.

## Layers and current coverage

| Layer                | Tool                   | What exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit                 | Vitest                 | Exact decimals, temporal precision/overlap, value schemas (dates/instants/ranges), canonical JSON and value equality, Unicode evidence spans and normalization, ontology seed/cycle/descendant rules, conflict policy, AI result compaction, query tool schema, date-only/partial-date rendering west of UTC and honest model-endpoint copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Database integration | Vitest + PostgreSQL 18 | Migrations from empty schema including the source-reading column, durable job retry/cancel/stale-lease recovery including a live lease and a final attempt, capture/idempotency, threads and object-context prompts, clarifications, safe-subset integration, intended task/commitment projections, commands with evidence, object detail, temporal validity/recorded snapshots and retraction, finance allocation, extraction/integration/cancellation and a versioned evaluation corpus, foundation segmentation/contextual identity reuse/conflict/failure/cancel/resume/reprocess, identity merge/unmerge/split/homonyms, relation revisions and detach deletion, graph scope and historical revisions, evidence at a knowledge cutoff, row-level lineage, aggregate multiplicity, catalog as-of, subtype descendants, pinned cursors and stale deletion, empty saved timelines, search requirements, archive round-trip/tamper/owner/path/value guards, semantic embeddings, brief/resurfacing, calendar escaping, provenance, dossiers, API setup/auth/tokens/password. |
| API contract         | Fastify `inject`       | First-run setup, origin/CSRF rejection, session cookie, capture, commands, query validation, API token scopes, calendar-only token isolation, brief, source-opened marker, rate-limit response, password rotation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Browser E2E          | Playwright/Chromium    | Setup, the conversation (saying something, what became of it, a lookup, a correction, stopping, removing), the portrait, writing a note, attachment upload and display, contextual object capture, inline clarification and answer, automatic integration with visible counts, reported-claim review, interpretation failure and retry, automatic long-capture routing, long narrative through Foundation with progress/questions/Inbox, finder and keyboard capture, unified search and inspector, focused graph, a connection's evidence from the graph, recorded timeline, manual entity and role-based relation creation, payment recording, task completion, saved view create/edit, vocabulary create/revise, token one-time display, what is coming up, entity dossier, provenance dialog, calendar feed link, capture, graph selection and finder focus on a phone profile, transient session failure recovery, axe accessibility checks, mobile focus trap, sign-out protection.                                                                                     |
| Operational          | Shell + Docker         | Production image build, compose startup, migration, setup, static assets, image archive save/load, `/healthz`, backup and isolated restore with checksum and artifact comparison.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Invariants covered

- Object/entity identity, classification, alias and type closure; merge writes a reversible mapping and
  unmerge restores the original label; split creates new assertion revisions rather than rewriting
  history.
- Evidence quotes are located by Unicode code point and must exist in the cited source; an unsupported
  quote aborts the whole command without partial canonical writes.
- Assertions preserve status, basis, modality, polarity and validity revisions. Valid-time and
  known-at queries return different answers after a correction, proving world change and knowledge
  change are distinct.
- Valueless valid-time scope excludes unknown-validity claims; `includeUnknownValidity` is explicit.
- Exact decimal money arithmetic, currency separation, payment/currency rejection, incomplete
  obligations, and no join multiplication in financial summaries.
- Idempotent capture and command replay; changesets serialize through a PostgreSQL advisory lock.
- Extraction validation rejects invented entities/types, unresolved references and unsupported
  evidence; safe subsets may commit while review-required portions remain pending; failed attempts retain the source.
- Archive import is transactional and rejects a corrupted ZIP, an unsafe artifact path, an artifact
  hash mismatch, or a missing owner entity before touching canonical rows. Export refuses artifact
  rows whose key is not content-addressed or whose bytes do not match the recorded hash. Imported
  artifact bytes are removed if the database transaction fails.
- Interpretation cancellation aborts the provider request, does not create a proposal, and cannot
  overwrite a cancelled attempt with a completed one.
- Foundation segmentation preserves every non-whitespace code point, follows headings, uses code-point
  offsets for non-BMP text and refuses a narrative above the section limit. Segment reading reuses an
  identity established earlier in the same narrative, keeps historical validity, records a past
  intention as `intended` rather than `actual`, sends reported statements to review, preserves
  contradictory current states, and can resume after model failure or cancellation without
  duplicating identities.
- Foundation reprocessing is review-only; approval links exact identities scoped to the same source
  and suppresses an identical claim/relation already recorded from that source.
- Embeddings are normalized, stored per owner/model, skipped when content is unchanged, and ranked by
  exact cosine; semantic search degrades with a clear warning when no model is configured.
- API tokens cannot write; proposal-scoped tokens can capture but cannot approve or delete; unsafe
  requests without the correct Origin are rejected; password change revokes other sessions/tokens.
- All query surfaces use one visibility model and one catalog snapshot: modalities, negative and
  retracted assertions, historical relation revisions, historical evidence, subtype descendants and
  catalog revisions are covered by regression tests.
- Cursors pin their knowledge sequence and reject a database changed by permanent deletion; empty
  saved-view results stay empty in graph and timeline presentations.

## Deliberate gaps

- Deterministic fixtures exercise ambiguous identity, reported compensation, hypothetical intent,
  negation, absent labels, unknown dates and new-concept suggestions. `pnpm eval:life` separately
  replays an invented life through the real capture and interpretation path and scores identity
  (B-cubed), connections, dates, epistemic standing, forbidden inferences, hidden connections and
  answers; see `tests/eval/life/`. `pnpm eval:talk` holds ten days of conversation as an invented
  person and judges each reply as a friend would: whether it answers the person, remembers, invents
  nothing and does not nag; see `tests/eval/talk/`. Its judge is a model too, so read the transcript. This is one model and one corpus, not a general accuracy
  certification.
- Automated axe checks cover the main surfaces for serious/critical WCAG A/AA issues; the mobile
  navigation traps focus and restores it. A full screen-reader certification and cross-browser matrix
  are not included.
- Search/embedding tests use small fixtures. Load and index-performance benchmarks are not part of CI.
- Playwright runs Chromium only: the desktop workflows, then the phone flows (`tests/e2e/phone.spec.ts`) on a Pixel 7 profile with touch, after the desktop run has set up the owner.
- There is no fault-injection test for a PostgreSQL failure during commit; transaction boundaries are
  covered structurally and by rollback tests where a command throws.

## Test data and secrets

Fixtures are synthetic. Tests never read the owner's `.env` secrets into assertions or logs. The
integration and E2E databases are disposable; `pnpm db:reset` resets the development container only.
Do not point `DATABASE_URL_TEST`/`DATABASE_URL_E2E` at a database containing real data.
