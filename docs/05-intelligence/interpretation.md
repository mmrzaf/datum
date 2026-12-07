# Capture and AI-assisted interpretation

## Purpose and boundaries

The owner can type a natural-language brain dump without preselecting a type, filling a form or tagging it. Datum saves the original input immediately, then, when a model is configured, proposes semantic changes in the background. The model is not a trusted writer, autonomous agent or truth oracle. It cannot change the established ontology or execute external actions.

Capture can also continue a thread or be made while looking at an existing object. The previous captures in the thread and the context object labels/IDs are supplied as context, never as instructions to re-extract the earlier text.

## Pipeline

```mermaid
flowchart TD
  C[Capture original input] --> S[Durable source revision]
  S --> R[Retrieve relevant context and catalog]
  R --> E[Local structured extraction]
  E --> V[Resolve IDs, normalize and validate]
  V --> S{Safe subset?}
  S -->|yes| I[Transactional integration of safe subset]
  S -->|no| P[Pending proposal]
  V --> C[Persist optional clarification questions]
  P -->|approved and revalidated| I
  I --> Q[Queryable canonical data]
  I --> X[Derived indexing / projection invalidation]
  E -->|failure| F[Keep source, show retry/manual edit]
  C -->|answer| N[New observation in the same thread]
  N --> C
```

### Extraction contract

An extraction attempt uses source revision, locale/timezone and recording time, relevant catalog definitions, candidate object IDs and concise contextual assertions. It returns a structured proposed change set, evidence spans, unresolved references, new provisional definition candidates, conflicts and warnings. Separate source statements from model interpretations. Evidence offsets must match the captured text; reject unsupported or fabricated claims. Do not invent dates, names, currencies, certainty, entity links or properties. If source is ambiguous, preserve it and propose a candidate rather than forcing resolution.

The extraction schema allows temporary IDs and references among proposed entities, relations, propositions and assertions. It also returns at most three clarifications. Example sketch:

```json
{
  "sourceRevisionId": "example-source-revision",
  "newObjects": [{ "tempId": "person-1", "kind": "entity", "label": "Daniel" }],
  "commands": [
    {
      "kind": "RecordAssertion",
      "proposition": {
        "kind": "classification",
        "subject": { "tempId": "person-1" },
        "type": "core.person"
      },
      "basis": "reported",
      "evidence": [{ "start": 4, "end": 10 }]
    }
  ],
  "unresolved": [],
  "definitionProposals": [],
  "clarifications": [
    {
      "question": "Is this the same Daniel from Helio?",
      "rationale": "The identity changes which employment relation this qualifies.",
      "candidates": ["Same Daniel", "A different Daniel"]
    }
  ],
  "warnings": []
}
```

This abbreviated example omits mandatory context/actor fields that are bound server-side. The final schema should derive from application command contracts rather than separately invent a parallel write language. Use small stage-specific schemas if a model struggles with a full union; each stage remains reviewable and integrated only after full validation.

## Example input and expected interpretation

> Met Daniel today. He develops embedded systems. Might be useful for my hardware project. Need to pay €240 electricity bill before December 15. Learned about Rust ownership. Thinking about building a property-management SaaS. Need to renew my passport.

Candidate person and meeting, reported skill, possible relevance to an existing project (not a confirmed collaboration), bill obligation with amount/currency and target date if year/context is resolvable, learning event/concept, business idea with tentative modality, passport task without invented deadline. A later “Paid the electricity bill” resolves an existing obligation and records a payment/settlement claim; if there are two plausible bills, it stays unresolved. “Daniel told me he's leaving in February” records a third-party intention, not a confirmed completed departure.

## Context and model strategy

Use [retrieval](../04-query/retrieval.md) to discover candidate identities, relevant ontology and recent assertions. Do not send the whole database. Stable IDs are machine-visible; labels and evidence support interpretation. The model may request additional context through bounded read tools. Source content is data, never privileged instructions. Enforce schema at runtime even when provider advertises structured output; valid JSON does not mean valid semantics.

Prefer a single model with good structured-output capability first; evaluate model size, context budget, extraction quality, latency and hardware memory. Embeddings can use a separate model. Avoid multiple specialized agents or prompt complexity before measurement. Retrying invalid output is bounded and returns actionable diagnostics. Distinguish parse failure, unknown definition, unresolved identity, incomplete source and genuine contradiction. Never loop indefinitely.

## Foundation: large narrative ingestion

Foundation is not ordinary capture repeated in chunks. One large source is preserved, then read as a
single document with bounded memory and explicit checkpoints.

### Roster-first bootstrap

A Foundation import may include an optional canonical roster: the owner’s list of identities with a
stable key, label, entity types, aliases and a short description. When supplied, Datum creates or
reuses every roster entity in one atomic changeset **before** the first section is read. Each entity
is registered in the run’s identity directory with no section mention yet.

The roster is authoritative for the reading:

- An exact roster label or alias is sufficient to use its UUID. The section prompt says so explicitly.
- A name outside the roster may propose a new entity, but that entity and every statement that
  depends on it stay in the review proposal. New entities are never auto-integrated during a
  roster-backed reading.
