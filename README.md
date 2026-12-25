# Datum

Datum is someone to talk to who remembers. Tell it about your day, think out loud, ask what you said
last spring. It answers from what you told it before, and it is private and self-hosted. Underneath is
a precise personal record: typed objects, role-based relations, attributed claims, valid time,
sources and evidence. It is deliberately not an autonomous assistant. You approve meaning; exact
queries and arithmetic never depend on a model.

**Stack:** TypeScript, React 19 SPA, Fastify 5, PostgreSQL 18, Kysely, Zod, TanStack Router/Query,
Tailwind CSS, d3-force. One application process, one database, an optional OpenAI-compatible model,
and a PostgreSQL-backed durable job queue. No cloud service is required.

## What it does

- **Talk.** One conversation that goes on across days and devices. What tells something is kept as a
  note in your own words; a question or a "thanks" passes. Say that you sent the checklist, paid the
  rent or that a date moved, and it is so. Datum may bring something up when you come back.
- **Be known, on your terms.** A short portrait of what is going on, what is on your mind and what
  matters to you. Every line shows the words it rests on, and one that is not right never returns.
- **Capture without ceremony.** Write a note, attach files, save. The original source and a content
  hash are durable before any interpretation happens. A capture can continue a thread or be linked
  to the object you were reading, without choosing a mode or filling a form.
- **Interpret without blocking.** A configured model proposes entities, relations, claims and
  evidence quotes. Deterministic validation checks every quote against the source. Safe, owner-stated
  material is recorded automatically; the rest stays visible as a concise decision. The request is a
  leased PostgreSQL job, so closing the browser or restarting Datum does not abandon it.
- **One question, only when it matters.** Interpretation may leave one short, contextual question. The answer
  is stored as a later observation in the same thread, and an unanswered question never blocks
  capture, navigation or later information.
- **Bring a life's context in.** Foundation accepts one long, unstructured narrative — a biography,
  journals, notes or research — and preserves the complete original before reading it. It gives
  every section the whole document map, the summaries of completed sections and identities already
  established elsewhere, then runs a review-only whole-document synthesis for relations that span
  sections. It reconciles names, chronology and disagreement across the narrative. A canonical
  entity roster can be supplied with the narrative so identities are created before reading. A long
  ordinary capture is routed into the same reader automatically. Use Settings → Data → Foundation
  narrative, or the CLI with `--roster`.
- **Read each note against what is already known.** Candidates for who or what a note means come
  from whole-word name matches weighted by rarity and from meaning, and reach the model as short
  profiles of their facts and connections. A note that says a job or a home has ended closes that
  connection, dated by the note; a correction to a recorded date waits for you. Identities that
  may be one are offered in the Inbox with their reasons, never merged on their own, and a merge
  appends history instead of rewriting it.
- **Notice what no single note says.** After each capture Datum works out connections across notes
  (two people at one place at the same time, people who keep turning up together) and keeps them
  apart from what you know, each with the claims it rests on. You confirm, reject or postpone
  them; nothing worked out is ever a premise for more. Reflect, in the Inbox, runs the same pass
  over everything.
- **Your view, others attributed.** By default you see what you hold. What someone else told you
  stays theirs ("Sam says…") until you agree with it.
- **Model meaning, not just text.** Create entities and role-based relations directly, or let a model
  propose them. A runtime ontology of entity types, relation types and properties
  with stable keys and immutable revisions. Relations have named roles, so n-ary facts are real
  relations rather than invented pairwise edges.
- **Keep time and disagreement.** Assertions carry basis, status, modality, polarity, valid time and
  evidence. Corrections preserve earlier revisions. "What did I believe last month?" and "what was
  true last month?" are different questions.
- **Query exactly.** A versioned semantic query AST compiles to parameterized SQL with filters,
  projections, aggregation, cursors, valid-time and recorded-knowledge snapshots. Each row carries
  the assertions that produced it, and evidence is limited to those assertions.
- **Explore the record.** Full-text and trigram search, optional semantic embeddings, a graph drawn
  people first (people are named discs, grouped by the settings they share, with how each stands to
  you), role-aware traversal, occurrence/validity/recorded/target timelines, saved views, finance and commitment
  summaries.
- **Start with the day.** A deterministic Brief reads due work, waiting decisions, recent captures
  and quiet items worth reopening. It can also be subscribed to as a read-only ICS calendar feed.
  Entity dossiers gather open promises, money, related tasks and recent sources; any property claim
  can be opened as a provenance walk through revisions, evidence and competing claims.
