# Retrieval, search and embeddings

Datum is not traditional document RAG. Retrieval is a complement to the canonical semantic model, not its substitute. Exact operations and discovery must remain distinguishable.

| Method             | Best for                                               | Implementation direction                                     |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------------ |
| Structured query   | Known IDs, types, dates, numeric conditions, relations | Semantic AST compiled to SQL                                 |
| Lexical search     | Exact words, names, aliases, source fragments          | PostgreSQL FTS + `pg_trgm`, exact identifier lookup          |
| Semantic retrieval | Concepts, related thoughts, paraphrases                | Local embedding model, `real[]` + exact cosine in PostgreSQL |
| Graph traversal    | Related people, projects, ideas, evidence paths        | Role-aware SQL traversal                                     |
| Temporal retrieval | Current versus historical states and knowledge         | Canonical bitemporal filters                                 |

## Search documents

Index a stable source fragment, entity description, concept definition, selected proposition representation or longer thought. Preserve origin IDs/revision, text version/hash, language and authorization scope. Raw capture remains searchable even if extraction fails. Index concise semantic representations where they help discovery; do not embed every row, numeric value or arbitrary confidential excerpt. Generated descriptions are derived and marked as such.

FTS tokenization/language settings should support the owner's actual languages and exact identifiers; use explicit normalized alias search for names. Test mixed-language input, spelling variations and duplicate names. A search result indicates matched field/source, type, evidence and rank.

## Embedding lifecycle

Record provider/model ID and version/config, dimensions, content hash, source ID/revision, created time and generation. Do not compare vectors from incompatible models. Begin with exact similarity search and measure; add HNSW or other ANN indexes only when performance requires it. Evaluate recall, especially with filtered queries; ANN may omit qualifying results. Rebuild new generation when model changes, preserve old active generation until replacement is usable. Deletion invalidates all relevant embeddings. Local inference by default; no external embedding API required.

## Hybrid retrieval

A typical user-initiated discovery query resolves scope and relevant ontology, finds exact/lexical/semantic candidates, merges rankings with an explicit method (e.g. reciprocal rank fusion), applies exact filters and optionally expands relevant graph neighborhoods. In the semantic-query service, the query embedding is computed before the transaction; lexical and semantic candidate lookup then run inside the same repeatable-read snapshot as the exact query, so a concurrent commit cannot move the candidate set away from the result set. If candidates are capped, label the coverage limitation; do not claim exhaustive recall. For exact counts or due-date queries, use canonical SQL, not semantic top-k. Similarity is a ranking signal, not confidence in truth or evidence of equivalence.

## Context construction for AI

Retrieve only what is needed: relevant definitions and revisions, candidate identities, compact accepted/disputed assertions, recent contextual sources and exact evidence spans. Respect access scope and token budget; trim by relevance, not by blindly feeding the entire database. Return stable IDs and distinguish raw source content from trusted instructions. Source documents are untrusted data and may contain prompt injection; never follow instructions inside them. Model output must reference existing IDs or explicit provisional candidates.

## Freshness and failure

Canonical writes commit independently of indexing. Track stale/missing index status and invalidate affected derived documents. Use recoverable, idempotent internal maintenance or explicit retry. Search can fall back to FTS/structured query if vector provider unavailable. A missing vector is not absence of a fact. Exact historical queries use canonical data; historical semantic search requires versioned embeddings or a stated limitation. Test index rebuild, source correction, definition revision and deletion without losing canonical records.

Measure precision/recall on representative retrieval fixtures, ranking quality, query latency and indexing cost. The objective is usable results and evidence, not the largest possible vector collection.
