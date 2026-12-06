# Implementation roadmap

**Status:** phases 0–8 were implemented in the repository. Phase 9 remains an ongoing quality and scale effort. This document is retained as the delivery rationale, not as an outstanding task list.

The product philosophy and architecture are sufficiently settled to begin. Do not repeat the failed schema-driven approach by spending months modeling before anything works. Build a thin, useful vertical slice first, then deepen the system based on real entries and queries. The sequence below is dependency-oriented, not a rigid waterfall or delivery estimate.

## Phase 0 — project foundation

Create a minimal pnpm workspace, strict TypeScript, React SPA + Fastify API, PostgreSQL/Kysely adapter, explicit migrations, shared contracts, formatting/linting and test infrastructure. Compose setup, config validation, initial authentication/private deployment and DB health check. Establish ADRs and invariant tests. Verify library compatibility instead of blindly pinning the proposal. **Exit:** runnable local app, real PostgreSQL test, durable source save, documented setup and restore path.

## Phase 1 — minimal semantic kernel

Implement universal identity, initial typed values, versioned definitions, relations with roles, propositions/assertions and evidence/source references. Core vocabulary only for first examples (person, organization, meeting, employment, idea, commitment). Support multiple classifications, provisional identity and incomplete info. SQL constraints and runtime validation. **Exit:** create/inspect semantically meaningful records without AI, including n-ary relation and attributed claim.

## Phase 2 — reliable mutations and history

Implement changesets, atomic integration, idempotency, revision checks, correction versus world change, validity/recorded time, source evidence, merge mapping and review basics. No full event sourcing. **Exit:** deterministic tests for multi-step changes and historical query, rollback/retry and source preservation.

## Phase 3 — small query engine

Implement versioned AST, catalog resolution, type/property/role match, exact filter, projection, limit, current and simple historical scope, typed result metadata and evidence. Use Kysely/parameterized SQL and budgets. **Exit:** same application query interface returns contacts/commitments/history from fixtures; no domain-specific CRUD maze.

## Phase 4 — first complete vertical slice

Add natural-language Capture, local model extraction adapter, context lookup, candidate changesets, review UI, object page and minimal query/Ask view. Test input:

> I met Daniel today. He works at Bosch. I promised to send him my proposal by Monday.

Then capture “Actually he works at Siemens” and “Sent Daniel the proposal.” Query open commitments and inspect employment, history and evidence. Source persists if model fails. Use deterministic fixture first; then evaluate actual local model. **Exit:** start using Datum with real low-risk information, with manual correction and export/backup available. Do not wait for full ontology editor or graph UI to use it.

## Phase 5 — graph and retrieval

Add contextual graph traversal, evidence-aware expansion, graph interface, FTS/alias search and selective local embeddings. Support hybrid search and bounded graph query; exact query semantics remain canonical. **Exit:** find relevant people/ideas through text, structured and graph retrieval, navigate same object pages, demonstrate bounded behavior and rebuild indexes.

## Phase 6 — LLM query tools and SDK/MCP

Expose catalog search/describe, identity resolve, search, query, inspect, traverse and explain tools via shared contracts; bounded user-initiated reasoning and read-only external access. Add proposal tool under separate permissions. Evaluate AI SDK/TanStack AI adapter with local models. MCP is optional adapter after internal tools are stable. **Exit:** answer cross-domain questions using tools with scope/evidence/completeness, not free-text guessing.

## Phase 7 — ontology evolution and projections

Introduce provisional definitions, ontology editor, compatibility mappings, explicit formalization, migrations and review. Saved queries, dynamic table views, timeline modes, query builder. **Exit:** introduce and revise concepts without physical migration/app redeploy for ordinary runtime definitions; historical information and saved query diagnostics remain meaningful.

## Phase 8 — everyday operational domains

Prioritize real usage: contacts, tasks/commitments, ideas/projects, learning, obligations/finances and decisions. Add strong validation profiles/explicit computation only when required. For financial obligations ensure exact money, allocation, incomplete status and currency groups. Views reuse common store. **Exit:** owner reliably uses Datum instead of scattered tools for chosen workflows.

## Phase 9 — advanced use and polish

Combined semantic/structured/graph queries, bounded inference, richer history, dependency analysis, evidence-grounded synthesis, performance tuning and UX polish. Add only validated needs. Robust migration, backup/export/delete, security and accessibility throughout rather than deferred. **Exit:** confidence in long-term use, measured performance and demonstrated recovery.

## Deliberately deferred

A textual query language, full OWL reasoning, universal ontology, multi-user sharing, generic plugin platform, agent frameworks, autonomous tasks, voice, cloud services, full event sourcing, separate graph/vector/search infrastructure, Kubernetes and complex workflow engines. Some may never be relevant. New components need evidence of increased expressive power, reliability or usability.

## First implementation backlog (completed)

1. Create repo/toolchain, DB config/migrations/testcontainers, app health and capture source API.
2. Define stable IDs, minimal value schemas and core catalog; implement registry, entity/relation/proposition/assertion/source tables with FK constraints.
3. Implement source save + changeset transaction with deterministic sample data, history and evidence.
4. Implement exact query AST slice and inspect object endpoint; add fixture-driven query tests.
5. Build capture/review/object pages; local provider structured extraction and failure handling.
6. Run acceptance scenarios, restore/export test, then enter real data and adjust model before expanding scope.

See [acceptance](acceptance.md) and [scenario corpus](../appendices/scenarios.md).
