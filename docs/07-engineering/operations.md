# Deployment, maintenance and recovery

**Status:** implemented. Commands below reflect `compose.yaml`, `Dockerfile`, `scripts/backup.sh` and
`scripts/restore.sh`. The root [`README.md`](../../README.md) has the short version.

## Topology

One Datum process, one PostgreSQL 18 database and a private artifact directory. Inference is an
optional OpenAI-compatible endpoint; it may be loopback or a configured network address. No Redis,
broker, vector database, graph database or Kubernetes is required. Explicit background work uses the
PostgreSQL `jobs` table.

```text
private browser / CLI
          | HTTPS or loopback
          v
   reverse proxy (optional)
          |
          v
  Datum (Fastify + static SPA)  --->  optional OpenAI-compatible model
          |                                  (Ollama/llama.cpp/LM Studio/vLLM)
          +--> PostgreSQL 18 (canonical)
          +--> artifact volume (uploads)
```

The compose stack publishes only `127.0.0.1:3000`. PostgreSQL is internal. For remote access, run
an authenticated TLS proxy in front of the loopback port and set `APP_ORIGIN` to the public origin.
Do not expose PostgreSQL or the model endpoint publicly.

## Configuration

Configuration is loaded from `.env` (`apps/server/src/bootstrap.ts` checks `.env`, `../.env`,
`../../.env`) or the process environment, then validated by Zod in `apps/server/src/config.ts`.
Invalid values stop startup with the field name. `.env.example` documents every variable.

Required for a new deployment:

- `DATABASE_URL` for a host-run app. Compose builds it from `POSTGRES_PASSWORD`.
- `APP_ORIGIN` matching the browser origin exactly.
- `POSTGRES_PASSWORD` for compose. Use URL-safe characters because it is interpolated into a
  connection URL.
- `COOKIE_SECURE=true` when the public origin is HTTPS. It defaults to true for HTTPS origins.

Optional: `ARTIFACT_ROOT`, `BACKUP_ROOT`, `DATUM_AI_*`, `DATUM_EMBEDDING_MODEL`, query/graph
budgets, `LOG_LEVEL`, `AUTO_MIGRATE`, `TRUST_PROXY`. Set `TRUST_PROXY` to the reverse proxy address or
CIDR when a proxy is the only route to the app; otherwise rate limiting sees the proxy as one client.

The schema is created by `001_initial` and later numbered migrations (ADR-051). Startup runs `ensureSchema`: it
checks migrations, refuses to start with pending migrations unless `AUTO_MIGRATE=true`, and then
seeds the idempotent core ontology. Compose runs `node dist/migrate.js` inside the deployed server
package explicitly before the server, so production migration failure prevents the new process from
accepting traffic.

## Continuous integration

`.github/workflows/ci.yml` runs on pull requests and pushes to `develop` and `main`. It verifies
typecheck, lint, unit/integration tests and the build; runs the Playwright workflows; and builds the
production image, applies the schema and checks `/healthz` and the SPA. PostgreSQL 18 is a service
container. The browser suite uses the fake OpenAI-compatible endpoint in `scripts/e2e-api.ts`, so CI
does not need a model.

`.github/workflows/release.yml` runs on `v*` tags. It checks the tag against `package.json`, repeats
the deterministic verification, publishes the image to GHCR and attaches the offline archive to the
GitHub Release. Third-party actions are pinned by commit SHA.

## Docker Compose deployment

`compose.yaml` runs the published image. Set `DATUM_VERSION` to the release being deployed.

```bash
cp .env.example .env
# edit DATUM_VERSION, POSTGRES_PASSWORD, APP_ORIGIN, COOKIE_SECURE
docker compose pull
docker compose up -d
docker compose ps
curl http://127.0.0.1:3000/healthz
```

To build the image locally from this checkout:

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Named volumes: `datum_pgdata` and `datum_artifacts`. The image runs as the unprivileged `node` user,
uses `init: true`, and drops privileges with `no-new-privileges`. `host.docker.internal` is mapped to
the host gateway so a host-run Ollama can be reached from the container.

### Releases and images

