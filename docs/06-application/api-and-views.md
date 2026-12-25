# Application API, SDK and projections

## One application boundary

Fastify HTTP routes are thin adapters around application services. The React SPA, CLI, SDK, internal AI and future integrations share versioned command/query contracts, authorization and semantic rules. Avoid endpoint-specific business logic and direct client database access. A read-only local SDK can be a thin typed wrapper over API or application interface. The browser does not import server/database/provider modules.

## Application capabilities

| Capability        | Examples                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture           | save source, continue a thread, link context objects, get attempt status, retry; long input routes to Foundation                            |
| Foundation        | start a preserved long narrative, inspect progress, cancel, resume, re-read                                                                 |
| Clarification     | list open questions, answer as a new observation, dismiss                                                                                   |
| Trail             | recent captures with attempt, proposal, safe-application and question state                                                                 |
| Brief             | deterministic due work, waiting decisions, recent captures and resurfacing                                                                  |
| Change proposals  | validate, preview, approve, reject, edit, integrate changeset                                                                               |
| Object inspection | get object summary/detail, dossier, provenance, relevant revisions and evidence                                                             |
| Understanding     | possible connections for an object or the Inbox, confirm / not true / later, start Reflect                                                  |
| Calendar          | read-only ICS feed of open tasks, promises and obligations                                                                                  |
| Query             | execute AST with cursor snapshots; no arbitrary SQL or AI plan                                                                              |
| Retrieval         | lexical/semantic search, resolve identity, fetch source spans                                                                               |
| Graph             | bounded role-aware traversal with scope, limits, truncation, how each connection is held and the possible connections among the drawn items |
| Ontology          | discover, describe, propose, approve, map and revise definitions                                                                            |
| Saved views       | create/edit/delete saved query/config, run through the shared query service                                                                 |
| Writing           | build one bounded owner dossier, generate a Markdown article from a prompt, optionally save it as a source                                  |
| Data management   | export, import dry-run, deletion preview/commit, operational status, job list/retry/cancel                                                  |

Define runtime request/response schemas in `contracts`, not route-specific duplicate DTOs. Use discriminated outcomes for expected errors. Server sets actor/owner, time, permissions and correlation IDs. Mutations include idempotency key and expected revisions where needed. Queries carry budgets and stable scope. Streaming AI output uses an explicit event contract (text delta, tool progress, structured result, review required, completion, safe error) with cancellation. No model-specific protocol in public core contracts.

### Foundation endpoints

| Method and path                       | Purpose                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `POST /api/foundations`               | Store one narrative source and create its first reading run                |
| `GET /api/foundations`                | Recent runs with status, progress and aggregate results                    |
| `GET /api/foundations/:id`            | Run detail: brief, segments, consolidated proposals, questions, identities |
| `POST /api/foundations/:id/cancel`    | Stop the current reading; completed sections stay durable                  |
| `POST /api/foundations/:id/resume`    | Continue from the first unfinished section                                 |
| `POST /api/foundations/:id/reprocess` | Create a review-only new generation over the same preserved source         |

The start request contains `text`, an optional `title`, optional context object IDs, timezone,
locale, and an optional `roster`. A roster is `{version: 1, entities: [...]}`; each entity has a
label, one or more entity types, up to ten aliases and an optional description, plus an optional
stable key. The roster is validated before the source is captured, then created or reused in one
atomic changeset before the first section is read. `POST /api/foundations/:id/reprocess` accepts the
same optional roster body. The roster identities become authoritative for that reading; new names
remain review material. In the web app, Settings → Data → Foundation narrative provides the same
narrative and roster file inputs.

```json
{
  "version": 1,
  "entities": [
    {
      "key": "mira",
      "label": "Mira",
      "types": ["core.person"],
      "aliases": ["Mira"],
      "description": "The owner's sister."
    }
  ]
}
```

The response returns the source, revision, thread and run IDs plus the planned section count. The
request is idempotent under `Idempotency-Key`; replay returns the existing source and run rather than
duplicating them. The API never streams model text for Foundation. Progress and results are pollable
durable state, so closing the browser does not stop the requested reading. The SDK exposes the same
operations as `startFoundation`, `foundations`, `foundation`, `cancelFoundation`, `resumeFoundation`
and `reprocessFoundation`.

