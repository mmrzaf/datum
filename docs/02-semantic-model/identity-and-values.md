# Identity, classification and typed values

## Stable identity

A name is not an identifier, a label is not a unique key, and a type is not an identity. Use opaque stable IDs (proposed UUIDs; choose generation strategy once during implementation), with branded TypeScript identifiers and a common registry for independently referable objects. Multiple named or unnamed entities may share a type or name. An unnamed conference participant is still an entity; an intended future company or idea can have an identity without being asserted to exist in the actual world.

Classification is a proposition subject to assertion, time and perspective. Entity registry metadata such as creation time is system fact; a person's age or occupation is represented semantically. Preferred display name may be a rebuildable projection of names and accepted assertions. Avoid hard-coding a single type on the entity row that competes with the ontology.

## Resolution workflow

1. Find candidate IDs through exact identifiers, normalized aliases, lexical search, semantic context and relevant graph neighbors.
2. Distinguish strong evidence (explicit stable ID, known unique identifier within its namespace) from weak evidence (same name, similar embedding). Respect privacy; sensitive identifiers need not be collected unless useful.
3. Resolve unambiguous references under a tested policy. Otherwise preserve an unresolved mention/provisional entity, present candidate explanations and request review when needed.
4. Integrate with stable IDs in a change set; never allow a model to invent an existing ID.

Aliases have context, language, source, possible validity and ambiguity. External IDs have namespaces and constraints appropriate to the issuing authority. Avoid global uniqueness on names. Normalization supports lookup, not truth. “John”, “John from work” and two people called John must remain distinguishable.

### Merge, split and corrections

Merge is an explicit, attributable operation, not deleting a row or rewriting every mention irreversibly. Preserve old IDs, original references and a versioned identity mapping. Maintain a current canonical resolution projection and historical resolution when querying prior knowledge. Detect mapping cycles and conflicting merges. In reversible merges, keep original reference ownership and enough change information to undo; if new assertions after the merge are ambiguous, mark them for reassignment on split rather than guessing. Splitting one conflated entity requires assigning assertions/relations to the appropriate identities or unresolved candidates. In Datum a merge appends a revision to each claim and connection that named the merged identity and records which slots changed, so a query as of an earlier time still sees two identities and unmerging restores exactly those slots (ADR-052). Identities that could be one are offered to the owner, never merged automatically, and a pair the owner called different stays different. Destructive deletion is a different operation and uses the deletion policy.

## Values

The value system is a runtime-validated discriminated union. Keep representation, semantic units and epistemic uncertainty separate. Not all structured values require identities; a referable complex object can be an entity or relation instead.

```ts
// Illustrative contract, not a compiled implementation.
type Value =
  | { kind: 'text'; value: string; language?: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'integer'; value: string }
  | { kind: 'decimal'; value: string }
  | { kind: 'money'; amount: string; currency: string }
  | { kind: 'quantity'; amount: string; unit: string }
  | { kind: 'rate'; numerator: QuantitativeValue; per: DurationValue }
  | { kind: 'date'; value: string; precision: DatePrecision }
  | { kind: 'instant'; value: string }
  | { kind: 'interval'; start?: TemporalValue; end?: TemporalValue }
  | { kind: 'duration'; value: string }
  | { kind: 'recurrence'; rule: string; zone?: string }
  | { kind: 'range'; of: 'decimal' | 'money' | 'date' | 'quantity'; lower?: string; upper?: string }
  | { kind: 'location'; latitude: number; longitude: number }
  | { kind: 'reference'; id: ObjectId }
  | { kind: 'structured'; typeId: DefinitionId; value: JsonValue }
```

The implemented union is in `packages/contracts/src/value.ts`: text, boolean, integer, decimal, money, rate, quantity, date, instant, duration, interval, range, reference, location and JSON. Each kind has runtime validation and a normalized indexed representation. Ranges declare their kind (`of`) and are validated against that kind, with ordered bounds.

### Quantities and comparison

Use decimal strings in wire contracts and PostgreSQL `numeric` for exact numeric operations. Never use JS floating point for money. Units and dimensions are declared; compare or aggregate only compatible quantities. Money requires a currency; never add currencies without an explicit exchange-rate source, date and conversion policy. Rates distinguish period and basis (gross/net, annual/monthly, etc.). Preserve the original value and unit in the payload. A property with a declared unit requires an identical normalized unit for new claims; compatible-but-different units are rejected rather than silently stored with the wrong magnitude. Partial/approximate values and ranges preserve their precision; comparisons use the normalized start/end and never invent a point estimate.

### Unknowns, negatives and uncertainty

“No salary” is not the same as “salary unknown,” “not disclosed,” “not applicable,” “estimated €5,000,” or “€4,000–€6,000.” Absence of an assertion is unknown by default. Explicit negation or known absence is a proposition/assertion. Undisclosed and inapplicable are explicit statuses when supported. Estimates and uncertainty are assertion qualifiers or bounded values; do not use zero or SQL NULL as a substitute for these semantics. Distinguish an open interval endpoint from an unknown endpoint.

### Temporal and spatial values

Support local date separate from instant, explicit timezone where needed, calendar durations separate from elapsed seconds, partial dates and approximate boundaries. Preserve the wording of relative dates in evidence. Geographical values may be coordinates, region references or textual descriptions; do not infer coordinates from a name without evidence. A value's precision must match its components: a year cannot claim day precision. Instants must be real calendar dates with an explicit offset; they are canonicalized to UTC for equality and hashing.

See [time and provenance](time-and-provenance.md), [relations and assertions](relations-and-assertions.md) and [storage](../03-data/postgresql.md).
