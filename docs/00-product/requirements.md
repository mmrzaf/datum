# User experience requirements and use cases

## Priorities

The following are baseline product priorities. Delivery can be incremental; implementation order is in the [roadmap](../08-delivery/roadmap.md).

| Priority  | Capability                           | Observable behavior                                                                                     |
| --------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Essential | Unstructured text capture            | One input box, save succeeds independently of interpretation.                                           |
| Essential | Structured, connected information    | Typed entities/relations/assertions, not only text search.                                              |
| Essential | Inspect and correct                  | Every interpreted item exposes meaning, source and relevant history; corrections use commands.          |
| Essential | Retrieve and use                     | Filter, join, traverse, aggregate and search with appropriate semantics.                                |
| Essential | Self-hosted data ownership           | No mandatory external runtime calls; backup, export, restore and delete.                                |
| Essential | Controlled evolution                 | Unknown information is accepted without requiring new code or schema; ontology changes reviewed.        |
| Important | AI-assisted capture                  | Local model proposes a validated change set; uncertainty is visible.                                    |
| Important | Foundation context ingestion         | One long narrative is preserved, read in bounded resumable sections and integrated into the same model. |
| Important | Conversational queries               | AI discovers runtime ontology and calls a bounded query engine.                                         |
| Important | Graph exploration                    | Contextual, role-aware graph traversal and UI, with links to evidence.                                  |
| Important | Reusable views                       | Saved queries drive tables, timelines, filtered graphs and dashboards.                                  |
| Later     | Sophisticated inference and analysis | Explicit rules and evidence-grounded synthesis; no autonomous work.                                     |

## Six kinds of value

1. Personal memory: remember people, experiences, places, conversations and changes.
2. Life management: manage tasks, promises, obligations, plans and finances.
3. Personal knowledge: connect concepts, skills, questions, research and sources.
4. Ideas and opportunities: explore possibilities, collaborations and unfinished ideas.
5. Self-understanding: inspect patterns in decisions, habits, priorities and changing beliefs without treating interpretation as fact.
6. Decision support: bring together relevant information on demand, while the owner makes decisions.

These are use cases over one model, not six mandatory app modules.

## Representative workflows

| Workflow               | Example input                                              | Useful outcome                                                                            |
| ---------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Establish history      | A multi-page biography, journal or pile of notes.          | Preserved source, recurring identities, historical claims and few consolidated questions. |
| Capture person         | “Met a robotics engineer, forgot his name.”                | Provisional identity, meeting event, reported expertise; resolve later.                   |
| Update a state         | “Paid that electricity bill.”                              | Resolve the obligation; link payment and update computed balance, or ask which bill.      |
| Learn                  | “I learned how Rust ownership prevents certain errors.”    | Concept, source and understanding; no automatic claim of mastery.                         |
| Record an idea         | “Maybe build property-management SaaS.”                    | Idea with modality and context, linked to relevant knowledge.                             |
| Record a decision      | “Chose A over B because I believed X.”                     | Decision, alternatives, rationale and historical belief, not hindsight replacement.       |
| Connect external world | “A regulation may affect this project.”                    | Reported change and possible impact, not an automatically verified legal conclusion.      |
| Correct                | “Actually, he moved in September, not October.”            | New knowledge revision; preserve earlier belief and occurrence uncertainty.               |
| Query                  | “Who do I know with relevant embedded-systems experience?” | Role-aware traversal, exact filtering and optional semantic ranking with evidence.        |
| Review                 | “What commitments are open?”                               | Reusable query, incomplete dates surfaced, no autonomous reminders.                       |

## Usability rules

Capture cannot be blocked by missing semantic structure. Do not require a separate manual database entry for each extracted detail. Do not require approval of every low-risk assertion. Keep the original text accessible, and make pending interpretation and conflicts visible. Offer manual structured editing when that is faster than natural language. Treat unknown and approximate information naturally; don't invent a date or force a category.

Do not make the user learn a query language to access ordinary information. Expose visual filters and natural-language questions, and allow advanced query editing for power users. Preserve view configuration and navigation context. Tables, graph, timelines and conversation should lead back to the same object pages. Keep graph displays bounded, useful and readable rather than a global hairball.

## Information domains

Identity and personal circumstances; people and relationships; organizations; locations; possessions and resources; events and observations; knowledge, research and learning; ideas; projects; goals and plans; tasks, commitments, deadlines and obligations; finances; decisions; opinions, emotions and preferences; relevant external developments. New domains should emerge without requiring a bespoke database schema for every concept.

## Non-functional requirements

- Capture remains available without AI. All canonical changes are transactional and validated.
- Exact results must be honest about scope, incomplete data and conflicting assertions.
- No raw SQL or unrestricted filesystem access for an LLM.
- No runtime dependency on external cloud providers by default. Local model and embedding providers are configurable and replaceable.
- Data can be read and exported independently of a model or the web interface.
- Reliable migrations, tested restoration, deletion including derived artifacts, and auditable change history are core requirements.
- No blanket latency promises until measured on representative hardware. Prefer immediate durable capture, responsive bounded browsing, cancelable expensive queries, and streaming AI responses.

## Deferred decisions

Exact review thresholds, supported ontology editing UX, first domain packs, auth model for multi-device access, local inference model, and graph presentation library validation remain open. See [open questions](../09-decisions/open-questions.md).
