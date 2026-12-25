# PostgreSQL canonical model

**Status: implemented.** PostgreSQL 18 is the one authoritative structured store. The actual
migrations live in `packages/database/src/migrations`; the Kysely table types are in
`packages/database/src/schema.ts`. This document describes the implemented model, not an aspirational
schema.

## Tables

| Table / family                                                   | Responsibility                                                             | Important constraints                                                                                                                                          |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `objects`                                                        | Registry of independently addressable objects                              | UUID PK; kind check; `UNIQUE (id, kind)`                                                                                                                       |
| `entities`                                                       | Entity identity                                                            | Composite FK to `objects` with kind `entity`                                                                                                                   |
| `definitions`, `definition_revisions`                            | Stable ontology key and immutable revisions                                | Key unique; revision unique; current pointer to a revision of the same definition (deferred FK)                                                                |
| `relations`, `relation_revisions`, `relation_participants`       | Identifiable role-based relations and history                              | Definition revision pair FK; participant XOR object/value; role+ordinal unique; current pointer FK                                                             |
| `propositions`                                                   | Immutable normalized claim content                                         | Kind shape check; content hash unique; definition pair FK; object references valid                                                                             |
| `assertions`, `assertion_revisions`                              | Stable claim identity and immutable epistemic revisions                    | Current revision pointer (deferred FK); status/modality/polarity/validity checks                                                                               |
| `assertion_contexts`                                             | Perspective/context links                                                  | FK revision and object                                                                                                                                         |
| `capture_threads`, `sources`, `source_revisions`, `artifacts`    | Original input, continuations, context objects and content-addressed files | Thread ownership; source current-revision FK; indexed context-object array; local `last_opened_at` for resurfacing; artifact bytes deduplicated by storage key |
| `evidence`                                                       | Source revision and span supporting an assertion revision                  | FK both; offsets either both null or both present with `end > start`                                                                                           |
| `identity_aliases`, `identity_mappings`, `identity_distinctions` | Names, reversible merges, pairs the owner called different                 | No unique-name assumption; one active mapping per source entity                                                                                                |
| `changesets`, `change_items`                                     | Commit ledger, idempotency, sequence and history                           | Unique `(actor, idempotency_key)`; serialized sequence                                                                                                         |
| `conversation_messages`                                          | What the owner and Datum said to each other                                | One order; a reply belongs to one message; deleting a note deletes the message it came from and the reply to it                                                |
| `portrait_lines`, `portrait_evidence`, `portrait_state`          | What Datum understands about the owner, never knowledge                    | Every line quotes a source revision; rejected lines are kept so they never return; how far notes were read                                                     |
| `interpretation_attempts`, `proposals`, `clarifications`         | Extraction lifecycle, review and optional questions                        | Source revision, status, proposal lineage, `original_extraction`, `auto_integrated`; clarification status/answer source                                        |
| `ingestion_runs`, `ingestion_segments`, `ingestion_run_entities` | Long-narrative reading, checkpoints and per-run identity registry          | One source revision per generation; unique run/segment ordinal; segment attempt/proposal lineage; run/entity uniqueness                                        |
| `jobs`                                                           | Durable execution of explicitly requested work                             | Unique dedupe key; status/lease check; claim index; bounded attempts                                                                                           |
| `saved_queries`                                                  | Query AST and presentation                                                 | Versioned JSON AST                                                                                                                                             |
| `search_documents`, `embeddings`, `index_state`                  | Rebuildable retrieval                                                      | Object/source ownership, content hash, model/dimension metadata                                                                                                |
| `derivations`, `derivation_premises`, `understanding_state`      | What Datum worked out, the claim revisions it rests on, progress           | Premises are assertion revisions only; one row per conclusion; rebuilt, never archived                                                                         |
| `users`, `sessions`, `api_tokens`, `app_settings`                | Single-owner authentication and settings                                   | Password/session/token hashes; token scopes and revocation                                                                                                     |

There is no `proposition_participants` or `assertion_dependencies` table: a claim never depends on
another claim. Only derivations, which are not claims, record what they rest on. Relation role bindings live
in `relation_participants`; a property proposition points at a typed `values` row. The object registry
is universal but each specialized table is constrained to its registered kind.

