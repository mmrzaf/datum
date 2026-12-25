# Full-TypeScript stack and repository

**Status:** implemented. Versions below are the ones pinned in `pnpm-lock.yaml`; update this table when
the lockfile changes.

| Area               | Implementation                                                         | Boundary / reason                                                                          |
| ------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Runtime            | Node.js 24, TypeScript 7, ESM                                          | One language across server, packages, CLI and browser.                                     |
| API                | Fastify 5, Zod 4                                                       | Explicit authenticated HTTP boundary, typed validation and streaming of the conversation.  |
| Web                | React 19, Vite 8, TanStack Router, TanStack Query                      | Static SPA served by Fastify; no SSR or server-function layer to secure.                   |
| UI                 | Tailwind CSS 4, Radix primitives, Lucide                               | Small owned component layer in `apps/web/src/components/ui`.                               |
| SQL                | PostgreSQL 18, Kysely 0.29, `pg` 8                                     | Typed SQL while retaining CTEs, recursive traversal, range checks and explicit plans.      |
| Validation         | Zod                                                                    | Shared request/response, command and query contracts; AI output validation.                |
| Search             | PostgreSQL FTS (`tsvector`, GIN), `pg_trgm`                            | Lexical and fuzzy discovery; no extension beyond `pg_trgm`.                                |
| Semantic retrieval | `real[]` embeddings, exact cosine computed in PostgreSQL               | Keeps deployment to plain PostgreSQL; appropriate for a personal corpus.                   |
| Graph UI           | d3-force + SVG                                                         | Role-aware nodes and relation hubs; bounded server traversal.                              |
| AI                 | One OpenAI-compatible provider adapter                                 | Ollama, llama.cpp server, LM Studio or vLLM; no provider types in the kernel.              |
| External access    | HTTP API, typed SDK, bundled CLI, read-only MCP                        | Tokens are read/propose only; MCP exposes read tools over stdio.                           |
| Tooling            | pnpm 12, Biome 2, Vitest 5, fast-check, Playwright, axe, Pino, esbuild | Reproducible checks; PostgreSQL integration, browser and accessibility workflows.          |
| Deployment         | Docker Compose, one GHCR app image, PostgreSQL 18 alpine               | Small operational surface; database and artifacts on named volumes; app bound to loopback. |

## Workspace structure

```text
datum/
  apps/
    server/                 # Fastify composition root, auth, routes, archive, jobs
    web/                    # React SPA, static build in apps/web/dist
    cli/                    # bundled @datum/sdk client
  packages/
    contracts/              # Zod schemas, DTOs, IDs, temporal/ontology/query types
    kernel/                 # pure decimal, unit, ontology, conflict, evidence helpers
    ontology/               # core vocabulary and seed validation
    database/               # Kysely types, migrations, catalog, settings
    query/                  # compiler, search, graph, timeline, summaries
    application/            # capture, commands, identity, deletion, finance, detail views
    intelligence/           # provider, extraction/review/integration, embeddings, conversation, portrait
    sdk/                    # typed HTTP client
  tests/
    unit/ integration/ e2e/ helpers/
  scripts/                  # dev launcher, server build, backup/restore, E2E API
  docs/
  compose.yaml compose.dev.yaml Dockerfile
```

The dependency direction is enforced by package imports, not by empty shells:

- `contracts` imports no storage, framework or provider code.
- `kernel` is pure and imports contracts and small utilities only. It performs no I/O.
- `database` owns SQL, migrations and typed table definitions. It does not implement ontology policy.
- `query` reads canonical tables and compiles the semantic AST; it does not depend on `application`.
- `application` composes database, kernel and query for use cases. It does not import Fastify or React.
- `intelligence` uses authorized application/query interfaces; its provider adapter is replaceable.
- `apps/server` is the composition root and owns configuration, authentication and HTTP concerns.
- `apps/web` imports contracts and the SDK only; it never imports server, database or provider code.

## Application boundary

Fastify handlers are thin: authenticate, parse with a contract schema, load the service context,
invoke an application or query function, and map typed errors. The server composition root decides
concrete dependencies (database pool, provider, artifact root, jobs) and serves the static SPA from
`WEB_DIST` with a history fallback.

There is no SSR and no server-function RPC surface. The browser talks to `/api/*` over the same
origin; Vite proxies that prefix in development. This keeps the deployment model simple and makes the
trust boundary easy to audit.

TanStack Query owns server-state caching and invalidation. Routes encode focused object IDs, filters
and timeline modes in the URL. The browser never receives a database connection string or provider
credentials.

## Dependency and version policy

- Pin tested versions in `pnpm-lock.yaml`; pin the Node and PostgreSQL images in deployment.
- Keep provider-specific types inside `packages/intelligence/src/provider.ts`.
- Do not add a second authoritative store. Search documents, embeddings and graph projections are
  derived and rebuildable.
- Do not require `pgvector`, Redis, a message broker or a graph database for the core product.
- Third-party libraries are replaceable; the contracts in `packages/contracts` are the stable
  boundary.

See [code standards](../07-engineering/code-quality.md), [operations](../07-engineering/operations.md)
and the [decision register](../09-decisions/decisions.md).