- **Write from what Datum knows.** Settings builds one bounded owner dossier from accepted entities,
  relations, facts, sources and Foundation narratives, then asks the configured model for a Markdown
  article from your prompt. The article is not canonical knowledge; saving it keeps an uninterpreted
  source. The same dossier is a read-only conversation and MCP context tool.
- **Keep it yours.** Portable ZIP export/import, PostgreSQL and artifact backups, API tokens, a
  source-only packaging command, and no telemetry. A read-only MCP server exposes the same query
  capabilities without capture or write tools.

## The interface

One application with no sidebar:

- **Talk** (`/`) is the conversation, with what is coming up beside it.
- **Notes** (`/notes`) is everything kept, by day, in your own words; a note can also be written here.
- **You** (`/you`) is what Datum understands about you, with the words each line rests on.
- **Search** (⌘K or `/`) finds anything, says a sentence to Datum, saves a note or jumps to a place.
- **Explore** (`/explore`) browses by type and search, and switches the same results between list,
  graph and timeline.
- **Any item** opens in a side sheet (`?o=<id>`) over the current page, with its facts, connections,
  sources and history. The full page (`/objects/:id`) adds editing, merge, split and delete.
- **Inbox** (`/inbox`) holds only decisions: findings, conflicts, unidentified things, identities
  that may be one, possible connections, suggested types and questions.
- Long texts are read in resumable sections (`/imports/:id`); saving one needs no special step.
- **Saved views**, **Types** and **System status** live in the account menu; **Settings** holds
  owner defaults, model, writing, tokens, export/import and diagnostics.

A model is optional. When configured, capture is still stored first; safe, owner-stated material can
be recorded automatically, the remainder waits for judgment, and a concise question can be left for
later. The endpoint may be loopback or a network address: Settings reports which, and never
labels a remote endpoint as local. See [interaction design](docs/06-application/ux.md).

## Quick start (native development)

Prerequisites: Node.js 24+, pnpm 12+, Docker (for the development database) or an existing PostgreSQL
18 instance.

```bash
pnpm install
cp .env.example .env
pnpm db:up          # Docker PostgreSQL on 127.0.0.1:55432
pnpm migrate
pnpm dev            # API on 127.0.0.1:3000, Vite on localhost:5173
```

Open <http://localhost:5173> and complete first-run setup. The API origin used by the Vite proxy is
`http://127.0.0.1:3000` unless `APP_ORIGIN` says otherwise.

Useful commands:

```bash
pnpm typecheck          # strict TypeScript across the workspace
pnpm lint               # Biome check (format, lint and assist)
pnpm lint:fix           # apply safe Biome fixes
pnpm test               # unit + PostgreSQL integration tests
pnpm test:e2e           # Playwright browser workflow
pnpm build              # server bundles, web SPA, CLI
pnpm verify             # typecheck + lint + tests + build
pnpm verify:full        # verify + browser workflows
pnpm audit              # production dependency audit
```

Repository standards are documented in [`CONTRIBUTING.md`](CONTRIBUTING.md) and
[`docs/07-engineering/code-quality.md`](docs/07-engineering/code-quality.md). The integration and E2E
suites create isolated databases (`datum_test`, `datum_e2e`) on the development PostgreSQL instance.
They never touch `datum`.

## Production deployment

`compose.yaml` runs PostgreSQL 18 and the Datum image, applies migrations at startup, and binds the
app to loopback only. Tagged releases are published to `ghcr.io/<owner>/datum`.

```bash
cp .env.example .env
# Required changes in .env:
#   DATUM_VERSION=1.4.0
#   POSTGRES_PASSWORD=<long, URL-safe password>
#   APP_ORIGIN=https://datum.example.org   (or http://127.0.0.1:3000 for local use)
#   COOKIE_SECURE=true                     (when served over TLS)
docker compose pull
docker compose up -d
docker compose ps
curl http://127.0.0.1:3000/healthz
```

To build the image from source instead of pulling it:

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

For an offline installation, download the image archive and checksum from the matching GitHub
release, verify the archive, load it, then start compose:

```bash
sha256sum -c datum-1.4.0-image.tar.gz.sha256
docker load < datum-1.4.0-image.tar.gz
docker compose up -d
```

