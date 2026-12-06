# Engineering and code quality standards

Datum should feel like a finely engineered instrument: cohesive, maintainable, predictable and unobtrusive. Quality comes from correct contracts and verified behavior, not an impressive number of frameworks or abstraction layers. Do not equate sophistication with complexity.

## TypeScript discipline

Use strict TypeScript and ESM throughout. The tested baseline is:

```json
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "allowUnreachableCode": false,
    "allowUnusedLabels": false,
    "noUncheckedSideEffectImports": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true
  }
}
```

Use discriminated unions for values, commands, query AST nodes and result variants. Exhaustive switches for semantic variants; avoid unchecked casts, broad `any`, non-null assertions and `as unknown as` outside narrowly documented adapters. Use branded IDs to prevent accidental interchange of entity, assertion and definition IDs; validate at runtime at input boundaries. Shared schemas are the authority for wire contracts; infer types where possible instead of maintaining duplicate runtime and static shapes. Runtime ontology is dynamic and must be validated even if static types are correct.

```ts
type Brand<T, Name extends string> = T & { readonly __brand: Name }
type EntityId = Brand<string, 'EntityId'>
type AssertionId = Brand<string, 'AssertionId'>
type DefinitionId = Brand<string, 'DefinitionId'>
```

Use decimal-aware arithmetic and typed time values; never treat monetary amounts as JS floating point. Prefer explicit time/context dependencies for deterministic tests. Keep domain logic pure where possible, with I/O at application/infrastructure boundaries.

## Repository tooling

One tool owns formatting, linting and import organization: Biome 2.x. Oxlint and oxfmt were evaluated;
oxfmt is still pre-1.0, and a second toolchain would add configuration and failure modes without a
correctness gain. Revisit the decision when oxfmt is stable and its rule coverage is at least
equivalent.

The checked-in standard is enforced consistently:

- `pnpm lint` checks formatting, lint rules and assist actions; `pnpm lint:fix` applies safe fixes.
- `.editorconfig` and `.gitattributes` keep files UTF-8, LF and consistently indented.
- `pnpm typecheck` runs the strict compiler settings above. Do not loosen them to silence a finding.
- `pnpm verify` runs typecheck, lint, the unit/integration suite and the production build. It is the
  local merge gate; `pnpm verify:full` adds the Playwright suite.
- Checked-in Git hooks reject a non-conventional commit subject and run Biome on staged files.
  `pnpm install` installs them through `scripts/setup-hooks.sh`; do not bypass them routinely.
- Node 24 and pnpm 12.18 are pinned by `engines` and `packageManager`, with `engine-strict` enabled.
- Dependency versions are exact. `pnpm audit` checks the production tree.

## Module design

Use named exports, small purposeful modules, clear dependency direction and explicit composition roots. Prefer functions and composition over class hierarchies, generic repository factories and heavy dependency injection. Add abstractions when duplication has demonstrated a stable shared concern. Avoid generic “manager,” “helper” and “utils” modules that become dumping grounds. Name by semantic responsibility. Avoid circular dependencies and hidden global state. Keep package exports narrow; prohibit importing internal database/provider code from browser or kernel.

Use the pnpm workspace, lockfile, pinned Node 24, consistent Biome formatting/linting, Vitest, fast-check, Playwright and disposable real PostgreSQL databases. Use architecture tests or dependency rules to enforce boundaries. No Python service. No requirement to build a separate library for every conceptual engine.

## Errors and uncertainty

Expected failures are structured domain outcomes: `IdentityAmbiguous`, `DefinitionNotFound`, `ConstraintViolation`, `RevisionConflict`, `InvalidValue`, `UnresolvedReference`, `QueryBudgetExceeded`. Distinguish unresolved knowledge from system failure. Use discriminated outcomes for expected errors, exceptions for genuinely unexpected/infrastructure failures with safe error mapping. Do not silently catch and ignore invalid state. Retry only transient/idempotent operations; bounded retries and cancellation.

## API and database standards

Parse all external input, model output and persisted flexible JSON. Parameterize SQL and resolve identifiers from an allowlist/catalog. Use transactions for canonical change sets, reviewed migrations and physical integrity constraints. Do not abstract SQL into generic CRUD when semantic queries need PostgreSQL features. Keep domain row mapping explicit. No arbitrary model-provided SQL, execution or embedded ontology code. Make query semantics and result completeness visible.

## Documentation and decisions

Maintain the handbook alongside code. Public contracts, invariants and domain policies deserve documentation; obvious implementation detail does not require commentary. Use ADRs for consequential decisions with context, options, choice, consequences and status. Revisit decisions when benchmarks or actual usage contradict them. A PR changing behavior should update relevant tests, examples and docs. Do not call an architectural proposal “implemented” until verified.

## Definition of done

- Code type-checks, formats and passes relevant tests; no new unjustified suppression or dependency violation.
- Semantic invariants are preserved; input/output contracts validated; expected failure modes covered.
- Migrations tested from empty and prior supported version; data integrity and rollback/forward-fix considered.
- New AI behavior evaluated separately from deterministic code; no invented facts or direct writes.
- User-facing behavior has useful error, empty, loading and incomplete states; accessibility and keyboard flow checked.
- Logs/telemetry contain no unnecessary private content; permissions, deletion and recovery considered.
- Documentation reflects actual supported scope. No promise of completeness or latency without measurement.