Pushing a tag `vX.Y.Z` whose version matches `package.json` runs the release workflow. It publishes
`ghcr.io/<owner>/datum:X.Y.Z` and, for stable releases, the `X.Y`, `X`, `sha-...` and `latest` tags,
then creates a GitHub Release. The release also carries `datum-X.Y.Z-image.tar.gz`, its SHA-256
checksum, the matching `compose.yaml` and `.env.example`. The archive is the same image saved with
`docker save`; `docker load` restores the exact tag compose expects for an offline install.

The GHCR package must be public for anonymous pulls. Verify
`docker pull ghcr.io/<owner>/datum:X.Y.Z` on the deployment host before relying on it. `latest` is
published for convenience but is never a deployment version; `DATUM_VERSION` is explicit on purpose.

### Upgrade

1. Back up (database and artifacts).
2. Read the release notes.
3. Set `DATUM_VERSION` in `.env` to the new release and run `docker compose pull`.
4. `docker compose up -d`.
5. `docker compose ps`, `/healthz`, log in, open a representative object, run a query and search.
6. When the release notes ask for it, run the integrity audit (below) and read the report. It
   changes nothing; repair only the items you choose.
7. Keep the previous image tag until verification passes.

Rollback sets `DATUM_VERSION` back to the previous release and uses a matching database backup.
Migrations are forward-only; there is no down-migration path. Restore a pre-upgrade dump if a schema
change must be reversed.

## Host-run deployment

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm migrate                 # also seeds/validates the core ontology
NODE_ENV=production node apps/server/dist/server.js
```

`WEB_DIST` defaults to `apps/web/dist` relative to the working directory; the built server image sets
it to `/app/web`. `APP_VERSION` is optional for host-run deployments; the release image sets it from
the tag. Put a process supervisor (systemd, runit) around the server. Run it as a dedicated user with
read/write access only to `ARTIFACT_ROOT` and read access to `.env`.

For a fresh PostgreSQL role/database on a host, create them with your database administrator. Datum
does not create roles or databases. The application role needs `CREATE` on the target database for
migrations and the `pg_trgm` extension (trusted in standard PostgreSQL).

## Backup

`scripts/backup.sh`:

- reads `DATABASE_URL`, `ARTIFACT_ROOT` and `BACKUP_ROOT` from `.env`;
- writes `$HOME/backups/datum/datum-<UTC timestamp>/` by default (outside the source tree);
- creates a custom-format `pg_dump` (`datum.dump`);
- archives the artifact tree as `artifacts.tar.gz` (empty archive when the tree is absent);
- records a manifest with timestamp, app version, last changeset sequence and artifact directory;
- writes `SHA256SUMS`.

Restore is destructive and requires typing `RESTORE`. `scripts/restore.sh <backup> [database-url]
[artifact-root]` verifies checksums, validates both archives before changing anything, rejects an
artifact archive with absolute or parent-traversal paths, refuses an unsafe artifact root or a
still-running host process, restores PostgreSQL with `--clean --if-exists`, and extracts the artifact
archive into the target artifact directory (stripping the archived top-level directory).

```bash
scripts/backup.sh
scripts/restore.sh ~/backups/datum/datum-20261205T015956Z

# Isolated rehearsal: never touches the live database or artifacts
createdb datum_restore_test
scripts/restore.sh ~/backups/datum/datum-20261205T015956Z \
  postgres://datum:password@127.0.0.1:55432/datum_restore_test \
  /tmp/datum-restore-artifacts