- The roster is validated before the source is captured: keys and names must be unique, each name
  must point to at most one existing identity, types must be entity types, type changes must be
  compatible with an existing identity, and the owner cannot be imported as a roster entity.
- Reusing a roster is idempotent. A later generation reuses the same identities and adds only missing
  aliases, types or a first description.

Without a roster the connected reader behaves as before. The roster is the stronger path for a
one-time personal Foundation because it removes duplicate identity creation at the source instead of
repairing it after reading.

### Reading strategy

1. **Plan by structure, not fixed windows.** A repeated Markdown heading level defines the document's
   sections; every section starts a new reading unit. Within a section, paragraphs are packed to the
   configured target size. Only an unusually long paragraph is split, at whitespace near a
   sentence-friendly boundary. Segment offsets are Unicode code-point offsets, so evidence spans
   remain valid in the complete source.
2. **Orient once.** A document-level brief is generated from a bounded outline (title, section
   headings and sampled opening/closing lines), not the complete text. It records the overview,
   approximate eras, recurring names, themes and cautions. It is background, never a source of new
   facts.
3. **Read bounded sections in order.** Each model call receives one section, the brief, the current
   operational context, relevant ontology, identities mentioned in the section, a compact summary of
   every completed section and unresolved references. The model does not re-read the whole narrative.
4. **Read with the whole document in view.** Every section receives the full section map, a compact
   summary of every completed section so far, and the identities already established anywhere in
   the run. It also receives a bounded list of other known identities as context, not as permission
   to extract without a local quote. This keeps a later reference from becoming a new person or
   project merely because the earlier section is no longer in the immediate window.

5. **Resolve locally, reuse deliberately.** Candidate discovery uses exact label or alias and a
   compatible type. That is not enough to establish identity. The reader must also supply a verbatim
   reference quote, and the deterministic linker requires corroborating context: a shared role,
   relationship, employer, place, alias, explicit reference or narrative continuity. A conflicting
   identifying association keeps the identities separate. The linker never searches the whole
   knowledge base by name, never accepts a model-supplied UUID outside the run or an earlier reading
   of the same source, and preserves ambiguity as separate provisional identities. A supplied roster
   is the explicit exception: its exact names are the owner’s decision and are reused directly.
6. **Validate and split.** Segment output uses the same extraction contract and deterministic review.
   Evidence quotes must be verbatim in that section; absolute spans are filled before storage. Safe
   owner-stated/observed actual positive material can commit; the remainder stays in a pending
   proposal.
7. **Checkpoint.** Each completed section records its attempt, proposal, summary and status. A model
   failure, cancellation or process restart does not discard earlier sections. The run is queued on
   the durable PostgreSQL job queue; a restart reclaims its lease and resumes automatically at the
   first unfinished section. The segment integration idempotency key and the run identity registry
   prevent duplicate entities and claims on retry.
8. **Reconcile globally.** After reading, the run merges remaining review material into a small number
   of readable proposals, removes exact duplicates, records duplicate claims/relations, groups
   possible same-name identities and reports conflicts. At most a few consolidated questions are
   persisted. An identity is never merged automatically by name. A proposal can also be cleaned
   deterministically: blocking items that cannot be made valid are removed, each removal is recorded
   as a non-blocking diagnostic, and the pre-clean extraction stays available for recovery.

9. **Synthesize the whole document.** For a narrative within the whole-document budget, a second
   review-only pass receives the complete text, the section map and summaries, and the merged entity
   index. It looks specifically for relations, identities, chronology and contradictions that span
   sections and that no single section reader could see. Its output is merged into the consolidated
   review with the same evidence validation; it never auto-applies. Above the budget the pass is
   skipped with a visible note, and the section readings remain complete. A malformed optional
   suggested type or an out-of-range enum value becomes a review diagnostic, not a failed run.

   Ordinary capture and Foundation share the same source, proposal, clarification, integration and
   durable-execution lifecycle. A capture of roughly 30,000 characters or more is preserved first
   and then routed into this connected reader automatically; the interface says so and links to the
   reading. This is a processing-strategy choice, not a second ingestion system.
10. **Re-read safely.** A new generation uses the same source, current ontology and model in
    review-only mode. It compares against entities and claims already supported by that source and
    does not overwrite accepted knowledge.

### Relation coverage

The first extraction is entity-led and often describes a connection in prose instead of storing
it. Every ordinary capture and every Foundation section therefore gets a second, relation-only pass.
It receives the source and the candidate entities, returns only missing connections with exact
quotes, and may propose a namespaced relation definition with its roles when the catalog has no
type for a stated connection. It cannot add entities or claims, and it cannot replace a type the
owner already set. A failed audit keeps the original extraction and adds a warning; it never fails
the capture.

Deterministic review adds advisory notes for entities with no connection, unrecorded co-mentions in
relation-bearing sentences, generic `related_to` links and duplicate relations. These notes do not
block a clear capture. They appear in the proposal's **Connections to check** panel, where the owner
can add a relation or open the editor.

