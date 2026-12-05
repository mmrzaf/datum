# Persistence lifecycle, history and portability

## Lifecycle

`captured → interpretation pending/attempted → proposal → resolved/validated → accepted integration or review → queryable → revised/retracted/deleted`

Source and interpretation have separate lifecycles. Unprocessed source text is valuable. A failed model attempt does not roll back capture. Multiple interpretations may coexist for review. A model upgrade can reprocess the same source, but it produces a diff/proposal instead of silently replacing accepted information.

A Foundation narrative is a source with a longer interpretation lifecycle:

`source preserved → run and section plan → brief → section extraction (checkpoint) → validated safe subset integrated, remainder pending → whole-narrative reconciliation → consolidated review → accepted/rejected`.

The source, run and planned sections commit before reading. Each section commits its own attempt, proposal and integration checkpoint; a later failure, cancellation or restart never removes an earlier completed section. Starting a new generation re-reads the same source in review-only mode and links to the previous run. It never deletes the previous run, rewrites accepted assertions or treats a name match outside that narrative as the same identity. Deleting imported knowledge remains an object-level, dependency-previewed action; the source narrative is retained unless explicitly deleted.

## History strategy

Use canonical relational state, immutable semantic revisions and a transactional changeset ledger. Do not start with full event sourcing: replay semantics, schema evolution, deletion and projection consistency add complexity without a demonstrated need. The ledger records changes sufficiently for audit and compensation; it is not the sole authority that must be replayed to access the current state.

Preserve original sources and history by default. Revision retention is a user-controlled policy, not a promise of indestructible storage. A correction does not destroy evidence, and a retraction can remain in historical knowledge. Store old semantic definition revisions. Ensure provenance can be followed across revisions. Document any maintenance that prunes history and how it affects historical queries.

## Original files

Text capture can live directly in PostgreSQL. File artifacts live in an owner-controlled filesystem volume, with opaque storage keys, original names as metadata, hashes, sizes and media types. Never trust paths or uploaded MIME metadata. If file storage is enabled, stage writes in a private directory, verify content/hash, atomically rename within a filesystem where supported, commit metadata with explicit ready state, and reconcile orphan files/missing references after interruption. A database transaction does not make filesystem writes atomic. Only expose ready artifacts, serve through authorized routes, prevent path traversal and avoid executing imported content.

## Derived data

Search documents, embeddings, adjacency/operational projections, generated summaries and caches are derived from canonical sources. Store source/revision, generation or content hash, model/version (if relevant) and update status. Index failures must not erase canonical data. A stale derived result must not masquerade as definitive current information. Rebuild indexes idempotently; swap generations safely when necessary. Internal indexing/recovery maintenance is allowed, but autonomous personal activity is not.

## Export and import

Provide a versioned, documented machine-readable export (proposed ZIP with manifest, JSONL or JSON for canonical record families, ontology definitions/revisions, changesets, sources and referenced files). Preserve IDs, reference integrity, typed values, temporal/epistemic qualifiers and provenance. Include format version, export cutoff, file hashes, counts and dependencies; document any intentionally excluded history or sensitive artifact. Markdown/text export is convenient for human reading but is not a lossless canonical export. Embeddings and caches are optional because rebuildable.

Import validates manifest, format, checksums, IDs and dependencies before activation. Restore into an empty instance first; merging two installations is a separate explicit identity/migration problem. Provide dry-run diagnostics and reject unsafe archive paths. Export/import round-trip must preserve canonical semantic queries and evidence. Test against a versioned fixture. Do not rely exclusively on a SQL dump for long-term portability, although SQL backups are essential for operational recovery.

## Deletion

Support explicit deletion independent of retraction. Preview dependencies: assertions and relation references, evidence, source fragments, revisions, identity mappings, derived summaries, embeddings, search records, logs, files and exports under application control. Define whether to delete dependent claims or remove evidence and mark them unsupported; do not leave forbidden personal content hidden in retained payloads. Validate resulting references transactionally and reconcile physical artifact deletion. Avoid a supposedly immutable ledger retaining deleted content; where necessary keep only non-sensitive operation metadata or remove it too.

Backups are separate copies; document retention, encryption, expiration and restoration/deletion policy. An old backup may contain deleted information until retired; never imply immediate erasure from offline backups outside Datum's control. On restoring a backup, apply deletion policy before exposing data when feasible. User-controlled export files must be managed separately by the owner.

## Backup and recovery

Use tested PostgreSQL backups plus consistent file volume snapshots/exports. Define restore order, schema version compatibility and integrity verification. Use checksums and verify references. Test recovery with no AI service available. See [operations](../07-engineering/operations.md) for runbooks and [reliability](../07-engineering/reliability.md) for failure semantics.
