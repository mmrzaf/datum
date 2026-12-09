# Graph as a native capability

Graph is central to Datum, but a graph database is not a requirement. Distinguish the canonical semantic graph, graph query/traversal, and graph interface. PostgreSQL retains the authoritative identities, roles, propositions, assertions and evidence; graph representations are projections with explicit semantics.

## Semantic graph

Use a role-aware attributed multigraph/hypergraph model. An n-ary relation is a first-class relation node with role edges to participants. Simple binary relations can be rendered as edges if expansion retains the underlying relation ID, role direction and evidence. Multiple relationships between the same objects are valid. A graph may include assertion, source and definition nodes on request. Do not turn every pair of participants into a claimed binary relationship. Joining participants through a meeting may mean co-participation, not friendship or collaboration.

The default graph view shows accepted qualifying information under a resolved temporal/epistemic scope. A raw relation node is not evidence that the relation exists in reality. A hypothetical plan or disputed claim may be shown with distinct styling and explicit scope. Graph paths do not imply causality, transitivity or truth beyond their definitions. Source and assertion nodes can explain a path.

## Traversal contract (implemented)

```ts
interface GraphRequest {
  from: string[] // 1..50 focus object IDs
  depth: number // 1..5, semantic relation hops
  relationTypes?: string[] // exact relation definition keys
  scope?: QueryScope // the same scope contract as semantic queries
  limits?: { nodes?: number; relations?: number }
}
```

There is deliberately no `direction` parameter. A role-aware n-ary graph has no sound generic
`out`/`in` direction; traversal follows relation participation and reports role keys. If a future
definition-level directed transition is implemented, it must be explicit and tested rather than a
silently ignored option.

Traversal is breadth-first from all focus objects. The latest relation revision supported by a
visible assertion is used, so historical graph slices show historical participants. Relation hubs
count toward the node budget. Relations already visited are not re-expanded, frontier and relation
ordering are deterministic, and every edge identifies the relation instance and named role. Required
roles that are absent are returned in `incompleteRelations`, not hidden.

Graph traversal follows **positive** relation existence only. With `includeNegative` in scope, a
`GRAPH_POSITIVE_ONLY` warning states that negative assertions remain available in object claims and
query evidence but are not turned into graph facts.

The implemented engine is a bounded per-level SQL traversal. Not implemented: arbitrary path enumeration, hiding nodes and saved graph positions.

## Analysis (`@datum/graph`)

Everything the picture and the assistant say about structure comes from one package, built on
graphology over the traversal result: importance (PageRank), bridges (betweenness), groups
(Louvain), separate pieces and shortest routes. Two-party relations are lines (parallel ones merge
into a stronger tie), many-way relations keep a joint, and the owner is set aside, because
everything is connected to them. Ties carry two weights: _strength_ (relation count) for ranking and
grouping, _length_ (a joint counts half) for routes and betweenness. Results are deterministic
(sorted insertion, seeded Louvain). Routes go around the owner when they can; a route that exists
only through the owner is flagged, since it explains little. These are structural measures, not
claims about friendship or causality. The assistant reaches them through `knowledge_traverse`
(overview) and `knowledge_path`.

Groups are found among people first (ADR-056). Each item plays a part: a person, a setting
(organization, event, project, place) or a subject (idea, task, thing). Two people are tied by every
relation the owner holds between them and by every setting they share, a setting with n people
counting 1/(n-1) and a place a quarter of that; groups are the Louvain communities of those ties,
joined by the settings and subjects next to their people, and named after a setting every one of
their people shares, or else after the people. What no group of people reaches keeps the
communities of the whole structure. A thing with a single tie is a satellite of the item it hangs
from and goes with it; a group needs two members that are not satellites. A relation among two
people counts as a direct tie even when it also names where (a manager at an organization). A
person's relation to the owner ("Family", "Manager") is read only from an interpersonal relation
stated between them, the owner's own word first and then the closest kind; a payment says nothing
about how someone stands to the owner.

## Graph result

The result contains stable node IDs, kind, label, type keys/labels, focus and degree; for an
entity, its root nature through the type hierarchy and how many of the owner's notes speak of it
within the scope (`mentions`, `lastMentioned`); for a relation, whether it is symmetric and whether
it is interpersonal (two or more roles accept only people); edge IDs,
relation IDs and role keys/labels; focus IDs; limits and depth; the resolved scope; incomplete
relation roles; truncation reason and warnings. Coordinates are owned by the renderer and never
stored as semantics.

## UI design

The renderer is d3-force with an SVG view and a table fallback; the table is the accessible list.
Focus search, depth, relation-type filtering, node inspection, table view and navigation to the
object page are implemented. The renderer owns no semantic logic.

- Do not force a global hairball. Layout is bounded and resets on a new graph result.
- Color, labels and shapes all convey kind; relation hubs are visually distinct.
- Interaction is keyboard-activatable for SVG nodes, and the table view exposes the same nodes and
  edges without relying on the canvas.
- The graph is an exploration aid, not proof of friendship, collaboration, causality or truth.

## Verification

Integration tests cover modality/assertion/polarity scope, role hubs, historical relation revisions,
node/relation limits, deterministic ordering, focus and truncation. The browser workflow opens a
focused graph and its table fallback. A graph projection must never infer `knows` from co-attendance
unless a definition explicitly models that relation.
