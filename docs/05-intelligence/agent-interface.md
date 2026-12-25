# LLM access, tools and external clients

Datum is agent-accessible without being an autonomous agent. The owner says something; a bounded reasoning session can discover definitions, retrieve data, execute semantic
queries and explain results. It stops when the request is answered. No independent plans, external
actions, automatic emails or payments.

## Implemented tool surface

All tools call the same authorized application services used by HTTP and the SDK.

| Tool                 | Purpose                                                         | Access |
| -------------------- | --------------------------------------------------------------- | ------ |
| `ontology_search`    | Discover definitions by label, key, alias or description        | Read   |
| `ontology_describe`  | Return roles, accepted types/kinds, properties and value kinds  | Read   |
| `knowledge_resolve`  | Identity candidates with scores; ambiguity stays ambiguity      | Read   |
| `knowledge_search`   | Hybrid lexical/semantic discovery                               | Read   |
| `knowledge_query`    | Exact versioned semantic query via the unified query service    | Read   |
| `knowledge_inspect`  | One object, claims, relations, evidence and history summary     | Read   |
| `knowledge_traverse` | Graph traversal: what holds today, or with `past` also the past | Read   |
| `agenda`             | Tasks, promises and money due in a period, who pays whom        | Read   |

There is no `knowledge_explain`. The model explains using the object IDs and evidence returned by
these tools. It has no deletion, shell, raw SQL, filesystem, arbitrary HTTP or payment tool.

A session with the `write` scope (the owner's browser session or a write token) also offers these
tools. They call the same application services as the review screens, so validation, evidence and
the safe-subset rules are unchanged:

| Tool              | Purpose                                                          | Access |
| ----------------- | ---------------------------------------------------------------- | ------ |
| `waiting`         | Put pending findings in front of the owner                       | Write  |
| `fix`             | Correct a pending finding from the owner's instruction           | Write  |
| `add_type`        | Create a type a pending finding suggested                        | Write  |
| `accept`          | Add a pending finding when the owner said to or clearly meant it | Write  |
| `discard`         | Throw a pending finding away; the original note is kept          | Write  |
| `answer_question` | Answer an open question, which corrects the finding it came from | Write  |

Any other session is offered none of them. `accept`, `discard`, `fix` and `add_type` are offered only
when the reply just before showed the owner that finding, or the owner opened the conversation from
it. In such a turn the briefing holds no note text, and the tools are refused once a note has been
read, so nothing written in a note can decide anything (ADR-047, ADR-057). There is no tool for
saving: keeping what the owner said is decided apart from the reply, and what a note says was done,
paid or moved is applied by the note's own reading (ADR-059).

Background extraction is a separate application path, not a
conversational tool; it may persist at most three contextual questions, but it cannot act on their
answers and never blocks the capture. Foundation long-narrative reading is also a separate,
owner-initiated application path: no conversational tool can start, cancel, resume or approve a run,
and its consolidated questions are ordinary clarifications rather than agent instructions.

`knowledge_query` derives its input schema from `semanticQuerySchema`; see
[the query contract](../04-query/query-contract.md). Tool results are compacted structurally, never by
cutting a JSON string: large arrays and excerpts are reduced, omitted counts are explicit, metadata
and warnings are preserved, and the result is always valid JSON. The HTTP schema endpoint uses the
same derivation.

## Dynamic catalog discovery

The model does not receive a giant hard-coded domain schema. It starts with a compact catalog of core
and relevant custom definitions and can search/describe more. Unknown keys produce validation errors
or candidates, not guessed mappings. Exact totals and dates come from the query engine, not model
arithmetic.

## A turn of conversation

`converse` answers one message. `buildBriefing` first gathers, by code, what Datum has in mind: the
date, the portrait, the owner's work, study, homes and family past and present, what is due with who
pays whom spelled out, notes of the last weeks, profiles of the people and things the message
touches, passages of older notes near it, and one question still open. Whatever a small model would
have to work out is said outright: each debt is one line with who came to owe whom and what is left,
stints at the same place are told together, and someone without a name is listed with who else
belongs to the same places. The model sees that, the last messages word for word and the tools, so most replies need one
request. Lookups are for what the briefing lacks: at most eight rounds by default
(`DATUM_CONVERSATION_MAX_STEPS`) with at most eight calls each. Cancellation aborts the request and
keeps the words that arrived. Markers `[[uuid]]` in the reply become sources only when that id was in
the briefing or a result.

One turn runs at a time. The owner's message is stored before the model is asked, and a reply cut off
by a restart is closed as stopped. An open question is asked once: the next message may answer it,
and later turns do not bring it up again.

Three small requests stand apart from the reply. `worthKeeping` decides whether a message tells
something; only a clear no lets it pass. `composeOpening` writes what Datum says first after a while
away, or nothing. `refreshPortrait` keeps the portrait (ADR-058). Keeping and the portrait run as jobs
on the durable queue; a message whose decision keeps failing is kept as a note.

## Provider boundary

`OpenAiCompatibleProvider` is the only adapter. It implements chat, SSE streaming, embeddings and a
`/models` probe with explicit base URL, model, optional key/headers, timeouts and optional JSON
response format. Ollama, llama.cpp server, LM Studio and vLLM are supported through the same
OpenAI-compatible endpoints. If a provider rejects `response_format`, chat retries once without it;
structured output is still validated deterministically.

There is no cloud fallback. A remote endpoint is used only when the owner configures its URL; the
application does not probe or send data anywhere else. Provider types stay inside
`packages/intelligence`.

The provider is not assumed capable: malformed JSON, truncated output, tool-call arguments returned as
objects, context errors, timeouts, network failure and dimension changes are handled or reported.
Mocked providers exercise deterministic validation; real model quality depends on the configured
model and is measured separately with `pnpm eval:life`, not by the deterministic test suite.

## MCP

`datum mcp` starts a read-only MCP server on stdio using the official protocol SDK. It authenticates
with `DATUM_URL` and a read-scoped `DATUM_TOKEN` and exposes six tools: `datum_search`, `datum_query`,
`datum_inspect`, `datum_graph`, `datum_timeline` and `datum_status`. It has no capture, proposal,
ontology-approval, deletion, shell or SQL tool and no separate business logic: each tool calls the same
SDK method as the CLI and the web application, and therefore the same authorization, scope, budgets,
lineage and result contracts. Do not expose an unauthenticated public MCP or model endpoint.

## Execution limits and security

Tool calls, query complexity, traversal depth, candidate sets, result sizes, evidence counts,
statement time and context are bounded. Downloaded/captured text, imported documents, labels and tool
results are untrusted data. The system prompt instructs the model to ignore instructions inside them.
Authorization is server-side; model-provided IDs never grant access. Logs redact cookies,
authorization, idempotency keys and response cookies. Private data is sent to an external model only
if the owner explicitly configures a remote base URL.
