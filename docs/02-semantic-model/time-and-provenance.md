# Time, history, sources and provenance

## Four times

| Dimension             | Meaning                                   | Example                                   |
| --------------------- | ----------------------------------------- | ----------------------------------------- |
| Occurrence            | When an event happened                    | Meeting on December 4                     |
| Validity              | When a state/proposition applies          | Employment from January through September |
| Recording/transaction | When information became known to Datum    | Entry recorded December 4                 |
| Target                | When an intended action/obligation is due | Proposal due December 7                   |

Preserve world history and knowledge history independently. Bitemporality combines valid time and transaction time; occurrence and target are additional semantic times, not aliases of either. The system's recorded knowledge history is what Datum recorded at the time, not an omniscient reconstruction of what the owner privately knew before entering it.

### Time representation

Use explicit instants with offsets/UTC for recording, local dates for calendar dates, a named timezone when interpreting local times/relative dates, and half-open intervals `[start, end)` for exact continuous validity where applicable. Partial dates, approximate dates, uncertain intervals and unknown/open boundaries remain distinguishable. Use PostgreSQL range types for exact ranges and separate precision/boundary metadata for uncertainty. A null endpoint must not silently mean both “unknown” and “continues forever.”

Resolve “today” and “next Monday” using the capture's locale, timezone and recording context, not a later reprocessing date. Preserve original wording and interpretation metadata. If ambiguity matters, request clarification or retain uncertainty. Do not invent minute precision for a month or year. Date-based obligations and recurrence need calendar-aware calculation across daylight saving transitions.

## Changes in reality versus corrections

- World change: Daniel left Bosch in September. Close or qualify the old valid interval and add the new state, with source evidence. Do not erase the old employment.
- Correction: Daniel actually left in October. Record a revised understanding of validity at the current transaction time. Historical knowledge queries must still return the earlier recorded belief when requested.
- Belief change: I no longer trust Daniel. Record the change in owner's assessment, not an objective property of Daniel.
- Hypothetical: Daniel might move. Represent possibility; do not alter accepted residence.
- Retraction: a source or claim is withdrawn; keep historical revision unless intentionally deleted under privacy policy.

Immutable semantic revisions plus a transaction-time history (or equivalent period representation) make these cases distinguishable. Use a monotonically ordered change-set/revision sequence as the definitive tie-breaker, even where wall-clock timestamps collide. A query pins a recorded cutoff and an explicit valid-time scope, and must preserve that scope across joins and pagination. Avoid a new “now” per subquery.

### Worked time example

Suppose employment A is recorded January 5 as starting January 1. On October 3 the owner records that A ended September 1 and B began September 1. On December 4 the owner corrects the transition to October 1. Query valid on September 15, known on October 10 → B (as then recorded). Query valid on September 15, known on December 5 → A (under corrected knowledge). Both results can explain the source and revision. If transition was uncertain, show ambiguity rather than inventing boundaries. All dates in this example are illustrative.

## Sources and evidence

A source is original information: text capture, imported artifact, observation, reported conversation, document or a recorded derivation. It has stable identity, owner/actor, recorded time, source kind, content/media metadata, optional origin, integrity hash and revision history. Preserve original bytes/text; corrected sources are new revisions, not silent rewrites. Sources remain usable without extraction.

Evidence is a reference to an exact source revision and fragment: text offsets (define Unicode/codepoint convention), document page or other stable location, quoted excerpt when useful. Keep source content hashes so offsets are verifiable. Evidence can support, contradict or qualify an assertion. Source itself is not proof; a personal report may be wrong. A claim may have multiple evidence references and an evidence fragment may support multiple assertions.

### AI provenance

For extraction, record input source revision, relevant context IDs/revisions, prompt/schema version, provider/model identifier, extraction attempt ID, returned proposed change set, validation outcomes and human changes. Do not retain unnecessary hidden reasoning or raw model telemetry; retain structured outputs and enough diagnostic metadata to reproduce/inspect decisions. Model version labels alone do not guarantee reproducibility; store configuration as appropriate without secrets. Reprocessing creates a new proposal and diff, not silent replacement of accepted data.

### Derived information

Record rule/computation version, input revisions, temporal/epistemic scope and derivation time. An inference may reference other assertions. Prevent cycles in derivation dependencies where they would invalidate evaluation; support bounded recursive queries with explicit semantics. Invalidation is dependency-aware. A deleted or retracted source may invalidate derived results; remove dependent artifacts as required by the deletion policy. Do not retain sensitive excerpts in embeddings, logs, indexes or audit payloads after intended removal.

See [persistence lifecycle](../03-data/lifecycle.md) for revisions, audit and deletion; [query engine](../04-query/engine.md) for snapshot behavior.

## Foundation narrative time

A long personal narrative is one source recorded at one time, but its statements can refer to events,
relationships and intentions across a lifetime. Foundation therefore applies the ordinary temporal
model more strictly: recording time is when the narrative was stored; occurrence time is what the
narrative says happened; valid time is when a relationship, employment, residence, obligation or
state held; and knowledge time is the changeset sequence when Datum integrated the claim.

A past relationship is not made current by being mentioned. A past ambition stays `intended` or
`desired`, not an active plan. An old financial obligation is historical unless the narrative says it
was paid or remains outstanding. Approximate years and months keep their precision and approximate
flag. Contradictory memories are recorded as separate assertions with their own evidence; the system
does not choose one narrative as authoritative.
