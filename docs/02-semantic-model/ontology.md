# Runtime ontology and progressive formalization

## Purpose

The ontology defines what information means and which constraints and operations apply. TypeScript defines the software and the shape of ontology definitions; ontology data defines domain meaning. Adding a concept should not normally require generating TypeScript types, altering physical tables or deploying new code. A domain-specific operational algorithm (for example accounting) may still require code.

A stable meta-model and small core ontology make future concepts interpretable. A controlled runtime catalog prevents the free-modeling failure of near-duplicate terms and incompatible semantics. Do not attempt to define all domains before capture starts.

## Definition kinds (proposed)

| Kind          | Purpose                                                                 |
| ------------- | ----------------------------------------------------------------------- |
| Entity type   | Classifications and expected semantic properties                        |
| Relation type | Named roles, participant types, multiplicity, semantics                 |
| Role          | Meaning of a participant in a relation                                  |
| Property      | Typed value, applicability, cardinality, units and optional constraints |
| Value type    | Built-in or structured value shape, allowed comparisons and units       |
| Constraint    | Declarative structural, semantic or operational validation              |
| Rule          | Explicit, bounded derivation supported by deterministic evaluator       |

Every definition has a stable ID, namespaced key, label, description, aliases, lifecycle status and immutable semantic revisions. A definition revision includes author, source/justification, timestamp, compatibility notes and versioned referenced definitions. Keys are convenient human-readable handles, not physical identity. Aliases do not guarantee equivalence across namespaces. Definitions are referable objects, so the owner can record opinions or decisions about a concept itself.

### Seed vocabulary

Start with a small useful catalog: object/entity, agent, person, organization, concept, event, process, state, action, intention, obligation, time, place, quantity, role, classification, participation, evidence and common labels/descriptions. Introduce employment, interaction, commitment, due date, idea, project and knowledge claim in the first vertical slice as needed. Do not create a giant universal taxonomy. Some core notions (time, quantity) are value types or model constructs rather than entity types. Keep semantic definitions distinct from their physical representation.

### Illustrative definition

```ts
const employment = defineRelation({
  key: 'core.employment',
  label: 'Employment',
  description: 'An employment relationship between a worker and an employer.',
  roles: {
    employee: { accepts: 'core.person', cardinality: 'one' },
    employer: { accepts: 'core.organization', cardinality: 'one' },
  },
  properties: {
    position: { type: 'text', optional: true },
    compensation: { type: 'core.money-rate', optional: true },
  },
  temporal: { supportsValidity: true },
})
```

This authoring helper is a proposal, not executable code. At registration, resolve names to definition IDs/revisions, verify the definition and normalize to a serializable representation. Do not persist unrestricted JS functions. Core definitions can be seeded from code; user definitions use the same validated format. Salary history is an assertion about a relation, not a mandatory mutable field.

## Semantic capabilities

- Multiple classification and inheritance. Descendants are resolved explicitly; cycles and conflicting inherited roles are structural errors. Parent order is deterministic.
- Named roles with cardinality, accepted object kinds/types, literal value kinds and relation properties. `inverseLabel` is preserved as presentation metadata; no generic inverse-query engine is implemented.
- Aliases and descriptions used for browsing and AI discovery. Similar labels never imply equivalent definitions.
- Relation metadata supports `symmetric`, `temporal` and `abstract`; there is no generic direction or role-to-role navigation rule. Graph traversal is role-aware but undirected and never infers transitivity.
- Constraint severity is explicit: structural errors block writes; semantic warnings are returned; applicability is advisory where a record may legitimately be incomplete.
- There is no declarative inference-rule vocabulary and no OWL reasoner. Derived financial/commitment projections are deterministic application code over the canonical model, not ontology scripts. Do not imply closed-world inference.

## Progressive formalization

| Stage        | Concept lifecycle                                      | Record handling                                                               |
| ------------ | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Unclassified | Meaning not yet captured                               | Source remains searchable and available                                       |
| Provisional  | Candidate type/property/relation with definition draft | Partial structured assertion, unresolved role allowed where explicitly marked |
| Defined      | Approved, reusable meaning and expected structure      | Validated against applicable definition; incomplete fields may remain         |
| Constrained  | Operational profile has exact rules                    | Only qualifying records participate in definitive domain operations           |

Concept lifecycle and record completeness are separate. A known `Debt` type can have incomplete instances, and an unformalized reflection may remain as a source forever. A missing amount is not a malformed decimal; a malformed decimal is not permitted as a money value. Capture can proceed without a valid extracted record.

### Evolution workflow

1. Capture input without imposing a schema. Extract using existing definitions where supported.
2. Search definitions and aliases; prefer reuse or a provisional candidate over new permanent terms.
3. When a real semantic gap exists, propose a definition with meaning, examples, roles/properties, constraints, related concepts and expected query value.
4. Owner reviews, maps to existing concept or accepts a new one. Validate inheritance, role references and compatibility.
5. Formalization/migration is previewed, applied transactionally or as an explicit resumable operation, and records the originating proposal.
6. Reindex and invalidate affected queries; preserve original definitions and historical interpretations.

## Governance operations

Create, extend, specialize, generalize, alias, revise, map, merge, split, deprecate and retire definitions. Distinguish renaming (same meaning) from semantic change (new revision, or new definition if meaning is incompatible). A mapping records semantics such as exact equivalence, narrower, broader or transformation; it is not automatically a merge. Splits require explicit assignment or unresolved records. Version rules and mappings alongside definitions.

Pin propositions and relations to the definition revision that interpreted them. Current queries must decide whether to match exact historical semantics or an explicitly compatible mapping; never silently reinterpret an old role. Cache the ontology catalog by revision/snapshot and invalidate upon change. Saved queries retain stable IDs and compatible revision requirements; invalid or ambiguous migrations produce an actionable diagnostic.

AI can propose but cannot silently approve changes to the established ontology. Provisional candidate creation is allowed within user-requested extraction and review policy. Show the difference between incomplete knowledge, an unknown concept and invalid structure.

## Validation and inference boundaries

Use runtime validators generated/interpreted from the declarative catalog plus explicit kernel rules. Physical SQL constraints guard storage integrity. Strict financial or scheduling semantics live in a named operational profile with exact arithmetic, required values and explicit selection of accepted claims. Do not treat all claims about one property as globally single-valued; claims can disagree. Cardinality may constrain an asserted proposition's structure or an accepted projection, not erase conflicting evidence.

SHACL, Wikidata statement qualifiers, n-ary relations and typed graph systems are useful design precedents; see [references](../appendices/references.md). They are not required dependencies. Full RDF/OWL compatibility and an unrestricted rule engine are deferred unless real use justifies them.