## Typed values

`values` stores a validated JSONB payload plus indexed columns: `text_value`, `boolean_value`,
`numeric_value`, `currency`, `unit`, `date_value`, `instant_value`, `reference_id`, `precision` and
`approximate`. Exact decimals use PostgreSQL `numeric` and cross the JS boundary as strings. Partial
dates store the start of their implied range in `date_value` while the payload preserves the original
precision; the database now checks that precision matches the payload. Instants must include a real
calendar date and an offset, and are canonicalized to UTC for hashing/storage.

Money and rates require a three-letter currency. Quantities require a unit. Property definitions
require unit identity for new claims; compatible-but-different units are rejected rather than silently
stored with the wrong magnitude. Range values validate their declared kind and ordering; date ranges
store their lower start in `date_value`.

## Revision and snapshot design

Assertions and relations have stable identity plus immutable revisions. A current-revision pointer is
protected by a deferred FK; changing it appends a revision rather than rewriting history. A
`changesets.committed_seq` allocated under a transaction-scoped advisory lock defines the knowledge
order. Queries pin that sequence and use a `REPEATABLE READ, READ ONLY` transaction for catalog, rows,
labels and evidence.

Valid time is stored on assertion revisions as normalized inclusive dates plus the original partial
dates and precision. Transaction time is `changesets.committed_at`/`committed_seq`. These are distinct:
a correction changes the revision visible at a later cutoff, while an interval changes when the claim
applies in the represented world.

## Indexing

- B-tree on definition, subject/kind/proposition, relation participants (object and role), assertion
  revisions (assertion, status/modality), validity dates, changesets sequence and idempotency keys.
- GIN trigram on aliases and search title/body; GIN `tsvector` on search documents.
- Partial indexes for current-revision and active-mapping lookups.
- Embeddings are `real[]` with model and dimension metadata. The immutable `datum_cosine(a,b)` SQL
  function computes exact cosine; PostgreSQL orders the bounded result and only top scores cross into
  the application. No pgvector or approximate index is required at personal scale.

Query plans are bounded by statement timeout, row limits, candidate caps and graph budgets. Do not
add a second authoritative database for graph or search.

## Transactions and migrations

Kysely runs numbered, forward-only migrations. `001_initial` is the schema as first released:
tables, constraints, indexes, the `v_object_label` view and the `datum_cosine` function. Every later
change is a new migration that runs on existing data (`002_understanding` onwards), because
installations hold knowledge that must carry forward (ADR-051).

Commands, capture, integration, deletion and import run in one PostgreSQL transaction. Each
foundation section is its own bounded checkpoint: extract outside a transaction, then persist the
proposal and integrate its safe subset atomically. Cancellation or model failure never rolls back an
earlier completed section. Artifact bytes are written before import commit and removed on failure; deletion removes rows first and filesystem
bytes after commit. Filesystem and database guarantees are not assumed to be shared.

Seed definitions have deterministic UUIDs and changeset sequence 0. Upgrades add missing seed keys,
and a core definition the software has changed gains a new revision in a `seed` changeset of its own,
so what was recorded under the earlier revision keeps its meaning. A definition whose latest revision
is the owner's is never revised by an upgrade. Core definitions change only compatibly: a role made
optional, a type accepted, better wording.

See [commands](commands.md), [lifecycle](lifecycle.md), [query engine](../04-query/engine.md) and
[operations](../07-engineering/operations.md).

Foundation runs are one reading of one preserved source revision. Segments store code-point ranges,
content hashes, status, attempt/proposal lineage and summaries; they are the durable checkpoints. A run
stores its stage, provider/model, prompt version, settings, document brief, reconciliation report and
aggregate statistics. `ingestion_run_entities` is scoped to the run and supplies contextual identity
evidence inside that narrative; it is not a second identity model. Re-reading the same source creates
a new generation with a link to the previous run and does not rewrite accepted assertions.

`jobs` stores explicitly requested work, not a general scheduler. A job is inserted with its request,
claimed under a renewable lease, retried with bounded backoff, and recovered after a process restart.
The source or Foundation checkpoint remains the authoritative record; job state only coordinates
execution.