`POST /api/captures` accepts an optional `recordedAt` (ISO 8601 with offset) for a note written
earlier than it reaches the server, such as an offline capture or a dated import. Interpretation
resolves relative dates ("today", "next Monday") against that time; a time in the future is refused.

A normal `POST /api/captures` with roughly 30,000 characters or more returns `interpretation:
"foundation"` and a `foundationRunId`; the source is already stored and the run is queued. This is the
same lifecycle, job queue and contracts as an explicit Foundation start, not a second ingestion path.

### Conversation endpoints

| Method and path                             | Purpose                                                           |
| ------------------------------------------- | ----------------------------------------------------------------- |
| `GET /api/conversation?before=&limit=`      | Messages, newest page first, each with the note it became         |
| `POST /api/conversation/messages`           | Say something; the reply streams as server-sent events            |
| `POST /api/conversation/messages/:id/again` | Answer the last message again                                     |
| `POST /api/conversation/stop`               | Stop the reply being written, keeping its words                   |
| `POST /api/conversation/open`               | Let Datum speak first after a while away, or return nothing       |
| `POST /api/conversation/messages/:id/keep`  | Keep a message as a note, or let its note go                      |
| `DELETE /api/conversation/messages/:id`     | Remove a message, its reply, its note and everything read from it |
| `GET /api/portrait`                         | The lines about the owner with the words they rest on             |
| `POST /api/portrait/refresh`                | Read the new notes now                                            |
| `POST /api/portrait/lines/:id/reject`       | "Not right": remove a line for good                               |

The stream carries `said` (the stored message), `looking`, `text`, `change` and at the end `reply` (the
stored reply). Leaving the page does not stop the reply. Saying something needs the `propose` scope;
settling findings, speaking first, keeping and removing need `write`. The conversation and the
portrait are part of the export.

### Brief, dossier and provenance endpoints

| Method and path                      | Purpose                                                            |
| ------------------------------------ | ------------------------------------------------------------------ |
| `GET /api/brief?window=day\|week`    | Deterministic brief and resurfacing items                          |
| `GET /api/objects/:id/dossier`       | Open promises, obligations, related tasks and recent sources       |
| `GET /api/assertions/:id/provenance` | Revisions, evidence and competing current claims for one assertion |
| `POST /api/sources/:id/opened`       | Record local reading state for resurfacing; never edits the source |

The brief reads the same task, commitment, finance, review and source summaries as the application;
it never calls a model. `window=day` includes overdue and today's due work; `week` extends the
horizon to seven days. Resurfacing thresholds are fixed: unheard sources after seven days, overdue
promises after seven days, questions after fourteen and undecided proposals or unclassified
identities after seven. These are prompts to look, not canonical states.

Provenance returns the current statement, every assertion revision with its qualifiers, the evidence
attached to each revision and any competing current property claims. The dossier is scoped to one
object and only reads existing canonical records.

### Writing endpoints

| Method and path             | Purpose                                                            |
| --------------------------- | ------------------------------------------------------------------ |
| `GET /api/writing/dossier`  | Bounded whole-knowledge context built from accepted canonical data |
| `POST /api/writing/article` | Generate a Markdown article from a prompt and the owner dossier    |

The dossier is one readable context document: identity, people, organizations, projects, places,
relations, accepted facts, recent source titles, and completed Foundation briefs and section
summaries. It is bounded and may truncate; it is never written back as knowledge. The article route
uses the configured model and requires a write-scoped session or token. The generated Markdown is not
canonical knowledge; `save: true` preserves it as an uninterpreted document source. The same dossier
is available to the internal conversation as `knowledge_dossier` and to the read-only MCP server as
`datum_dossier`.

### Calendar feed

| Method and path                 | Purpose                                                     |
| ------------------------------- | ----------------------------------------------------------- |
| `POST /api/calendar/token`      | Rotate the calendar-only credential and return its URL once |
| `GET /api/calendar.ics?token=…` | Read-only ICS feed of open tasks, promises and obligations  |

