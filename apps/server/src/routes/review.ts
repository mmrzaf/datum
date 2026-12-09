import { findConflicts } from '@datum/application'
import {
  extractionResultSchema,
  type ReviewResponse,
  type SuggestedDefinition,
} from '@datum/contracts'
import {
  findPossibleDuplicates,
  listProposals as listIntelligenceProposals,
  listPossibleConnections,
} from '@datum/intelligence'
import type { FastifyInstance } from 'fastify'
import { sql } from 'kysely'
import { requireAuth } from '../http'
import type { ServerServices } from '../service-context'
import { loadServiceContext } from '../service-context'

/** The Inbox shows a few possible connections at a time; the rest wait their turn. */
const INBOX_CONNECTIONS = 3

export function registerReviewRoutes(app: FastifyInstance, services: ServerServices): void {
  app.get('/api/review', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const [conflicts, proposals, possibleDuplicates, possibleConnections] = await Promise.all([
      findConflicts(context),
      listIntelligenceProposals(context),
      findPossibleDuplicates(context.db, context.ownerEntityId),
      listPossibleConnections(context.db, context.ownerEntityId, { limit: INBOX_CONNECTIONS }),
    ])
    const unresolvedRows = await sql<{ id: string; label: string; created_at: Date }>`
      SELECT e.id, vol.label, o.created_at
        FROM entities e
        JOIN objects o ON o.id = e.id
        JOIN v_object_label vol ON vol.id = e.id
       WHERE NOT EXISTS (
         SELECT 1 FROM propositions p
           JOIN assertions a ON a.current_proposition_id = p.id
           JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
          WHERE p.kind = 'classification' AND p.subject_id = e.id
            AND ar.status = 'accepted' AND ar.polarity = 'positive'
       )
         AND NOT EXISTS (
           SELECT 1 FROM identity_mappings m
            WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
         )
       ORDER BY o.created_at DESC
       LIMIT 100
    `.execute(context.db)
    const suggestionRows = await context.db
      .selectFrom('proposals')
      .select(['id', 'extraction'])
      .where('status', '=', 'pending')
      .where(sql<boolean>`NOT EXISTS (
        SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = proposals.id
      )`)
      .execute()
    const suggestions: Array<SuggestedDefinition & { proposalId: string }> = []
    for (const row of suggestionRows) {
      try {
        const extraction = extractionResultSchema.parse(
          typeof row.extraction === 'string' ? JSON.parse(row.extraction) : row.extraction,
        )
        for (const suggestion of extraction.suggestedDefinitions) {
          suggestions.push({ ...suggestion, proposalId: row.id })
        }
      } catch {
        // A malformed proposal is visible as a pending proposal with diagnostics.
      }
    }
    const response: ReviewResponse = {
      proposals,
      conflicts,
      unresolvedEntities: unresolvedRows.rows.map((row) => ({
        id: row.id,
        kind: 'entity',
        label: row.label,
        subtitle: 'No accepted classification',
        typeKeys: [],
        typeLabels: [],
        createdAt: row.created_at.toISOString(),
      })),
      possibleDuplicates,
      possibleConnections: possibleConnections.items,
      suggestedDefinitions: suggestions,
      counts: {
        proposals: proposals.filter((proposal) => proposal.status === 'pending').length,
        conflicts: conflicts.filter((group) => group.kind === 'conflict').length,
        unresolved: unresolvedRows.rows.length,
        duplicates: possibleDuplicates.length,
        connections: possibleConnections.total,
        suggestions: suggestions.length,
      },
    }
    return response
  })

  app.get('/api/review/unresolved', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    const rows = await sql<{ id: string; label: string; created_at: Date }>`
      SELECT e.id, vol.label, o.created_at
        FROM entities e
        JOIN objects o ON o.id = e.id
        JOIN v_object_label vol ON vol.id = e.id
       WHERE NOT EXISTS (
         SELECT 1 FROM propositions p
           JOIN assertions a ON a.current_proposition_id = p.id
           JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
          WHERE p.kind = 'classification' AND p.subject_id = e.id
            AND ar.status = 'accepted' AND ar.polarity = 'positive'
       )
         AND NOT EXISTS (
           SELECT 1 FROM identity_mappings m
            WHERE m.from_entity_id = e.id AND m.reverted_at IS NULL
         )
       ORDER BY o.created_at DESC
       LIMIT 200
    `.execute(context.db)
    return rows.rows.map((row) => ({
      id: row.id,
      label: row.label,
      createdAt: row.created_at.toISOString(),
    }))
  })

  app.get('/api/review/proposals', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return listIntelligenceProposals(context)
  })

  app.get('/api/review/conflicts', async (request) => {
    const auth = requireAuth(request)
    const context = await loadServiceContext(services, auth.userId)
    return findConflicts(context)
  })
}
