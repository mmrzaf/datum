# Query contract

**Status: implemented v1.** The authoritative schemas are in
`packages/contracts/src/query.ts` and `packages/contracts/src/epistemic.ts`; the compiler is
`packages/query/src/compiler.ts` (with `compile-expression.ts` and `sql-fragments.ts`).
`GET /api/query/schema` and the `knowledge_query` AI tool derive their JSON Schema from the same
Zod contract. Examples in this document are executable shapes, not a separate pseudo-language.

## Execution model

Every semantic query runs inside one `REPEATABLE READ, READ ONLY` PostgreSQL transaction. Catalog
loading, scope resolution, row selection, object labels and evidence therefore see one MVCC snapshot.
A query knows:

- **valid time** (`validAt`, or `validFrom`/`validTo`, resolved to one inclusive day range). One
  bound alone reaches from it to today; beyond today it is open, so `validTo` in the past means
  "anything up to then";
- **knowledge cutoff** (`knownAt`: `current`, a changeset sequence, or a timestamp);
- **assertion visibility** (`accepted`, `unverified`, or `all`, plus `includeRetracted`);
- **modality** (`actual`, one named modality, an array, or `any`);
- **polarity** (`includeNegative`);
- **unknown validity** (`includeUnknownValidity`);
- **perspective** (`owner` or `everyone`): whose claims count.

The default is the owner's accepted, positive, actual claims that overlap today, with unknown
validity included. A claim with no asserter is the owner's. What someone else said stays theirs,
visible with `perspective: 'everyone'`, until the owner adopts it, which records the owner's own
claim with the other person as the one who reported it (ADR-055).

A historical query loads definitions as they were at the cutoff. It does not reinterpret historical
data with later ontology revisions. Object labels are current names (there is no historical alias
revision series); results carry a `CURRENT_LABELS` warning when this matters.

## Shape

```ts
interface SemanticQuery {
  version?: 1 // the default
  patterns: Pattern[] // max 30
  where?: Expression
  select: Projection[] // 1..40
  groupBy?: string[] // selected projection aliases
  aggregates?: Aggregate[]
  distinct?: boolean
  orderBy?: { by: string; direction: 'asc' | 'desc' }[]
  limit?: number // 1..500
  cursor?: string
  scope?: QueryScope
  search?: {
    query: string
    bind: string // must name an entity pattern
    mode: 'lexical' | 'semantic' | 'hybrid'
    limit?: number
  }
}
```

`ParsedSemanticQuery` is the output type after Zod defaults are applied; API/SDK/tool input uses the
input type, so omitted defaults are accepted.

## Patterns and terms

```ts
type Term =
  | { kind: 'var'; name: string }
  | { kind: 'object'; id: string }
  | { kind: 'me' }
  | { kind: 'value'; value: Value }

type Pattern =
  | {
      kind: 'entity'
      bind: string
      types?: string[]
      includeSubtypes?: boolean
      unclassified?: boolean
    }
  | {
      kind: 'relation'
      bind?: string
      type: string
      includeSubtypes?: boolean
      roles: Record<string, Term>
    }
  | { kind: 'property'; subject: Term; property: string; value?: Term }
```

- Entity patterns bind an `entities` row. Type filters use the runtime ontology; `includeSubtypes`
  means descendants of the named type, not its ancestors. `unclassified` requires no visible positive
  classification.
- Relation patterns bind the latest relation revision supported by a visible assertion per relation.
  Historical queries therefore read the participants that existed in that revision, not present-day
  participants. `roles` matches named participant roles; a role term may be an object, `me`, a
  variable or a literal value. A variable that only roles name is bound by taking part: add an entity
  pattern for it when its type matters.
- Patterns must be linked to each other, through shared variables, a shared object or a comparison
  between them. Unlinked patterns would pair everything with everything, so the query is refused.
- Property patterns require a visible positive property assertion. `value` may filter a literal,
  object reference or `me`.

## Expressions

```ts
type Expression =
  | { kind: 'and'; args: Expression[] }
  | { kind: 'or'; args: Expression[] }
  | { kind: 'not'; arg: Expression }
  | { kind: 'compare'; op: ComparisonOperator; left: Operand; right: Operand }
  | { kind: 'text'; term: Term; query: string }
  | { kind: 'exists'; pattern: PropertyPattern }

type Operand =
  | Term
  | { kind: 'property'; subject: Term; property: string }
  | { kind: 'label'; term: Term }
  | { kind: 'types'; term: Term }
  | { kind: 'list'; values: Value[] }
```

