# System architecture

**Baseline:** modular monolith, PostgreSQL canonical model, shared command/query interface, pure TypeScript semantic kernel, no autonomous agent.

```mermaid
flowchart TD
  UI[Web: talk, notes, explore, edit] --> App[Application contracts]
  CLI[CLI / SDK] --> App
  AI[Optional model endpoint / bounded conversation] --> App
  App --> C[Command engine]
  App --> Q[Query engine]
  C --> K[Semantic kernel]
  Q --> K
  K --> P[(PostgreSQL canonical store)]
  Q --> I[(Rebuildable retrieval indexes)]
  C --> F[Source artifacts]
  P --> I
```

This is a conceptual responsibility map, not a deployment diagram. The kernel is pure and must not directly access persistence. Application services load state and invoke kernel rules, then use transactional persistence adapters; the query planner reads a controlled semantic catalog and compiles to storage operations. AI clients use the same authorized application services as the UI. No external agent framework is required.

## Layers and dependencies

| Layer                        | Owns                                                                          | Does not own                                                            |
| ---------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Persistence                  | Records, constraints, transactions, migrations, storage representations       | Ontology policy or user-facing truth decisions                          |
| Meta-model                   | Identity, values, relations, assertion semantics, definitions, sources        | Domain-specific exhaustive schema                                       |
| Core ontology                | Common concepts, time, agency, events, state, intention, quantity             | The owner's entire vocabulary                                           |
| Domain and personal ontology | Domain meaning, specializations, constraints, aliases                         | Physical schema for every new concept                                   |
| Semantic kernel              | Invariants, identity, ontology, temporal, epistemic, provenance policies      | Web framework, database driver, LLM calls                               |
| Commands/application         | Use cases, integration, permissions, transactional orchestration              | Arbitrary unvalidated updates                                           |
| Query                        | Semantic validation, planning, traversal, aggregation, result contracts       | An independent database optimizer or unsupported truth inference        |
| Intelligence                 | Context retrieval, extraction, proposed changes, bounded reasoning            | Direct canonical writes, independent goals                              |
| Foundation                   | Durable long-narrative reading, checkpoints and whole-document reconciliation | A separate biography store, global name matching or autonomous activity |
| Interaction/projections      | Capture, conversation, review, views, graph, timeline                         | Duplicated domain truth or business logic                               |

The layers are not separate processes. Most are modules. Treat the application as a coherent product; avoid service boundaries until operational evidence requires them.

## Semantic kernel responsibilities

- Identity: stable IDs, provisional objects, alias/merge resolution, ambiguity and reversible mappings.
- Ontology: versioned definitions, type membership, role and property semantics, constraints and mapping.
- Epistemic: propositions, attributed assertions, contradiction, acceptance, modality, polarity and perspectives.
- Temporal: occurrence, validity, recording and target times; current and historical semantics.
- Provenance: sources, evidence spans, derivations and traceability.
- Integration: changeset semantics, invariants, validation and revisions.
- Inference: explicit supported rules, dependent derived results; initially deliberately limited.

These are logical responsibilities, not necessarily independently extensible “engines.” Do not create plugin interfaces for every one before use warrants them.

## Two central paths

**Write:** UI/AI submits typed command or candidate change set → validate request → resolve identities/definitions → check semantic and operational constraints → atomic integration → revision/change log → refresh derived indexes. Capture source is its own durable operation, so failed extraction never erases input.

**Read:** UI/AI/SDK sends semantic query → authorize and validate AST → resolve catalog/objects → scope time and epistemic selection → plan → compile to parameterized SQL (and controlled retrieval) → execute within budgets → typed result and evidence. No UI, model or external tool invents an alternative authoritative read policy.

**Long narrative:** an explicitly requested Foundation run stores one source revision → builds a bounded document brief → plans heading/paragraph-aware sections with code-point offsets → reads each section with rolling context and a run-scoped identity registry → validates and integrates the safe subset of each section as its own checkpoint → reconciles the whole narrative and consolidates review. The job uses the same command, query and evidence contracts as ordinary capture. It is not an autonomous analysis loop. Completed sections survive cancellation and restart; reprocessing is a new review-only generation.

## Canonical and derived boundaries

Canonical: original inputs and files, object identities, definitions and revisions, propositions, assertions and relation structure, provenance, change sets and identity mappings. Derived: search indexes, embeddings, materialized views, graph adjacency projections, caches, summaries and inference caches. A relation object records an addressable structure, not its acceptance as truth. Operational projections must trace to assertions and explicit policies.

Derived stores must be rebuildable. Never let a vector index, graph rendering library or AI transcript become the only copy of meaningful data. Keep one primary write authority. A file store holds original artifact bytes, referenced transactionally through metadata and a staging/reconciliation protocol.

## Dependency direction

Pure semantic rules depend only on contracts and value types. Infrastructure implements necessary ports and adapters; app services compose them. The web framework is an entry point and composition root. External tools, the CLI/SDK and UI consume app/query interfaces. MCP is a read-only optional transport over the same application interface, not part of the canonical data path. Database rows are not public API contracts. LLM provider types do not leak into semantic models. The runtime ontology is data, not a TypeScript compile-time type universe.

## Scale and deployment

Begin as a single application process with a PostgreSQL service, optional model endpoint and persistent volume for artifacts. Explicit background work is coordinated by leased rows in PostgreSQL, so a restart does not lose a requested interpretation or narrative reading. No Kubernetes, Redis, message broker, separate vector or graph service is required. PostgreSQL handles SQL planning, recursive traversal, exact search, transactions and job coordination. Add specialized indexes or components only after measurement, without moving the canonical source of truth.

See [stack](stack-and-repository.md), [storage](../03-data/postgresql.md), [queries](../04-query/engine.md) and [decisions](../09-decisions/decisions.md).