`DATUM_VERSION` pins the deployed release; do not deploy `latest`. Open `APP_ORIGIN`, create the
owner, and keep the `.env` file private. The PostgreSQL and application data live in the named
volumes `datum_pgdata` and `datum_artifacts`. PostgreSQL is not published to the host.

For remote access, put an authenticated TLS reverse proxy in front of `127.0.0.1:3000` and set
`APP_ORIGIN`/`COOKIE_SECURE` to match. Do not expose the database or the model endpoint.

The schema is created by `001_initial` and the numbered migrations after it; `pnpm migrate` applies
any that are pending and seeds the core ontology. Existing installations upgrade in place.

### Model endpoint

Datum works fully without AI. To talk with it and have notes read, point it at an OpenAI-compatible
endpoint (Ollama, llama.cpp server, LM Studio, vLLM, or another compatible service):

```dotenv
DATUM_AI_PROVIDER=openai
DATUM_AI_BASE_URL=http://127.0.0.1:11434/v1
DATUM_AI_MODEL=qwen3:8b
DATUM_EMBEDDING_MODEL=nomic-embed-text   # optional; enables semantic search
```

When Datum runs in Docker and the model runs on the host, use
`DATUM_AI_BASE_URL=http://host.docker.internal:11434/v1`. The compose file maps
`host.docker.internal` to the host gateway on Linux.

Interpretation runs in the background after a successful capture when a model is configured; it never
blocks the save. A reply in the conversation is a bounded tool loop that searches and queries canonical
records. For the owner it can also settle a finding it has just shown, through the same services as
the Inbox, and it never executes arbitrary SQL/HTTP. `DATUM_AI_BASE_URL`
is explicit: a non-loopback URL means captured text is sent to that address. The status surface reports
the endpoint as loopback, network or unverified; it never assumes a remote endpoint is private.
There is no automatic cloud fallback. Keep `.env` private; it is ignored by Git and Docker builds.

`pnpm eval:life` lives through an invented 18-month life with the configured model and scores what
Datum understood: identity, connections, dates, epistemic standing and answers. It uses its own
`datum_eval` database and never reads your records. Model replies are recorded, so reruns after a
deterministic change replay for free; `--live` asks the model for anything new.

## CLI

The CLI is a thin SDK client and authenticates with a read or propose API token created in
**Settings → API tokens**. Tokens cannot approve changes, delete data or directly edit claims.

```bash
pnpm build:cli
export DATUM_URL=http://127.0.0.1:3000
export DATUM_TOKEN=datum_...

node apps/cli/dist/main.js status
node apps/cli/dist/main.js capture "Met Daniel; he works on embedded systems."
node apps/cli/dist/main.js foundation ./datum-foundation.md --roster ./datum-foundation.roster.json
node apps/cli/dist/main.js search "embedded systems"
node apps/cli/dist/main.js inspect <object-id>
node apps/cli/dist/main.js query '{"version":1,"patterns":[...],"select":[...]}'
node apps/cli/dist/main.js say "Who do I know who works on embedded systems?"
node apps/cli/dist/main.js export ./datum-export.zip
node apps/cli/dist/main.js mcp        # read-only MCP server on stdio
```

`capture --file <path>` reads text from a file; `--no-interpret` stores without model
interpretation. `foundation <file> --roster <roster.json>` bootstraps the owner’s canonical entity
roster before reading the narrative, so the model attaches statements to fixed identities instead of
inventing entities from prose.

## Backup and restore

Two workflows are supported.

**Host-run application** (the default scripts use `DATABASE_URL` from `.env`; backups default to
`$HOME/backups/datum`, outside the source tree):

```bash
scripts/backup.sh
# writes $HOME/backups/datum/datum-<UTC timestamp>/ with datum.dump, artifacts.tar.gz,
# manifest.txt and SHA256SUMS

scripts/restore.sh ~/backups/datum/datum-<UTC timestamp>
# asks for confirmation; restores into DATABASE_URL and ARTIFACT_ROOT

# Isolated restore rehearsal into another database and artifact directory:
scripts/restore.sh ~/backups/datum/datum-<UTC timestamp> \
  postgres://datum:password@127.0.0.1:55432/datum_restore_test \
  /tmp/datum-restore-artifacts
```

**Docker Compose application** (run from the directory that holds `compose.yaml`; same backup
layout, checksums and manifest):

