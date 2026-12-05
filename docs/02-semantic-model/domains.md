# Domain modeling patterns

**Proposed** starter patterns, not a mandatory exhaustive schema. Introduce only what enables real scenarios. Most use cases can be modeled with the meta-model and runtime definitions; stronger domain operations require deterministic semantics.

| Domain                   | Semantic building blocks                                                                    | Useful operations                                                |
| ------------------------ | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| People and relationships | Person/organization identity, aliases, role-based employment, interaction and participation | Resolve contact, explore expertise, historical relationships     |
| Experiences              | Event, occurrence, participants, place, source, observations                                | Timeline, event details, conversations by person/project         |
| Knowledge                | Concept, claim, explanation, source, learning event, related concepts                       | Search, compare claims, trace sources, find related knowledge    |
| Ideas and opportunities  | Idea identity, possible outcomes, requirements, context, related concepts                   | Compare ideas, find supporting experience and contacts           |
| Projects                 | Intentions, objectives, resources, activities, dependency relations, decisions              | Current status, blocked items, links to knowledge                |
| Tasks and commitments    | Intended action, obligor, beneficiary, condition, due target, status assertions             | Open commitments, overdue with explicit date policy, completion  |
| Financial obligations    | Creditor/debtor roles, currency, amount, terms, payment allocations                         | Exact unpaid balance, totals by currency, incomplete records     |
| Decisions                | Alternatives, selected option, rationale, assumption assertions, decision event, outcome    | Reconstruct why a choice made sense at the time                  |
| Internal world           | Perspective-bearing opinion, emotion, preference, belief, context                           | Review changing beliefs without treating them as objective facts |
| Relevant external world  | External event/claim, source, relation to projects or interests, possible impacts           | Explore effects, distinguish reported facts from hypothesis      |

## Strong versus light constraints

A thought can remain an unstructured source with optional semantic links. An idea may be loosely structured. A meeting can lack participants or exact date. An appointment with a concrete time must distinguish timezone and recurrence. A debt used in a precise balance calculation needs currency, accepted amount and qualifying payment allocation. Validation intensity depends on use, not the prestige of the concept.

### Financial example

An invoice and a debt can specialize a `FinancialObligation` concept if their meanings share relevant properties. An obligation is a referable relation or entity with debtor/creditor, accepted principal/amount, currency, due target and related payments. Payments are events/transactions with amounts and currency; allocation links payments to obligations. Partial repayments reduce balance only when allocation is accepted and amounts are compatible. Avoid double counting a payment mentioned twice. Do not add across currencies; disclose omitted/ambiguous/incomplete obligations and conflicting records. A settled status can be derived from a verified balance or an explicit accepted report, but don't equate the two without a policy.

A capture “I owe John something” is saved even before the amount is known. A report “paid that bill” is resolved to the existing obligation or stays pending. Definitive calculations require enough validated information; the application may show known subtotal and incomplete count. Interest, refunds, accounting conventions and currency conversion are deferred until needed and specified.

### Commitment example

“I promised David to send research by Tuesday if he confirms the meeting” contains an obligation with obligor, beneficiary, intended action, conditional activation, target and supporting source. “Done” must resolve a specific commitment; a status transition may reference a completion event. Unknown dates and unconfirmed conditions remain visible. No autonomous reminders or execution is implied.

### Learning and decisions

“I learned that small manufacturers struggle with inventory” is a learning event and a reported general claim, not verified evidence that every manufacturer struggles. The owner may hold a belief about a concept; later sources can challenge it. “I chose A because I assumed X” links a decision to the exact earlier assertion/revision, so hindsight doesn't rewrite rationale. A new interpretation can be added separately.

## Domain packs

A domain pack is an optional collection of definitions, validation profiles, explicit computations and saved views. It should not own a parallel store. Implement a domain command when semantics require an atomic operation (allocate payment, complete commitment), and generic commands for ordinary assertions. Do not build a generic plugin platform in v1. A graph, CRM-like page, financial table, project view and journal all remain projections over the shared model.
