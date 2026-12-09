# Relations, propositions and epistemic assertions

## Separate the represented structure from the claim

A relation describes a meaningful association with role-based participants, potentially multiple participants and properties. A proposition describes something that could be asserted about the world, a relation, a value, a classification or another claim. An assertion attaches a perspective, epistemic basis, stance, modality, evidence and temporal qualifiers to that proposition.

Do not treat a relation row or a graph edge as automatically true. The query engine must select qualifying assertions before showing accepted world relationships. The owner can inspect disputed and hypothetical structures separately.

```mermaid
flowchart LR
  P[Person: Daniel] -->|employee role| R[Employment #42]
  O[Organization: Bosch] -->|employer role| R
  PR[Proposition: employment exists] --> R
  A[Assertion: Daniel reported it] --> PR
  A --> S[Source span in capture]
  A2[Assertion: owner doubts report] --> A
```

A second employment stint between the same participants is a distinct relation if it represents a separate real-world occurrence. A change of job title might be a claim about the existing relation, not another employment relation. Model identity according to the domain meaning rather than deduplicating solely by participant tuple.

## Relation shape

```ts
interface Relation {
  id: RelationId
  definitionId: DefinitionId
  definitionRevisionId: DefinitionRevisionId
  participants: readonly Participant[]
}
interface Participant {
  roleId: DefinitionId
  target: ObjectReference | Value
}
```

Illustrative only. Use either an object reference or an inline literal typed value in physical storage; a reference value is normalized to an object reference rather than duplicating target semantics. Role constraints specify accepted object types/value kinds, cardinality and navigation. If participants are changed materially, use a new version or relation identity according to semantics; historical propositions must still refer to the exact structure they described. Frequently queried property values can be optimized in projections. Relation properties are claims about the relation when they are uncertain or changeable.

Examples: purchase (buyer, seller, item, price, purpose, date); conversation (participants, topic, occurrence); employment (employee, employer, role, time, compensation). Graph traversal follows role transitions, not a fabricated complete graph of pairwise connections.

## Proposition forms (proposed)

A normalized discriminated union suffices initially:

| Form                 | Content                                            | Example                                        |
| -------------------- | -------------------------------------------------- | ---------------------------------------------- |
| Classification       | subject, type definition revision                  | Daniel is a person                             |
| Property             | subject, property definition revision, typed value | Salary is €80k/year                            |
| Relation existence   | reference to a versioned relation structure        | Employment #42 exists                          |
| Assertion assessment | target assertion, assessment predicate/value       | Owner doubts claim #17                         |
| General predicate    | definition revision, named participants            | A technical concept relates to another concept |

Propositions are immutable semantic content; correcting content creates a different proposition. A semantic equality/hash can help deduplicate exact equivalent content, but do not assume paraphrases are equivalent or merge different relation identities. Assertion revisions can reference a replacement proposition where the command semantics require it, retaining previous references. Definition revision and role binding matter to equality. Negation is explicit and scoped, not absence of a proposition.

## Assertion contract

```yaml
assertion:
  id: assertion-17
  propositionRef: proposition-42
  perspective:
    assertedBy: person-david
    reportedBy: owner
  epistemic:
    basis: reported
    status: unverified
    polarity: positive
  modality: actual
  temporal:
    validFrom: null # unknown; not automatically unbounded
    validUntil: null
    recordedAt: "2026-12-04T18:00:00Z"
  context: [conversation-24]
  evidence: [source-span-19]
  derivedFrom: []
```

These are illustrative symbolic IDs and fields. In production use real ID references, explicit temporal boundary kinds, validated enums and immutable revisions. `recordedAt` is system-assigned, not the LLM's guess.

### Independent epistemic dimensions

| Dimension         | Examples                                                                     | Notes                                                                 |
| ----------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Basis             | observed, reported, inferred, assumed, imported                              | How knowledge was acquired                                            |
| Acceptance status | unverified, accepted, disputed, retracted/superseded                         | Owner/system policy, not objective truth                              |
| Modality          | actual, possible, intended, desired, hypothetical, counterfactual, normative | Actual claim can be unverified; intention can be confidently recorded |
| Polarity          | positive, negative                                                           | Explicit negation with scope                                          |
| Perspective       | claimant, reporter, observer, holder of belief                               | Separate from extraction model                                        |
| Evidence          | direct source spans, assertion dependencies, rule execution                  | Allows inspection and correction                                      |
| Uncertainty       | qualifiers, approximate value, missing facts, possible identity              | Model confidence if available is not factual probability              |
| Context           | event, project, conditions, scenario                                         | Scope and relevant circumstances                                      |

The exact vocabulary is extensible where meaningful. Do not flatten these dimensions into a single confidence score. Subjective beliefs and intentions may be accepted as accurately recorded mental states without treating their contents as true. “David says Martin's business is failing; I think he exaggerates” produces a reported claim and a separate assessment of that claim. Do not mark the business as definitively failing.

### Nested and conditional statements

“I want to buy a car,” “I might move to Munich,” “If X happens, I promised to do Y” are not completed events. Represent an intention/commitment with a reference to intended action or conditional proposition; carry the condition explicitly. A hypothetical scenario is scoped separately from actual-world assertions. Counterfactuals, modal logic and arbitrary nesting need not be fully reasoned about in v1; preserve their meaning/source and avoid applying unsupported inference. Do not auto-create a real asset because an intended purchase exists.

## Read policies

The default view is the owner's perspective: what the owner asserts, or claims with no asserter, which are the owner's. Another person's accepted claim stays attributed to them until the owner adopts it, which records the owner's own claim of the same proposition with that person as the reporter (ADR-055). Two claims the owner holds that cannot both be true are a conflict; a difference between the owner and someone else, or between two other people, is a disagreement.

Offer explicit epistemic scopes: accepted actual-world view, reported claims, all claims including conflicting ones, intentions/plans, and hypothetical scenario scopes. A default “current” world read excludes unresolved/disputed assertions and hypothetical facts from definitive results, but shows conflicts/omissions. Operational views define domain-specific acceptance rules and do not infer completion from an absent claim. If multiple incompatible accepted claims remain, report conflict rather than selecting latest by default.

Use three-valued/unknown-aware semantics for incomplete data; `not found` is not a proof of absence. A query may explicitly ask for recorded evidence of negation or for records with no matching known assertion. See [query contract](../04-query/query-contract.md).

## Derivations

Derived assertions record input assertion revisions, rule or computation version and scope. If input is corrected or retracted, derived results become stale and are invalidated/recomputed on request or as internal maintenance. Model-suggested patterns are labeled inference/hypothesis; only supported deterministic rules may establish a derived exact claim. Never convert similarity, graph adjacency or absence into a fact without justification.
