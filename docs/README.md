# Datum — project handbook

**Baseline:** v1.0 · 2026-12-05  
**Status:** implemented application plus the design handbook that explains it. The root
[`README.md`](../README.md) is the operational guide (setup, deployment, backup, CLI, limits). This
handbook records the product intent, semantic model and engineering decisions behind the code.

Datum is a private, self-hosted personal information system. Its purpose is to let its owner capture information effortlessly, give it meaningful structure, and use it reliably across a lifetime. It is not an autonomous assistant. It is a tool for personal intelligence.

> Capture without restriction. Structure without losing meaning. Use information without being limited by how it was originally captured.

## Implementation status

The repository contains a tested implementation of the baseline below:

- Fastify API, React SPA, CLI, shared SDK and read-only MCP; PostgreSQL 18 canonical store; 73-definition core
  ontology; runtime definitions with immutable revisions.
- Durable and threaded capture with attachments and object context, portable clarifications,
  deterministic evidence validation, safe-subset model integration, decisions, and
  one lasting, non-autonomous conversation that remembers what the owner tells it, reads with
  bounded tools and, for the owner only, settles pending findings; a portrait of the owner in their
  own words. Explicit background work runs on a leased PostgreSQL job
  queue with bounded retries and restart recovery.
- Foundation personal bootstrap: one preserved long narrative, document brief, whole-document map
  and summaries in every section, bounded resumable section reading, contextual identity reuse
  across the narrative, a review-only whole-document synthesis pass for cross-section relations,
  consolidated review and review-only re-reading. A long ordinary capture is routed into the same
  connected reader automatically.
- Writing from knowledge: a Settings workspace that builds one bounded owner dossier from accepted
  entities, relations, facts, sources and Foundation narratives, then asks the configured model for
  a Markdown article. The article is not canonical unless saved as an uninterpreted source. The same
  dossier is a read-only conversation and MCP tool.
- Commands for entities, claims, relations, properties, payments, commitments, tasks, revisions,
  merge/unmerge/split, deletion and idempotent retries.
- Semantic query compiler, search, graph traversal, timelines, finance/commitment summaries, saved
  views, row-level assertion lineage and portable ZIP export/import. Lexical and semantic candidate
  discovery share the execution snapshot.
- Deterministic Brief and resurfacing, a read-only ICS calendar feed, entity dossiers and a
  revision/evidence provenance walk. These read existing canonical summaries and never widen the
  write surface.
- A read-only MCP server over the same SDK/HTTP capabilities, with no capture, proposal, ontology or
  deletion tools.
- Numbered forward-only migrations from the first released schema; GitHub Actions CI, tag-triggered GHCR
  releases with offline image archives, production Docker packaging, source-only packaging, and host
  backup/restore scripts exercised against an isolated database.

The actual technology choices differ from some early proposals in this handbook: the web app is a
static React SPA served by Fastify (not TanStack Start SSR), graph exploration uses d3-force (not
Sigma.js), and semantic vectors are compared exactly inside PostgreSQL over `real[]` (no pgvector).
The decision register records the final choices. Known limits are listed in the root README.

## Start here

