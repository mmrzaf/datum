# Semantic query engine

**Status: implemented v1.** The authoritative contract is [query-contract.md](query-contract.md).

The query engine is a core intellectual asset of Datum, not a collection of CRUD endpoints. It lets humans, UI, SDKs and local LLMs use a dynamically evolving ontology without knowing physical table layouts. It combines exact structured retrieval, role-aware graph traversal, lexical search, semantic discovery, temporal/epistemic selection and analytics.

## Design

```mermaid
flowchart TD
  V[Visual filters and saved views] --> AST[Versioned semantic AST]
  T[TypeScript SDK] --> AST
  L[LLM tool / SDK] --> AST
  AST --> A[Authorize, validate, resolve catalog and IDs]
  A --> P[Semantic type checking and logical planning]
  P --> S[Parameterized SQL / bounded retrieval]
  S --> R[Structured result, evidence, warnings, cursor]
```

One query contract, multiple interfaces. Start with JSON AST and a straightforward builder; do not design a textual query language first. The fluent TypeScript SDK and visual filters compile into the same validated representation. GraphQL, REST and MCP may expose the engine, but none substitutes for its semantics. The query compiler should know the ontology, not require hard-coded endpoints for people, invoices or tasks.

## Responsibilities and separation

| Component           | Responsibility                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------- |
| AST parser          | Runtime validation, supported version, shape and limits                                       |
| Catalog resolver    | Stable definition IDs/revisions, aliases, subtypes, roles and properties                      |
| Identity resolver   | Resolve explicit IDs and context symbols; ambiguous names produce diagnostics                 |
| Semantic checker    | Type-check operands, units, variables, paths, polarity and operators                          |
| Scope resolver      | Pin authorization, valid time, knowledge cutoff, accepted/other claims and scenario           |
| Planner             | Build logical operations, choose supported exact and discovery stages, reject unbounded plans |
| PostgreSQL compiler | Generate parameterized SQL with controlled identifiers and operators                          |
| Executor            | Read-only transaction, statement timeout, budgets, cancellation, pagination                   |
| Result assembler    | Typed rows, graph paths, aggregates, evidence, freshness and completeness                     |

PostgreSQL owns physical optimization. Do not write a second general-purpose database optimizer. The compiler adds semantic meaning, resolves runtime catalog information, and selects bounded execution strategies. Exact operations use one SQL query in one repeatable-read transaction. Lexical and semantic candidate discovery run inside that same snapshot; only the query embedding request happens before the transaction opens. Completeness for a search-filtered query is `partial` by construction. Graph and timeline are separate bounded projections, not query AST operations.

## Core operations and semantics

Implemented AST operations: `patterns` (entity, relation, property), `where` (`and`, `or`, `not`, `compare`, `text`, `exists`), `select` (object, label, types, property, role), `aggregates`, `groupBy`, `orderBy`, `distinct`, `limit`, `cursor`, `scope` and `search`. There is no `traverse`, `expand`, `explain`, optional match, anti-match or path operation in the AST; graph traversal and timelines have their own bounded request contracts. Generic relation patterns bind role terms to object identities or literals; property tests use typed comparisons. Subtype inclusion means descendants and must be explicit. Relation matching filters through the selected assertion scope and never treats raw relation structure as truth.

Explicitly distinguish existential match, optional match, anti-match/no known match and explicit negation. The AST implements existential patterns and `not` expressions; it does not implement optional match, anti-match pattern operators or path operations. A projected row is one distinct binding of the variables the result actually uses. Joins that only constrain a match, or bind an unprojected relation, do not multiply a projected entity or an aggregate. `distinct: false` opts into bag semantics. Aggregates operate over that binding set; money, rates and quantities are rejected for generic arithmetic so currency or unit context is never silently lost.

### Temporal and epistemic scope

Every query resolves `validAt`/interval, `knownAt`/logical revision cutoff, modality and assertion policy, and applies them to all relevant branches. “Now” is captured once. Default current-world view selects supported accepted actual claims and flags conflicts; explicit scope enables reported claims, intentions, beliefs and hypothetical data. For tasks and plans use the appropriate intent/obligation profile rather than assuming all information is actual-world fact. Do not silently include hypothetical employment in an actual contacts query. Unknown boundaries and uncertain states are either included with explicit uncertainty or excluded with warnings according to documented policy.

For exact queries use consistent transaction snapshot and logical cutoff. Pagination requires deterministic stable ordering with tie-breaker, and a cursor tied to query fingerprint, owner and scope. If a historical projection/index cannot support the cutoff, do not pretend it can: fall back to canonical query where possible or surface freshness/coverage limitations. See [PostgreSQL](../03-data/postgresql.md).

## Query result contract

The engine returns structured results, not raw database rows. Include stable IDs, typed values, evidence references, query/snapshot metadata, pagination and diagnostics. Distinguish completeness within the recorded dataset and scope from completeness about the real world (which cannot be guaranteed). Semantic top-k retrieval is ranked discovery, not exhaustive recall. A truncated traversal or excluded incomplete record must be disclosed. For exact arithmetic return machine-readable decimals and currency/units, not model-formatted numbers.

Each result row carries `lineage`: the visible assertions that contributed to it, grouped by pattern or projection. `evidence` contains only those assertions' evidence, so an unrelated claim about the same person is never presented as support for a result. Lineage for filters is deliberately not attributed to a projected claim; filters constrain selection, they do not prove it.

There is no model-facing explain or SQL-plan endpoint. Result metadata reports resolved scope, catalog hash, cursor, completeness and warnings. Developers can inspect SQL plans with PostgreSQL tooling in a controlled environment. Evidence excerpts are returned compactly; full source text is fetched through object detail.

## Guardrails

Authenticate every request; bind `$me` and owner scope server-side. Validate user/model queries against the same contracts. Explicit allowlist of operators and safe identifier resolution; no raw SQL fragments or untrusted JSON paths. Read-only execution transactions, statement timeout, cancellation, bounded joins, traversal depth, returned rows/bytes, complexity and concurrent request budgets. Use a least-privilege database role in deployment; migration and application roles can be separated by the operator. Reject unsupported queries with structured errors that help repair them. Use parameterized SQL values. Prevent expensive exact aggregates from masquerading as cheap top-k search. Return a continuation or narrowed-query suggestion when a budget is exhausted.

## Saved queries and extension

A saved view stores the AST and presentation only; there are no typed parameters or stored catalog binding in v1. It executes through the same query service, including pagination, lineage and evidence. Historical scope is carried in the AST; ontology interpretation uses the cursor/catalog snapshot. A new approved definition is discoverable and queryable through generic operations. Financial summaries are deterministic application projections, not model-registered operators.

## Examples of high-value queries

- People met in last two years with relevant technical experience, excluding explicit decisions not to collaborate.
- Unpaid obligations due in a period, grouped by currency, with incomplete/conflicting records counted.
- Projects blocked by commitments or external dependencies, with evidence paths.
- What was known about an idea at the time of a decision versus today.
- Similar old ideas and supporting knowledge, ranked by semantic relevance but connected by explicit evidence.

See [query contract](query-contract.md), [graph](graph.md), [retrieval](retrieval.md), [AI interface](../05-intelligence/agent-interface.md).
