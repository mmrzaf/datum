# LLM access, tools and external clients

Datum is agent-accessible without being an autonomous agent. The owner initiates a question or
capture; a bounded reasoning session can discover definitions, retrieve data, execute semantic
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

There is no `knowledge_explain`. The model explains using the object IDs and evidence returned by
these tools. It has no deletion, shell, raw SQL, filesystem, arbitrary HTTP or payment tool.

A session with the `write` scope (the owner's browser session or a write token) also offers these
tools. They call the same application services as the review screens, so validation, evidence and
the safe-subset rules are unchanged:

| Tool              | Purpose                                                          | Access |
| ----------------- | ---------------------------------------------------------------- | ------ |
| `remember`        | Save what the owner just said as a note and read it              | Write  |
| `open_items`      | List pending findings and open questions                         | Read   |
| `fix`             | Correct a pending finding from the owner's instruction           | Write  |
| `add_type`        | Create a type a pending finding suggested                        | Write  |
| `accept`          | Add a pending finding when the owner said to or clearly meant it | Write  |
| `discard`         | Throw a pending finding away; the original note is kept          | Write  |
| `answer_question` | Answer an open question, which corrects the finding it came from | Write  |

A read-only session is offered none of the write tools. `accept`, `discard` and `add_type` are refused in a turn that has already read notes with a `knowledge_*` tool. See ADR-047 for the decision and its limits.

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

## Reasoning loop

`runAsk` sends the question and a bounded conversation, then allows at most eight tool rounds by
default (`DATUM_ASK_MAX_STEPS`). Each round executes at most eight tool calls. Cancellation aborts the
provider request and the loop. The final answer must cite retrieved object IDs as `[[uuid]]`; the UI
links them. The prompt tells the model to distinguish accepted, unverified, disputed, possible,
intended and hypothetical claims and to state completeness limits.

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