`POST /api/calendar/token` requires the owner session or a write token. It revokes the previous
calendar link and stores only a hash of the new credential, scoped to `calendar`. The feed token
cannot authenticate any normal API route. The ICS feed uses `VALUE=DATE` all-day events with stable
UIDs and links back to the object lens; there is no write-back, no attendee data and no calendar
authentication beyond the unguessable URL.

### Processing endpoints

| Method and path             | Purpose                                                      |
| --------------------------- | ------------------------------------------------------------ |
| `GET /api/jobs?limit=50`    | Recent queued, running, succeeded, failed or cancelled jobs  |
| `POST /api/jobs/:id/retry`  | Reset a failed/cancelled domain operation and queue it again |
| `POST /api/jobs/:id/cancel` | Cancel active work and mark its domain record accordingly    |

These endpoints exist for diagnosis and deliberate recovery. The owner does not need to manage the
queue for normal use; a restart recovers in-flight work automatically.

## Query projections

A projection is a way to use information, not a separate silo. A saved query stores AST/version, catalog bindings, typed parameter definitions, optional current/historical scope and presentation configuration. A table view can render rows with columns selected by query. A timeline requires explicit occurrence/valid/recording/target mode. Graph view consumes role-aware graph result. An analytics view uses deterministic aggregates; chart formatting does not recalculate domain truth.

```ts
interface SavedQueryView {
  id: string
  name: string
  description: string | null
  query: SemanticQuery
  presentation: { type: 'table' | 'graph' | 'timeline'; timelineMode?: string }
  createdAt: string
  updatedAt: string
  lastRunAt: string | null
}
```

Saved views have no typed parameters or stored catalog binding in this release. They execute through `runSemanticQuery`; graph and timeline presentations are projections of the returned rows and never widen an empty or filtered result. Derived materialized projections are not used for definitive financial or temporal answers.

## UI integration

The brief endpoint feeds the coming-up list beside the conversation. The summary tab and provenance dialog live inside the object
sheet and page; the calendar link lives in Settings. None of these projections introduce a second source of
truth: they read canonical summaries and evidence.

The surfaces are `/` (Talk), `/notes`, `/you`, `/explore`, `/objects/:id`, `/inbox`, `/imports/:id`,
`/views`, `/ontology` and `/settings`. Any page accepts `?o=<id>` to open the object sheet. The object sheet and the object page use the same object-detail
contract. A capture can carry `threadId` and `contextObjectIds`; Notes shows the
resulting state without requiring a separate review workflow. A foundation run is a different,
explicitly requested workflow: one source, many bounded section checkpoints and one consolidated
review. Its proposals carry `ingestionRunId` so the Inbox can link back to the narrative rather than
showing one card per section. Pending review can be corrected textually with
`POST /api/proposals/:id/revise`, or cleaned deterministically with
`POST /api/proposals/:id/prune-invalid`: only blocking items are removed, every removal is retained
as a non-blocking diagnostic, and the original extraction remains available.

Use TanStack Router for focused IDs and shareable local routes and TanStack Query for cache/invalidation. Projection tables are rendered by the web app from the query result contract. API responses and client caches follow the same authorization boundary. On change set commit invalidate affected objects/views based on returned dependency keys or conservative scope invalidation. Do not keep independent mutable copies of domain state in components. Separate ephemeral UI state (layout, filters, selection) from canonical records. Query result cursors, scope and catalog version remain tied to the request. Avoid shared CDN caching of personal records.

## API evolution

Version stable wire contracts when breaking. Runtime ontology evolves independently; expose catalog discovery and compatibility warnings. Keep database table names and migration details private. API, SDK, CLI and the read-only MCP adapter share the same model. Avoid GraphQL as a replacement for semantic query engine; it may later be a transport if useful, but not a requirement. Authentication and authorization remain uniform across transports. See [reliability](../07-engineering/reliability.md) and [agent interface](../05-intelligence/agent-interface.md).