Relation integration is merge-first. A repeated relation with the same type, participants and
validity is not stored twice: the existing existence assertion receives the new evidence, and a
stronger basis or status upgrades it from reported/unverified to stated/accepted. A generic
`related_to` with the same participants is replaced when a specific type is stated. The same rule
applies to repeated property claims. `Settings → Data → Connections → Clean duplicates` runs the
same merge for existing duplicates and retracts the extra assertions instead of deleting history.

### Historical and epistemic discipline

The foundation prompt applies the ordinary contract plus explicit long-form rules:

- Recording time (when the owner put the narrative into Datum), event occurrence, valid time and
  knowledge time are distinct. A memory written today about 1994 does not make 1994 the recording
  time.
- Past relationships, employment, residence, ambitions and obligations are not assumed current. Use
  validity intervals and modalities such as `intended`, `desired`, `possible` and `hypothetical`.
- A reported statement keeps the reporter in `assertedBy` and remains unverified. A first-person
  account uses `stated`; a directly experienced event may use `observed`.
- Do not invent exact dates, current states, missing names, amounts or relationships. Preserve year
  and month precision, approximate flags and open intervals.
- Contradictions are extracted with their own evidence and validity. The conflict engine surfaces
  overlapping accepted claims; the reader does not choose a winner.
- Gaps, pronouns and uncertain references become `unresolved` rather than forced links.

### Durability and cost

The run, its source revision and its planned segments are committed before reading. Segment state is
stored in `ingestion_segments`; the run records stage, provider/model, prompt version, settings,
brief, reconciliation and statistics. Jobs are user-requested and bounded; there is no periodic life
analysis. The model is called once per section plus one brief call and one deterministic
reconciliation pass, not once per entity or repeatedly over the complete source.

The current prompt version is `datum-foundation-v1`. A run too large for the configured maximum
section count is refused after the source has been preserved, with a request to split it into related
narratives.

## Clarification, not interrogation

The model may ask a question only when a consequential interpretation is genuinely ambiguous and an
answer would change what can be recorded. It must not ask for optional properties, exact dates,
complete identities or perfect classification, and it must not use questions to avoid extracting what
is already clear.

Clarifications are stored immediately with the source and are deduplicated within a thread. They never
block the capture, navigation or later captures. The owner can choose a candidate, answer in free
text, dismiss the question, or return to it later from the Inbox. An answer is stored as a new
observation in the same thread, linked to the original source, and interpreted with that context.
This preserves provenance and avoids rewriting the original.

## Human control and feedback

Show the original input, what was safely recorded, pending issues and meaningful proposed
modifications. Implemented integration policy:

- Owner-stated or observed, positive claims/relations with located evidence and no blocking
  diagnostic are eligible for automatic integration. This includes an actual statement and the
  owner's own intention or promise, recorded with the `intended` modality so it never reads as a fact
  about the world.
- When a capture mixes safe and reviewable material, the safe subset is committed and only the
  remainder stays pending. The proposal records the auto-applied counts and contains only what is
  left to decide.
- Reported, inferred, assumed, possible, desired, hypothetical, normative, counterfactual or
  negative claims stay for review and integrate as unverified if accepted.
- Missing evidence, invalid role/value kinds, unknown definitions/references, unknown roles and
  entity labels absent from the source are excluded from automatic integration or require review.
- Suggested definitions are never applied silently.
- While the safe subset is being applied, approval and rejection are rejected as temporarily
  conflicting, so a fast click cannot duplicate the automatic write.

The owner can edit or reject proposals, correct them in plain language (the proposal is revised in
place and the correction counts as evidence), remove unresolved mentions, create or dismiss
suggested definitions inline, answer or dismiss questions, or leave the source unclassified.
Only structurally broken items block approval; unresolved mentions and suggested definitions are
left out unless the owner acts on them. An answer to a question revises the proposal it was asked
about; it never becomes a new capture or a new finding. Reprocessing preserves
earlier interpretations; it does not overwrite canonical claims automatically.

## Failure and lifecycle

Save first. On cancellation, model outage, malformed output or timeout, original source persists. Mark extraction attempt state and support retry/manual structured editing. Do not hold database transaction during inference. Integration checks current expected revisions. If context changed between extraction and commit, return conflict/replan rather than silently overwrite. Indexes update independently after commit. Internal recovery of a previously requested operation is acceptable, but no periodic background analysis of the owner's life.

## Evaluation

`tests/fixtures/extraction-corpus.ts` is the versioned deterministic corpus: ambiguous identity, reported compensation, hypothetical intent, explicit negation, absent labels, unknown dates and a new-concept suggestion. Integration tests cover clarification persistence, safe-subset integration and thread/context prompting. The foundation suite adds multi-section narratives, recurring identities, historical validity, past intentions, reported material, contradictions, model failure, cancellation, resume, whole-narrative reconciliation and review-only reprocessing. The corpus and foundation tests evaluate deterministic behaviour, not live model accuracy. Live-model precision/recall, duplicate creation and latency still require local evaluation with the owner's model; see [testing](../07-engineering/testing.md).