- Operators: `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `contains`, `startsWith`, `in`, `before`, `after`. Unsupported operator/operand combinations fail with `QUERY_INVALID` or
  `UNSUPPORTED`; they are not silently ignored.
- `text` matches the object's label case-insensitively. It is not full-text source search; use
  `search` or `knowledge_search` for discovery.
- Property comparisons use typed columns. Partial dates compare by their normalized start; monetary
  and quantity comparisons require the same currency or unit.
- `types` compares an object's classification key array with a list of type keys. `contains` means
  "has all of these types"; `eq`/`ne` are array equality.
- `exists` is a correlated property-existence predicate. Negation of an assertion is represented by
  polarity in scope, not by treating a negative claim as a positive fact.

## Projections and aggregates

```ts
type Projection =
  | { kind: 'object'; term: Term; as: string }
  | { kind: 'label'; term: Term; as: string }
  | { kind: 'types'; term: Term; as: string }
  | {
      kind: 'property'
      subject: Term
      property: string
      as: string
      aggregate: 'collect' | 'first' | 'min' | 'max'
    }
  | { kind: 'role'; relation: Term; role: string; as: string }
  | { kind: 'period'; relation: Term; as: string }
```

- `object` returns an `ObjectRef` in `data` and in the `objects` map.
- `types` returns visible positive classification keys.
- `property` collects positive visible values, newest assertion first. `first` means the most recently
  asserted value; `min`/`max` use numeric ordering with deterministic tie-breaking. These operations
  are not temporal “latest valid” shortcuts.
- `role` returns a JSON array of `{ objectId, value }` bindings for the relation revision bound by the
  pattern (or the latest visible revision for a fixed relation object). Role values are references,
  not invented pairwise edges.
- `period` returns `{ from, to }` for a connection at the precision they are known, without the ends
  that are not known. What has ended is outside the default scope of today; set `validFrom` to reach it.
- Aggregates are `count`, `countDistinct`, `sum`, `avg`, `min`, `max`. `sum`/`avg`/`min`/`max` require
  an integer or decimal property. Money, rates and quantities are rejected because summing across
  currencies or units is ambiguous; use the financial summary or group explicitly. `countDistinct`
  over a multi-valued property is rejected as ambiguous.
- `groupBy` refers to selected projection aliases; aggregate-only queries group by all selected
  non-aggregate projections.

## Ordering and pagination

Ordering is deterministic: requested `orderBy` aliases first, then every remaining selected alias as
an ascending tie-breaker with `NULLS LAST`. Offset pagination is not used without a pinned snapshot.

A cursor contains the offset, a query/scope/catalog/search/index-generation fingerprint, the resolved
validity range and the knowledge sequence. The next page reuses that cutoff, so concurrent inserts and corrections do
not shift the dataset. Extraction of a newer revision is invisible to the pinned page. A cursor is
rejected with `STALE_CURSOR` when:

- the query, scope, search candidate set or catalog hash changed;
- the requested knowledge cutoff does not match the cursor;
- any permanent deletion occurred after the cursor snapshot.

Pagination is offset-based within the pinned snapshot. Search candidate sets are pinned by hash; if
semantic candidates change, restart rather than silently mixing sets.

## Result

`QueryResult` contains `data`, `objects`, `evidence`, `lineage`, `warnings` and `metadata`:

- `metadata.snapshot`: sequence, ISO `knownAt`, numeric `catalogRevision` (the highest catalog changeset
  sequence), `catalogHash`, and whether it is current.
- `metadata.resolvedScope`: the resolved validity dates, assertion/modality/polarity/unknown-validity
  choices and `knownAtSeq`.
- `completeness`: `partial` whenever a search candidate stage is involved or candidates were capped;
  `complete` only for exact recorded data under the resolved scope.
- `warnings`: stale-label warnings, candidate caps, semantic fallback, evidence caps, negative
  assertion clarification and limit clamping.

`lineage` is aligned with `data`. Each row lists the visible assertions that contributed to it and
groups them by the pattern, projection or aggregate that used them. `evidence` contains only those
assertions' evidence. It is not a collection of every excerpt that mentions a returned object. Each
item includes `assertionId`, `assertionRevisionId`, `subjectId`, `definitionKey`, source revision,
excerpt and span. A historical query returns the evidence that supported the historical revision, not
evidence added later. Filter expressions constrain selection and are not presented as proof of a
projected value.

## Search requirement

`search` is a required candidate stage, not a hint. `runSemanticQuery` resolves lexical and optional
semantic entity candidates inside the same repeatable-read snapshot as execution; the query embedding
is computed before the transaction. If candidates cannot be prepared, execution fails rather than
matching every row. `completeness` is `partial` for any search-filtered query.

Projected rows are distinct bindings of the variables the result uses, so an unused relation join
cannot duplicate an entity or inflate an aggregate. `distinct: false` explicitly requests bag
semantics.

## Saved views

Saved views execute through the same `runSemanticQuery` service. Graph and timeline presentations are
projections of the returned rows:

- an empty result remains empty;
- graph focus is limited and explicit, with a warning when truncated;
- timeline filtering happens inside the timeline query, not after an unrelated global limit;
- query scope is passed through to graph/timeline where the presentation supports it.

## Errors

Typed query errors include `QUERY_INVALID`, `UNSUPPORTED`, `STALE_CURSOR`, `DEFINITION_NOT_FOUND` and
`DEFINITION_INVALID`. SQL errors are never returned to clients. Statement timeout and row limits are
enforced by the server.
