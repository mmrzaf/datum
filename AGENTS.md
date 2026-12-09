# Datum

Single-owner, self-hosted knowledge system: capture notes, extract evidence-grounded facts, review them, and explore them as a graph and in chat. TypeScript monorepo (pnpm): `apps/{server,web,cli}`, `packages/{application,contracts,database,graph,intelligence,kernel,ontology,query,sdk}`. Handbook in `docs/`; start at `docs/README.md`. Decisions are in `docs/09-decisions/decisions.md` (ADRs). Contribution and quality rules: `CONTRIBUTING.md` and `docs/07-engineering/code-quality.md`; this file only adds what they don't say.

## Commands

- Quick, run freely: `pnpm typecheck`, `pnpm lint` (`pnpm lint:fix`), `pnpm exec vitest run <file>`.
- Long, run when asked or once at the end of a change that crosses layers: `pnpm verify` (typecheck, lint, tests, build) and `pnpm verify:full` (adds Playwright). Say what you skipped and give the command.
- Integration tests need the dev PostgreSQL (`pnpm db:up`); e2e needs ports 3001 and 5173 free (or `E2E_API_PORT`, `E2E_WEB_PORT`).
- `pnpm demo` seeds fictional data with a scripted model, API on :3002. The real dev server may already be running (it has held :3100); check for a free port before starting another.
- Branches: `develop` is integration, `main` is releases. Releases go through `/release`.

## Decisions that are settled

- Preserve the semantic model: recording, occurrence and validity time; report vs fact; revisions and evidence. Never collapse a distinction for convenience (separate stints stay separate relations, ADR-048).
- Model output is a proposal. Every extracted fact needs a grounded evidence quote and deterministic validation. An identity link needs evidence in the note (ADR-049).
- The default view is what the owner asserts or endorses. Third-party claims stay attributed until the owner adopts them.
- The owner is "you", not another person: in the graph, chat mentions and pickers. The graph is analysed with the owner set aside.
- Hypotheses are never facts and never premises for further inference. Only the owner promotes them. Reasoning runs after a capture on the touched neighbourhood, plus an owner-triggered Reflect pass. No timers.
- Graph: graphology computes, d3 and SVG draw (ADR-046). Chat and graph are two distinct tools; do not merge them.
- For "perfect" graph or chat work, rethink representation, layout and algorithms. Do not add small features.

## Data safety

- Production holds the owner's real private notes. Never run a repair or migration against it on your own. For damage already in production: build a read-only audit (`pnpm integrity`), let the owner run it, repair only after an explicit OK. Schema changes ship as incremental migrations.
- Real names, relationships and facts from the owner's notes never appear in the repo: not in placeholders, tests, fixtures, prompts, comments or docs. Use invented stand-ins that don't resemble real ones. Grep for names seen in screenshots before finishing.
- Live model evals send synthetic captures only, against an isolated database (e.g. `datum_eval`) with `DATABASE_URL` set explicitly. Never real notes.

## UI work

Screenshots drive it: check desktop and phone widths, dark mode, and real data paths, not only the demo. Large files (`Object.tsx`, `foundation.ts`, `compiler.ts`, `GraphView.tsx`) are split along their seams as you touch them, not left to grow.
