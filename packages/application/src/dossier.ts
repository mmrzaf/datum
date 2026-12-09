import type { DossierSource, ObjectDossier } from '@datum/contracts'
import { sql } from 'kysely'
import { commitmentsSummary, tasksSummary } from './commitments'
import type { ServiceContext } from './context'
import { financialSummary } from './finance'

function excerpt(text: string | null): string {
  const compact = (text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > 260 ? `${compact.slice(0, 259)}…` : compact
}

/**
 * One identity's operational context: promises, money, related tasks and the
 * captures that mention it. Canonical detail stays on the object page.
 */
export async function objectDossier(
  context: ServiceContext,
  objectId: string,
): Promise<ObjectDossier | null> {
  const object = await context.db
    .selectFrom('objects')
    .select(['id', 'kind'])
    .where('id', '=', objectId)
    .executeTakeFirst()
  if (!object) return null

  const [commitments, finance, tasks] = await Promise.all([
    commitmentsSummary(context),
    financialSummary(context),
    tasksSummary(context),
  ])

  const relatedTaskRows = await sql<{ task_id: string }>`
    SELECT DISTINCT other.object_id AS task_id
      FROM propositions p
      JOIN assertions a ON a.current_proposition_id = p.id
      JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
      JOIN relation_revisions rr ON rr.id = p.relation_revision_id
      JOIN relation_participants me
        ON me.relation_revision_id = rr.id AND me.object_id = ${objectId}
      JOIN relation_participants other
        ON other.relation_revision_id = rr.id
       AND other.object_id IS NOT NULL
       AND other.object_id <> ${objectId}
      JOIN definitions d ON d.id = p.definition_id
     WHERE p.kind = 'relation'
       AND d.key = 'core.related_to'
       AND ar.status = 'accepted'
       AND ar.polarity = 'positive'
  `.execute(context.db)
  const relatedTaskIds = new Set(relatedTaskRows.rows.map((row) => row.task_id))

  const sourceRows = await sql<{
    id: string
    title: string
    written_at: Date
    content_text: string | null
  }>`
    SELECT s.id, s.title,
           COALESCE((sr.metadata->>'recordedAt')::timestamptz, s.created_at) AS written_at,
           sr.content_text
      FROM sources s
      JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
     WHERE s.context_object_ids @> ARRAY[${objectId}::uuid]
        OR EXISTS (
          SELECT 1
            FROM evidence e
            JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
            JOIN propositions p ON p.id = ar.proposition_id
            LEFT JOIN relation_participants rp
              ON rp.relation_revision_id = p.relation_revision_id
           WHERE e.source_revision_id = sr.id
             AND (p.subject_id = ${objectId} OR rp.object_id = ${objectId})
        )
     ORDER BY written_at DESC
     LIMIT 8
  `.execute(context.db)

  const recentSources: DossierSource[] = sourceRows.rows.map((source) => ({
    id: source.id,
    title: source.title,
    createdAt: new Date(source.written_at).toISOString(),
    excerpt: excerpt(source.content_text),
  }))

  return {
    commitments: commitments.rows.filter(
      (row) =>
        row.status === 'open' && (row.committer.id === objectId || row.beneficiary.id === objectId),
    ),
    obligations: finance.rows.filter(
      (row) =>
        ['open', 'incomplete', 'conflict'].includes(row.status) &&
        (row.debtor.id === objectId || row.creditor.id === objectId),
    ),
    tasks: tasks.rows.filter((row) => relatedTaskIds.has(row.taskId)),
    recentSources,
  }
}
