# Command engine and transactional integration

The write interface expresses semantic intent, not arbitrary CRUD. It is shared by direct UI edits, extraction, CLI and approved external tools. Only application services may commit canonical information. The semantic kernel validates the meaning of proposed changes, and SQL enforces physical constraints.

## Command vocabulary (proposed)

| Command                                                        | Meaning                                                                                   |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `CaptureSource`                                                | Durably preserve input, context and origin                                                |
| `CreateEntity`                                                 | Allocate a stable or provisional identity                                                 |
| `CreateRelation`                                               | Establish referable relation structure, not truth by itself                               |
| `RecordAssertion`                                              | Record an attributed proposition and evidence                                             |
| `ReviseAssertion`                                              | Correct content/status/validity with explicit reason and prior revision                   |
| `RecordWorldChange`                                            | Record a world change using appropriate new/ended assertions                              |
| `RetractAssertion`                                             | Withdraw acceptance/claim without erasing earlier record                                  |
| `AdoptAssertion`                                               | Agree with someone else's claim: record the owner's own claim of it, reported by them     |
| `ResolveReference`                                             | Bind an unresolved mention with evidence                                                  |
| `MergeIdentities` / `SplitIdentity`                            | Explicit, reversible where practical, identity operations                                 |
| `MarkDistinct`                                                 | Record that two identities are different, so they are never offered as one again          |
| `RemoveAlias`                                                  | Detach a name that does not belong to an identity; it always keeps one name               |
| `ProposeDefinition` / `ApproveDefinition` / `ReviseDefinition` | Controlled ontology lifecycle                                                             |
| `ApplyMapping`                                                 | Explicit compatible mapping or migration                                                  |
| `DeleteObject`                                                 | Owner-authorized deletion with dependency plan                                            |
| `CompleteCommitment` / `AllocatePayment`                       | Example domain-specific atomic operations where generic assertions alone are insufficient |

The exact union and command granularity are implementation proposals. Keep commands small and composable; domain commands orchestrate shared kernel operations. Distinguish correction, world change, retraction, undo and deletion. An LLM can propose commands but cannot bypass application authorization or validation.

## Changeset contract

```ts
interface ChangeSet {
  id: ChangeSetId
  sourceIds: readonly SourceId[]
  commands: readonly KnowledgeCommand[]
  expectedRevisions: readonly RevisionExpectation[]
  idempotencyKey: string
  // Actor, authority and recording time are bound by server context.
}
```

Candidate commands may use explicitly scoped temporary IDs for newly proposed objects. The integration engine allocates durable IDs, resolves references and validates the whole graph. Proposals cannot reference arbitrary unknown durable IDs. Expected revisions provide optimistic concurrency control for relevant objects/definitions. Idempotency keys are scoped to actor/use case; identical replay returns original result, same key with changed payload returns a conflict. Capture idempotency is distinct from extraction/integration idempotency.

## Execution

1. Save original source immediately in its own durable transaction. If a model is unavailable, source remains pending or unprocessed.
2. Retrieve relevant context and produce a candidate change set outside a database transaction; never hold a transaction open while waiting for inference or user input.
3. Normalize values and resolve references/definitions; preserve unresolved mentions and uncertainty.
4. Check permissions, structural constraints, semantic consistency, operation-specific requirements and review policy. Produce a preview of proposed changes and diagnostics.
5. For approved commands, open a transaction, re-check current revision/catalog assumptions and enforce idempotency. Validate relevant invariants against current state (locks or appropriate isolation where necessary).
6. Apply all approved commands in dependency order, record change items, evidence, historical revisions and derived invalidation markers atomically. No partially applied change set.
7. Commit and return canonical IDs, revision tokens, warnings and affected query/projection invalidation keys. Refresh derived search/embedding indexes as bounded, recoverable maintenance after commit.

A mixed capture can split into an independently valid safe subset (owner-stated/observed, actual, positive, evidence-grounded) and a remaining proposal, showing exactly what was applied and what remains pending. Never accept half of an internally dependent operation.

## Review policy

| Operation                                               | Default                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Original capture                                        | Immediate                                                                                        |
| Ordinary, unambiguous extraction                        | Safe subset auto-integrates after deterministic validation; the remainder stays pending          |
| Foundation section reading                              | Each bounded section is validated and safe material may integrate; the remainder is consolidated |
| Foundation re-read                                      | Review-only; never overwrites accepted knowledge or resurrects a corrected claim silently        |
| Optional clarification question                         | Persist with the source; answer, dismiss or leave it for later; never block capture              |
| Clearly identified low-risk update                      | Automatic, reversible and visible                                                                |
| Uncertain identity, conflicting claims, ambiguous date  | Preserve candidate/conflict; ask or leave unresolved                                             |
| High-impact domain operation or questionable retraction | Review based on configured policy                                                                |
| Ontology approval, ambiguous merge/split                | Explicit approval                                                                                |
| Permanent deletion                                      | Explicit confirmation and dependency preview                                                     |
| External AI                                             | Read-only by default; separate capability for proposing writes; approval according to same rules |

The goal is not to force review of every trivial claim. Use a risk-based policy, not blind model confidence. If the owner modifies a proposal, revalidate it and preserve the original extraction provenance. No unsolicited actions or external operations.

## Result and error design

A command returns a discriminated outcome: committed (change set ID, revision, affected objects, warnings), pending review (proposal ID and actionable issues), rejected (typed validation errors), conflict (current revisions, safe retry suggestion) or infrastructure failure (retryability and correlation ID). Do not use a generic “success” boolean for ambiguity. Expected domain failures are normal; unknown errors are logged with redacted metadata and surfaced safely.

### Undo and corrections

Undo is a compensating change set that creates new history. Check that later dependent changes do not make a naive undo invalid. Show impact and require resolution where necessary. A merge appends revisions naming the survivor and records which slots it changed; undoing it appends revisions that restore exactly those slots, and earlier revisions are never rewritten (ADR-052). Records added after the merge stay with the survivor and may need reassignment. Permanent deletion is not undo, and not recoverable by ordinary revision browsing.
