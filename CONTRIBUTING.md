# Contributing to Datum

Datum is a single-owner, self-hosted system, but the repository follows the standards of a
multi-person project: one long-lived branch, reviewable commits, enforced formatting, and tests that
describe behavior.

## Prerequisites

- Node.js 24+ and pnpm 12.18 (the version in `packageManager`).
- Docker for the development PostgreSQL, or an existing PostgreSQL 18 instance.
- Chromium for Playwright (`pnpm exec playwright install chromium`).

## Setup

```bash
pnpm install
cp .env.example .env
pnpm db:up
pnpm migrate
pnpm dev
```

`pnpm install` also installs the checked-in hooks through `scripts/setup-hooks.sh`.

## Branches and commits

`develop` is the long-lived integration branch and should stay releasable. Use a short-lived branch
for a larger change when it helps separate or review the work.

Commits follow Conventional Commits:

```
<type>(<scope>): <subject>
```

Allowed types are `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `release`,
`revert`, `style` and `test`. The subject is lowercase, imperative, at most 72 characters, and has no
trailing period. One commit contains one logical change.

The hooks validate the subject and run Biome on staged files. Fix the finding rather than using
`--no-verify`; bypassing the hooks is reserved for an explicit emergency.

## Quality gates

| Command            | Purpose                                                      |
| ------------------ | ------------------------------------------------------------ |
| `pnpm typecheck`   | Strict TypeScript across apps, packages, scripts and tests.  |
| `pnpm lint`        | Biome format, lint and assist check.                         |
| `pnpm lint:fix`    | Apply safe Biome formatting, lint and assist fixes.          |
| `pnpm test`        | Vitest unit and PostgreSQL integration suites.               |
| `pnpm test:e2e`    | Playwright browser workflows and accessibility checks.       |
| `pnpm demo`        | Throwaway fictional data and a scripted model, API on :3002. |
| `pnpm build`       | Production server bundles, web SPA and CLI.                  |
| `pnpm verify`      | Typecheck, lint, tests and build in one pass.                |
| `pnpm verify:full` | `verify` plus the Playwright suite.                          |
| `pnpm audit`       | Production dependency audit.                                 |

`pnpm verify` is the local equivalent of the merge gate. The integration and browser suites need the
development PostgreSQL and Chromium; see [testing](docs/07-engineering/testing.md).

## Change standards

- Preserve the semantic model: recording, occurrence and validity time; report and fact; revisions
  and evidence. Do not collapse distinctions for convenience.
- Parse every external boundary with the shared schemas. Keep domain logic deterministic and free of
  hidden I/O.
- Use strict TypeScript. Avoid `any`, unchecked casts and non-null assertions; tests may relax the
  assertion rule where the fixture guarantees the value.
- Add a regression test for a bug fix and behavior tests for a new path. Do not weaken a test or a
  validation rule to obtain green output.
- Model output is a proposal, never an authority. Every extracted fact needs a grounded evidence
  quote and must pass deterministic validation before it is recorded.
- Update the relevant handbook page when behavior, a contract or an operating procedure changes.
- Never commit `.env`, credentials, database dumps, artifacts, backups, or private records. Tests and
  examples use synthetic data only.

The detailed rules, including the definition of done, are in
[engineering and code quality](docs/07-engineering/code-quality.md).