```bash
scripts/backup.sh --compose
scripts/restore.sh ~/backups/datum/datum-<UTC timestamp> --compose
# stops the app, restores the database and artifact volume, starts the app again
```

Always rehearse a restore into an isolated instance. A backup that has never been restored is
unproven. Both modes were rehearsed end to end: a populated stack (captures, an attachment, model
interpretations) was backed up, destroyed together with its volumes, restored, and compared
table by table and byte by byte.

Portable export is separate from physical backup: **Settings → Export** (or the CLI) produces a
versioned ZIP of canonical records, definitions, sources and evidence, and can replace the current
contents on import after explicit confirmation.

`pnpm package:source` creates a source-only archive and refuses to include `.env`, databases,
backups, uploaded artifacts, build output or test output.

## Configuration

All settings are validated at startup; invalid configuration stops the process with a specific
message. The complete list is in `.env.example`.

| Variable                                                                  | Purpose                                                                          |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                            | PostgreSQL connection string. Required.                                          |
| `APP_ORIGIN`                                                              | Public origin for cookies, CSRF origin checks and links.                         |
| `HOST`, `PORT`                                                            | Listen address (default `127.0.0.1:3000`).                                       |
| `DATUM_TIMEZONE`, `DATUM_LOCALE`, `DATUM_CURRENCY`                        | First-run owner defaults.                                                        |
| `ARTIFACT_ROOT`                                                           | Private directory for uploaded files.                                            |
| `DATUM_AI_*`, `DATUM_EMBEDDING_MODEL`                                     | Optional OpenAI-compatible model endpoint.                                       |
| `DATUM_QUERY_TIMEOUT_MS`, `DATUM_QUERY_MAX_ROWS`, `DATUM_GRAPH_MAX_NODES` | Query and graph budgets.                                                         |
| `DATUM_MAX_REQUEST_BYTES`                                                 | JSON request limit; uploads have a separate multipart limit.                     |
| `COOKIE_SECURE`                                                           | Force `Secure` session cookies; defaults to on for HTTPS origins.                |
| `AUTO_MIGRATE`                                                            | Apply pending migrations at startup; compose uses explicit `migrate.js` instead. |
| `LOG_LEVEL`                                                               | Pino log level.                                                                  |

First-run setup creates one owner account and one owner entity. Datum is intentionally single-owner;
there are no shared workspaces, invitations or per-record ACLs.

## Security model

- The browser session is an HttpOnly, SameSite=Strict cookie. Unsafe requests require a matching
  `Origin`. Login is rate-limited.
- API tokens are stored as SHA-256 hashes, scoped to `read` and/or `propose`, and can be revoked.
  Password changes revoke every other session and all tokens.
- All SQL is parameterized through Kysely or `sql` templates. The query compiler exposes no raw SQL
  from clients.
- Uploads are limited and content-addressed; downloads are authenticated, marked `no-store`, and
  path-checked inside `ARTIFACT_ROOT`.
- The app binds to loopback by default. The compose file has no database port publication.
- Settings reports whether the configured model endpoint is loopback, a network address or
  unverified. A non-loopback endpoint receives captured text; Datum does not call it private.
- Browser drafts expire after two weeks and are erased on sign-out. Saved sources remain canonical.
- The read-only MCP server uses a normal read-scoped token and exposes no write, proposal or deletion
  tool.
- There is no telemetry. Logs stay on the host; secrets are not logged.

## Project layout

```text
apps/
  server/        Fastify composition root, auth, routes, export/import, jobs
  web/           React SPA (TanStack Router/Query, Tailwind, d3-force graph)
  cli/           bundled SDK client and read-only MCP server
packages/
  contracts/     Zod schemas, DTOs, IDs, temporal and query AST types
  kernel/        pure semantics: decimals, units, ontology rules, conflicts, evidence
  ontology/      the 73-definition core vocabulary and seed validation
  database/      Kysely schema types, migrations, catalog loading, settings
  query/         semantic query compiler, search, graph, timelines, projections
  application/   capture, commands, identity, deletion, finance, commitments, detail views
  intelligence/  provider adapter, extraction/review/integration, embeddings, conversation, portrait
  sdk/           typed HTTP client used by the CLI and browser
tests/
  unit/          pure invariants and property-based tests
  integration/   real PostgreSQL scenarios, API, import/export, embeddings
  e2e/           Playwright browser workflows
docs/            product/architecture handbook and decision register
```

