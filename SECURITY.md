# Security policy

Datum is a private, self-hosted, single-owner system. Treat the repository, `.env`, database dumps,
uploaded artifacts and backups as private data.

## Reporting a vulnerability

Do not open a public issue for a vulnerability, and do not include private records in a report. Report
it privately to the repository owner through the channel used to obtain the repository. Include:

- the affected commit or version;
- a minimal reproduction using synthetic data;
- the impact and any suggested fix.

## Supported versions

The current 1.x line on `develop` is supported. There is no long-term support branch.

## Deployment baseline

- Bind the application to loopback. Put an authenticated TLS reverse proxy in front of it for remote
  access.
- Never expose PostgreSQL or the model endpoint.
- Keep `.env`, dumps, artifacts and backups out of Git and source archives.
- Rotate API tokens and the owner password after suspected exposure.
- Follow the backup, restore and deployment guidance in
  [operations](docs/07-engineering/operations.md).

There is no application-level encryption. At-rest protection depends on the host filesystem,
database configuration and backup storage.
