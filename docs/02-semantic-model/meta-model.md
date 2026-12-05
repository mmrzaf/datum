# Meta-model: the grammar of information

**Baseline:** six conceptual primitives, stable identities, typed values, role-based relations, contextualized assertions, versioned definitions and traceable sources. This is a conceptual model; storage is a separate concern.

## Levels

| Level                | Role                                       | Example                                                |
| -------------------- | ------------------------------------------ | ------------------------------------------------------ |
| L0 persistence       | Transactions, records, IDs, revisions      | PostgreSQL foreign keys                                |
| L1 meta-model        | Universal grammar                          | Entity, Value, Relation, Assertion, Definition, Source |
| L2 core ontology     | Reusable semantic concepts                 | Agent, Person, Event, State, Intention, Quantity       |
| L3 domain ontology   | Specific meanings and constraints          | Employment, Debt, Meeting, Project                     |
| L4 personal ontology | Owner-specific vocabulary and organization | Hardware idea, preferred project taxonomy              |
| L5 use/projection    | Views and domain-specific commands         | Contacts, outstanding obligations, journal, graph      |

These are logical levels, not a single inheritance hierarchy. A concept may inherit from several compatible concepts; domain and personal definitions may reuse each other through explicit references.

## Six primitives

| Primitive  | Meaning                                                                                          | Identity and history                                  |
| ---------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Entity     | Something independently referable, known, provisional, abstract or hypothetical                  | Stable ID; descriptive claims evolve                  |
| Value      | Typed information that can be compared and used                                                  | Usually value equality; immutable by value            |
| Relation   | An identifiable association with participants playing roles                                      | ID where referable, semantics via definition revision |
| Assertion  | Attributed claim, observation, belief, intention, inference or other stance toward a proposition | Stable record, revision history                       |
| Definition | Machine-readable meaning, type, role, property, constraint or rule                               | Stable ID, versioned semantics                        |
| Source     | Original input, artifact or evidence origin                                                      | ID, content/revisions and provenance                  |

Events, goals, tasks, decisions and obligations are not additional universal primitives. They are concepts that can be instantiated using entities, role-based relations, assertions and typed values. Some need domain-specific operations, not a separate meta-model.

### Proposition versus assertion

A proposition is the content of a claim: an employment relation exists, a value holds for a particular object, a classification applies, or another statement is credible. It can be addressable to support multiple assertions and references to claims. It is not a seventh independent philosophical primitive; it is a semantic construct in the relation/assertion model, and may have its own physical table. See [relations and assertions](relations-and-assertions.md).

An assertion says something about a proposition from a perspective. A proposition's existence is not evidence that it is true. An assertion's acceptance is also not a guarantee of objective truth. The system stores information about the world, not direct access to reality.

### Identity versus classification

`Person`, `Engineer`, `Customer` and `Friend` do not require distinct identities for the same individual. Some are types, some contextual roles, some descriptions or claims. Entity identity persists as understanding changes. Classifications can be uncertain, time-bound or multiple, and should be represented by assertions, not a single hard-coded entity type.

### Associations and attributes

A property associates an object with a typed value or reference. A relation connects participants through defined roles, possibly more than two. Both can carry contextual assertions. Their semantic representation may share primitives, but the query and storage implementation can optimize simple property access separately from n-ary relations. Not everything needs an explicit extra node.

### Information dimensions

A meaningful record may have identity, semantic definition, temporal extent, provenance, perspective, context, modality, polarity and epistemic status. These dimensions are not an indiscriminate bag of metadata. Each has a distinct interpretation, and many can be absent or unknown. Do not force all information into a maximum-complexity structure.

## Canonical invariants

1. Stable identity is independent of name, classification or description.
2. An original source can exist without any accepted extraction.
3. Typed values and references are validated; structural corruption cannot be committed.
4. Definitions are referable and versioned; historical interpretation is retained.
5. A proposition, assertion, source and relation are distinguishable even if represented through the same object registry.
6. Assertion stance, epistemic basis, acceptance, modality, polarity and time are separate dimensions.
7. Corrections of knowledge differ from changes in the represented world.
8. Conflicting claims can coexist. Accepted operational projections require explicit selection policy.
9. Derived data records dependencies and is never the sole source of truth.
10. Canonical mutation is validated, transactional, attributable and user-controlled.

## Modeling rule of thumb

Use the smallest representation that preserves the distinctions needed by future queries. A simple alias may be a typed property claim; an employment with start/end, employer, compensation history and two stints needs a referable relation instance. Prefer defined reusable semantics over ad hoc labels, but allow provisional definitions and incomplete records. If everything is modeled as a graph node, a JSON blob or a flat triple, useful distinctions disappear or query cost becomes needless. The hybrid model exists to avoid all three extremes.

The sufficiency of this grammar is a hypothesis to test with the [scenario corpus](../appendices/scenarios.md), not a claim that the ontology of human life is finished.