Key implementation documents:

- [`docs/README.md`](docs/README.md) — handbook index and implementation status
- [`docs/01-architecture/system.md`](docs/01-architecture/system.md) — boundaries and data flow
- [`docs/03-data/postgresql.md`](docs/03-data/postgresql.md) — physical model
- [`docs/04-query/query-contract.md`](docs/04-query/query-contract.md) — query AST
- [`docs/07-engineering/operations.md`](docs/07-engineering/operations.md) — deployment and recovery
- [`docs/09-decisions/decisions.md`](docs/09-decisions/decisions.md) — what was decided and why
- [`docs/08-delivery/release-report.md`](docs/08-delivery/release-report.md) — what shipped, defects
  corrected, verification evidence and remaining limits

## Verification

The repository was verified with:

- strict TypeScript typecheck across all packages, apps and tests;
- Biome lint/format;
- 156 unit and PostgreSQL integration tests, including durable job retry/cancel/recovery, temporal
  corrections, evidence lineage, aggregate multiplicity, finance arithmetic, merge/unmerge/split,
  relation revisions, deletion cascades, idempotency, archive tampering, embedding ranking, narrative
  segmentation, contextual identity reuse, interrupted foundation reading, owner-intention projections,
  whole-word label grounding, brief/resurfacing, calendar rendering, provenance and dossiers;
- 27 Playwright workflows covering setup, fire-and-forget capture, attachments, contextual capture,
  inline clarification, automatic integration, interpretation failure and retry, automatic long-capture
  routing, a long narrative through Foundation, unified search and inspector, graph, timeline, manual
  entity/relation creation, payment recording, task completion, saved perspectives, vocabulary
  create/revise, read-only conversation, token issuance, the daily brief, a dossier and provenance
  walk, a calendar feed link, phone layout, accessible navigation, a transient session failure,
  serious/critical axe checks and sign-out;
- production Docker build and container startup, migration, first-run setup and static asset serving;
- backup → restore into an isolated database and artifact directory, with checksum verification and
  pre-restore archive validation;
- CLI capture/search/query against the running API using a scoped token.

## Known limits

- Single owner, single deployment. No multi-tenant access control.
- Semantic search uses an exact cosine scan computed in PostgreSQL over `real[]` vectors; there is no
  approximate-nearest-neighbour index. This is appropriate for a personal corpus, not for millions
  of embeddings. Vectors are not sent to the application for every query.
- AI features require an external OpenAI-compatible model process; Datum does not bundle weights.
  Extraction quality depends on that model. Deterministic validation still gates integration.
- Foundation reading is bounded by a configurable maximum section count. A narrative above it is
  preserved and must be split into related narratives. Completed sections survive cancellation, model
  failure and restart; the durable job resumes automatically, and re-reading is review-only.
- Live extraction quality depends on the configured model. `pnpm eval:life` measures a synthetic
  life; the release report records the result actually obtained. The original source, section
  boundaries, evidence and safe-subset policy are verified independently.
- Explicit background work is durable in PostgreSQL. Search indexing is refreshed immediately after a
  committed write; a failed refresh marks the derived index dirty and Settings can rebuild it.
- Attachments are stored as files under `ARTIFACT_ROOT` and rely on host disk permissions/encryption
  for at-rest confidentiality.
- The direct relation editor handles one participant per role. Relations with multi-valued roles are
  revised through the SDK/API so every participant is preserved explicitly; the UI states this.
- Saved views store a fixed semantic AST. Typed saved-view parameters and in-screen continuation are
  not exposed; API/SDK query cursors remain available.
- The Brief and resurfacing list are deterministic heuristics over existing summaries, not an
  importance model. Opening a source records local reading state only; it is not exported and does
  not change canonical knowledge.
- The calendar feed is read-only and has no attendee or write-back integration. Its URL is a
  calendar-only credential and should be treated as a secret; rotate or revoke it in Settings.
- The UI is tested in Chromium at desktop and responsive widths, with automated axe checks for
  serious/critical WCAG A/AA issues and keyboard focus handling. A full screen-reader certification
  and cross-browser matrix are not claimed.
- MCP is read-only and stdio-only. The HTTP API, typed SDK, CLI and MCP share the same capabilities;
  there is no write or proposal tool over MCP.

## License

Private project. No license has been granted for redistribution. The package manifests are marked
`UNLICENSED`.
