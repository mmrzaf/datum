# Acceptance criteria and verification status

Architecture success is demonstrated by behavior, not the number of modules. The tables below record
what is verified by the repository's automated tests or the operational checks performed for this
release. Unchecked items are not claimed as passed.

## Product and semantic acceptance

| Criterion                                                                           | Status                                                    | Evidence                                                                                                                                                                 |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Capture arbitrary text without a schema or model; original survives                 | Passed                                                    | Capture tests and E2E; source content/hash durable without AI.                                                                                                           |
| Capture and leave immediately; questions never block the source                     | Passed                                                    | E2E saves a capture, answers a clarification later and verifies the source survives a model failure.                                                                     |
| Ask one consequential question; answer as a contextual observation                  | Passed                                                    | Clarification persistence/answer E2E and integration tests; answers create a new threaded source, not a rewrite.                                                         |
| Auto-apply the safe portion of a mixed capture                                      | Passed                                                    | Split/integration test applies an owner-stated claim, keeps unresolved material pending and records applied counts.                                                      |
| Continue a thought or capture in the context of an existing object                  | Passed                                                    | Capture request stores `threadId`/`contextObjectIds`; prompt and E2E verify both.                                                                                        |
| Establish years of context from one long narrative                                  | Passed with deterministic provider; live model unverified | Foundation integration test segments a multi-section narrative, preserves the original and exercises a browser run.                                                      |
| Reuse recurring identities without merging lookalikes by name                       | Passed within narrative scope                             | Reuse requires a valid reference quote plus corroborating context; conflicting employer context keeps two Daniels separate; out-of-scope UUIDs are discarded.            |
| Preserve history: old relationships/intentions/obligations are not made current     | Passed                                                    | Prompt rules plus validity/modality assertions; tests assert a past intention stays `intended`, weak-evidence wishes stay for review, and employment keeps a date range. |
| Interrupt, retry and resume large reading without duplicate work                    | Passed                                                    | Durable job lease recovery, failure/cancellation/resume integration tests and idempotent segment/proposal integration.                                                   |
| Re-read a narrative without overwriting accepted knowledge                          | Passed                                                    | Review-only generation; approval links same-source entities and suppresses repeated claims/relations.                                                                    |
| Consolidate ambiguity instead of interviewing                                       | Passed                                                    | Segment questions suppressed; whole-narrative pass creates at most three consolidated questions.                                                                         |
| One coherent instrument; search, inspector, object, graph, time and views connect   | Passed                                                    | Explore inspector, object lens, graph/timeline links and E2E navigation workflows.                                                                                       |
| Extract a mixed brain dump with evidence                                            | Passed for deterministic provider; live model measured    | Extraction integration test with fake provider; `pnpm eval:life` reads 52 synthetic notes through a live model ([baseline](eval-life-baseline.md)).                      |
| Recognize a person across inputs; provisional identities; same-name ambiguity       | Partly verified                                           | Merge/unmerge, homonym distinctness and unresolved-entity review tested; no dedicated homonym browser flow.                                                              |
| Multiple types/roles and n-ary relation with properties/history                     | Passed                                                    | Relation revisions with named roles; object detail and graph tests.                                                                                                      |
| Fact, report, belief, plan, desire, negation, hypothetical                          | Passed at the model/query layer                           | Status/modality/polarity scope tests; UI supports recording them.                                                                                                        |
| Preserve contradictions and flag conflicts                                          | Passed                                                    | Conflict policy unit tests and review endpoint.                                                                                                                          |
| Distinguish world history from recorded knowledge history                           | Passed                                                    | Temporal integration test returns different employers at the same valid date under different knowledge snapshots.                                                        |
| Preserve unknown/approximate times and incomplete amounts                           | Passed                                                    | Validity scope tests and incomplete-obligation tests.                                                                                                                    |
| Add a concept without a code change; revise meaning                                 | Passed                                                    | Ontology create/revise E2E and definition revisions.                                                                                                                     |
| Trace claims to source revision/span                                                | Passed                                                    | Evidence code-point offsets and unsupported-quote rejection tests.                                                                                                       |
| Link personal experience to external knowledge without claiming hypotheses as facts | Passed at the data layer                                  | Explicit assertion dimensions; no automatic truth promotion.                                                                                                             |
| See due work, decisions and quiet items without a model                             | Passed                                                    | Brief/resurfacing integration and browser tests; deterministic summaries and fixed age thresholds.                                                                       |
| Explain one claim through revisions, evidence and disagreement                      | Passed                                                    | Provenance integration and browser tests; revision qualifiers, exact evidence and competing claims.                                                                      |
| Use one identity's operational context                                              | Passed                                                    | Dossier integration and browser tests; open promises, obligations, related tasks and recent sources.                                                                     |
| Subscribe to due work without granting write or general read access                 | Passed                                                    | Calendar-only token isolation, ICS integration and browser tests; revoked/rotated tokens and invalid-token rejection.                                                    |