| Area         | Documents                                                                                                                                                                                                                                                                                                                                                    | Why read it                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Product      | [Vision and scope](00-product/vision.md), [Experience and requirements](00-product/requirements.md)                                                                                                                                                                                                                                                          | Understand the problem and the non-negotiables.                              |
| Architecture | [System architecture](01-architecture/system.md), [Stack and repository](01-architecture/stack-and-repository.md)                                                                                                                                                                                                                                            | Understand component boundaries and the TypeScript implementation direction. |
| Semantics    | [Meta-model](02-semantic-model/meta-model.md), [Ontology](02-semantic-model/ontology.md), [Identity and values](02-semantic-model/identity-and-values.md), [Relations and assertions](02-semantic-model/relations-and-assertions.md), [Time, evidence and change](02-semantic-model/time-and-provenance.md), [Domain modeling](02-semantic-model/domains.md) | Learn what data means, independent of storage or AI.                         |
| Data         | [PostgreSQL model](03-data/postgresql.md), [Commands and integration](03-data/commands.md), [Persistence lifecycle](03-data/lifecycle.md)                                                                                                                                                                                                                    | Know how information is stored, changed, recovered and removed.              |
| Queries      | [Query engine](04-query/engine.md), [Query contract](04-query/query-contract.md), [Graph](04-query/graph.md), [Search and retrieval](04-query/retrieval.md)                                                                                                                                                                                                  | Learn how humans, software and models access the same information.           |
| Intelligence | [Capture and interpretation](05-intelligence/interpretation.md), [AI and agent interface](05-intelligence/agent-interface.md)                                                                                                                                                                                                                                | Understand model responsibilities, tool use and safeguards.                  |
| Application  | [UX](06-application/ux.md), [API and projections](06-application/api-and-views.md)                                                                                                                                                                                                                                                                           | Understand practical workflows and how to expose the kernel.                 |
| Engineering  | [Code standards](07-engineering/code-quality.md), [Reliability and security](07-engineering/reliability.md), [Testing](07-engineering/testing.md), [Deployment and operations](07-engineering/operations.md)                                                                                                                                                 | Make the system dependable, maintainable and private.                        |
| Delivery     | [Release report](08-delivery/release-report.md), [Acceptance](08-delivery/acceptance.md), [Synthetic life baseline](08-delivery/eval-life-baseline.md), [Roadmap](08-delivery/roadmap.md)                                                                                                                                                                    | See what shipped, how it was verified and what remains.                      |
| Contributing | [Contributing guide](../CONTRIBUTING.md), [Security policy](../SECURITY.md)                                                                                                                                                                                                                                                                                  | Set up, verify and submit changes safely.                                    |
| Decisions    | [Decision register](09-decisions/decisions.md), [Open questions](09-decisions/open-questions.md)                                                                                                                                                                                                                                                             | Keep track of commitments, proposals and unresolved details.                 |
| Reference    | [Worked scenarios](appendices/scenarios.md), [Glossary](appendices/glossary.md), [Prior art and reading](appendices/references.md)                                                                                                                                                                                                                           | Concrete examples, vocabulary, historical context.                           |

## Reading order

Start with the root README for operation, then read the vision, system architecture, meta-model,
ontology, relation/assertion and temporal documents. PostgreSQL, commands and query contracts describe
the implemented semantics. The release report and acceptance document record current verification; the roadmap is retained as
historical planning only.

## How to interpret this handbook

- **Baseline:** agreed product direction or architectural invariant. The baseline is now implemented
  unless the decision register marks a proposal as superseded.
- **Proposed:** an engineering recommendation from the design phase. The decision register records
  which proposals were adopted, changed or deferred.
- **Open:** a question that remains genuinely unresolved. Do not silently turn it into a requirement.
- Code, SQL, JSON and YAML examples are explanatory unless they match the exported contracts. The
  authoritative definitions live in `packages/contracts`, `packages/database/src/migrations` and the
  tests.
- The decision register resolves inconsistencies from earlier brainstorming. In particular, six conceptual primitives do not imply six tables; propositions are addressable semantic content, not a seventh independent top-level primitive. A relation record is not proof of truth. No separate graph database is required initially.
- Dependency versions are pinned in `pnpm-lock.yaml`; the stack document records the versions used by the implementation.

## Maintaining the docs

Keep semantic meaning in `02-semantic-model/`, contracts in their owning documents, physical persistence in `03-data/`, and decisions in `09-decisions/`. Do not duplicate specifications across modules. When a contract changes, update its owning document, dependent examples and relevant acceptance tests together. Record consequential changes as an ADR. Keep speculative ideas out of the baseline until they have an explicit decision.

This handbook consolidates the project's discovery and architecture discussions into a coherent starting point; it is deliberately not a substitute for testing the model with real data.