```

Stop the application before a host restore: it must not write while the database and artifacts are
replaced. A restore rehearsal should verify row counts, login, one object with evidence, search after
reindex, and a ledger/task query. The implementation was exercised this way against an isolated
database.

For compose, the same script and layout work against the running stack:

```bash
scripts/backup.sh --compose
scripts/restore.sh ~/backups/datum/datum-20261205T015956Z --compose
```

`--compose` dumps from the `postgres` service and archives `/app/data/artifacts` from the `datum`
service. Restore stops the app, replaces the database through the `postgres` service, replaces the
artifact volume's contents as the unprivileged `node` user and starts the app again.

### Retention and deletion

Backups are owner-managed. There is no automatic retention policy. Deleting a canonical record does
not reach into older backups; protect backup media and retire copies according to the owner's privacy
policy. Do not store unencrypted backups on shared media.

## Portable export

Settings → Export (or `datum export`) writes a versioned ZIP with canonical objects, definitions,
sources, evidence, changesets and mappings. It excludes users, sessions, API tokens, search documents
and embeddings. Import validates the archive and manifest, then requires `confirm=REPLACE`; it
replaces canonical data in one transaction. This is a portability tool, not a substitute for a
physical backup.

## Maintenance

- **Search**: refreshed synchronously after writes; a full rebuild is exposed in Settings.
- **Embeddings**: queued on the durable `jobs` table after writes when an embedding model is
  configured. Rebuild from Settings after a model change. Interrupted work is recovered or can be
  rebuilt from canonical data.
- **Processing**: Settings → Processing shows queued, running and failed explicit work and can retry
  or cancel it. The queue is not an autonomous scheduler.
- **PostgreSQL**: normal autovacuum/analyze. Search documents and embeddings can grow; rebuild or
  prune them independently of canonical records.
- **Artifacts**: content-addressed under `ARTIFACT_ROOT/files/`; staged uploads under `staging/`.
  Back up the whole tree. Orphaned staged files can be removed only after confirming no capture is in
  flight.
- **Logs**: Pino JSON to stdout. Ship them to a private sink if desired. Do not enable debug logging
  of request bodies in production.
- **Health**: `/healthz` reports process liveness; `/api/status` reports database latency and AI
  reachability to an authenticated owner.
- **Integrity audit**: `node dist/integrity.js` (Compose: `docker compose exec datum node
  dist/integrity.js`; source checkout: `pnpm integrity`) reports knowledge that earlier versions
  could have written wrongly: separate stints merged by a duplicate cleanup, one person's claim a
  cleanup folded into someone else's same connection, names attached by an unconfirmed identity
  link, links to identities a note never names, merges whose history was rewritten, possible
  duplicate people, promises, debts and payments that differ in what was promised or how much but were
  stored as one, and claims someone else made, which the default view now shows as theirs (marked
  when a later note of yours said the same and was folded into theirs, so agreeing with it keeps it
  in your view). It changes nothing, and it reads the current schema, so it asks for the upgrade
  first when migrations are pending. `--repair <id>,<id>` applies only the named repairable items,
  each as an ordinary attributable changeset. `--json` prints the report as JSON.

## Failure behavior

- Database unavailable: startup fails; a running process returns typed errors and keeps serving the
  static shell, but no data operation succeeds.
- Model out (it cannot be reached, or answers 429 or 402 because its allowance is used up): capture
  and all deterministic features remain available, and the source is never lost. What needs the model
  waits without using up its attempts. It looks again after the time the endpoint gives in
  `Retry-After`, or ever more rarely, at most every half hour, and one job looks for all of its
  kind. As soon as anything gets an answer, everything goes on in the order it came. In the
  conversation the reply says so, and everything said becomes a note at once; the note says it will be read later; a Foundation run shows
  `waiting_model` and continues where it was.
- Model answers wrongly, refuses a request, or turns down its key, address or name: interpretation is retried a bounded number of times,
  then the attempt becomes failed with a visible retry action.
- Embedding failure: lexical search and exact queries continue. Semantic search reports that the
  index is unavailable.
- Artifact file missing: metadata remains; download returns a typed not-found error. Backups include
  both database and artifact tree for this reason.

## Security operations

- Change the owner password from Settings; this revokes other sessions and all API tokens.
- Revoke API tokens individually. Tokens are shown once and stored hashed.
- Keep `.env`, `backups/`, `data/artifacts/` and server logs private.
- Rehearse restores. A backup that has never been restored is unproven.
- Build a source-only archive with `pnpm package:source`. It excludes `.env`, databases, backups,
  artifacts, build output and test output, and refuses to write an archive if any of those slipped in.
- The read-only MCP adapter is started with `datum mcp`; it uses `DATUM_URL` and a read-scoped
  `DATUM_TOKEN` and exposes search, query, inspect, graph, timeline and status only.