## Query, graph and retrieval acceptance

| Criterion                                                                                | Status                  | Evidence                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| One query contract for UI, SDK and conversation                                          | Passed                  | Shared AST/schema; server, SDK and conversation use the same query service.                                                                         |
| Exact selection, joins, filters, subtype inclusion, temporal/epistemic scope, pagination | Passed                  | Query integration tests, distinct binding sets, aggregate multiplicity and cursor fixes.                                                            |
| Exact outstanding obligations with incompleteness/currency handling                      | Passed                  | Finance integration tests, including multi-currency and unknown principal.                                                                          |
| Lexical/semantic discovery plus exact filtering                                          | Passed                  | FTS/trigram search tests, embedding ranking and shared-snapshot candidate lookup.                                                                   |
| Bounded role-aware traversal with cycle safety and no invented pairwise edges            | Passed                  | Graph integration test asserts relation hubs, bounds and edge/node consistency.                                                                     |
| Graph, table, timeline and object views over the same records                            | Passed                  | E2E graph/timeline/object plus saved views.                                                                                                         |
| The conversation discovers catalog, queries and explains with evidence; no arbitrary SQL | Implemented and bounded | Bounded tool loop; writes only through the validated note/finding path for write-scoped sessions (ADR-047); answer quality remains model-dependent. |

## Reliability and engineering acceptance

| Criterion                                                             | Status | Evidence                                                                                                            |
| --------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| Idempotency, full rollback, concurrent revision conflict              | Passed | Idempotent capture replay and command tests; transaction rollback on evidence failure.                              |
| Recover an incorrect merge; preserve later references                 | Passed | Merge/unmerge test restores labels and mapping.                                                                     |
| Model/index failure leaves durable source and exact queries           | Passed | Bounded job retries then a visible failed attempt; source remains; semantic search warns without a model.           |
| Constraints enforce valid references and typed representation         | Passed | Foreign keys, checks and typed value parsing; integration coverage.                                                 |
| Auth/permissions protect API, artifacts and tokens; budgets enforced  | Passed | API tests: origin rejection, token write denial, password rotation; query/graph budgets.                            |
| Export/import preserves IDs and meaning; backup restores in isolation | Passed | Archive round-trip and tamper rejection; physical backup restored into an isolated database and artifact directory. |
| Deletion handles dependencies and derived data                        | Passed | Deletion preview/cascade test and change-item cleanup.                                                              |
| Strict TS, lint, integration, accessibility and critical E2E pass     | Passed | `pnpm typecheck`, zero-warning `pnpm lint`, 133 tests, 23 E2E workflows including axe, `pnpm build`.                |
| Private operation without mandatory cloud/paid service                | Passed | Compose with PostgreSQL and optional model; endpoint location is reported truthfully; no external service required. |

## Not verified or deliberately deferred

- A general live-model accuracy claim. One real model was evaluated on a synthetic corpus; results
  and failures are recorded in the release report. The quality of answers and multi-year Foundation
  quality remain model-dependent.
- A formal screen-reader certification and cross-browser matrix. Automated axe checks cover serious
  and critical WCAG A/AA issues on the main surfaces.
- Homonym-heavy identity disambiguation through the UI, and merge/split browser flows (backend paths
  are tested; Foundation conflict logic has integration coverage).
- Multi-year performance/ANN benchmarks; exact-cosine search is bounded.
- Fault injection during commit, power-loss durability beyond PostgreSQL guarantees.
- MCP is read-only and stdio-only; email, calendar and external importers are not implemented.

## Release gate

The release gate is: durable capture and processing, validated semantic integration, evidence
rejection, correction/history, exact queries with lineage, finance/commitment summaries,
graph/timeline, saved views, Foundation long-narrative ingestion and automatic resume, auth and
tokens, portable export/import, source-only packaging, Docker and host startup, and a rehearsed
backup restore. All have automated or operational evidence above. The product is usable for personal
data now; the unchecked items bound the claims that should be made about live-model accuracy,
accessibility certification and internet-scale retrieval.
