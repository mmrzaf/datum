import type { Executor } from '@datum/application'
import { truncate } from '@datum/kernel'
import { sql } from 'kysely'

/** One current connection of an identity, with what a reader needs to end or correct it. */
export interface ProfileConnection {
  relationId: string
  type: string
  participants: Array<{ role: string; id: string | null; label: string }>
  from: string | null
  to: string | null
  basis: string
  modality: string
  polarity: string
}

/** What Datum knows about one identity, compact enough to put in front of a reader. */
export interface EntityProfile {
  id: string
  label: string
  /** The preferred label describes the identity instead of naming it ("my neighbour"). */
  described: boolean
  names: string[]
  typeKeys: string[]
  description: string | null
  connections: ProfileConnection[]
}

/** Connections shown per identity: the open ones first, then the most recently recorded. */
const CONNECTIONS_PER_PROFILE = 6

export async function loadProfiles(
  db: Executor,
  ids: readonly string[],
): Promise<Map<string, EntityProfile>> {
  if (!ids.length) return new Map()
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )
  const identities = await sql<{
    id: string
    label: string | null
    label_kind: string | null
    names: string[]
    type_keys: string[] | null
    description: string | null
  }>`
    SELECT e.id,
           preferred.label, preferred.kind AS label_kind,
           ARRAY(SELECT a.label FROM identity_aliases a WHERE a.entity_id = e.id
                  ORDER BY a.is_preferred DESC, a.created_at, a.label) AS names,
           ARRAY(
             SELECT DISTINCT d.key
               FROM propositions p
               JOIN assertions ass ON ass.current_proposition_id = p.id
               JOIN assertion_revisions ar
                 ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
               JOIN definitions d ON d.id = p.definition_id
              WHERE p.kind = 'classification' AND p.subject_id = e.id
                AND ar.status <> 'retracted' AND ar.polarity = 'positive'
              ORDER BY d.key
           ) AS type_keys,
           (SELECT v.text_value
              FROM propositions p
              JOIN assertions ass ON ass.current_proposition_id = p.id
              JOIN assertion_revisions ar
                ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
              JOIN definitions d ON d.id = p.definition_id
              JOIN "values" v ON v.id = p.value_id
             WHERE p.kind = 'property' AND p.subject_id = e.id AND d.key = 'core.description'
               AND ar.status <> 'retracted'
             ORDER BY ar.created_at DESC, v.text_value
             LIMIT 1) AS description
      FROM entities e
      LEFT JOIN LATERAL (
        SELECT a.label, a.kind FROM identity_aliases a
         WHERE a.entity_id = e.id
         ORDER BY a.is_preferred DESC, a.created_at, a.label
         LIMIT 1
      ) preferred ON true
     WHERE e.id IN (${idList})
  `.execute(db)
  const connections = await sql<{
    entity_id: string
    relation_id: string
    type: string
    participants: Array<{ role: string; id: string | null; label: string }>
    valid_from: { value?: string } | null
    valid_to: { value?: string } | null
    basis: string
    modality: string
    polarity: string
  }>`
    SELECT entity_id, relation_id, type, participants, valid_from, valid_to,
           basis, modality, polarity
      FROM (
        SELECT mine.object_id AS entity_id, r.id AS relation_id, d.key AS type,
               ARRAY(
                 SELECT json_build_object(
                          'role', rp.role_key,
                          'id', rp.object_id,
                          'label', COALESCE(ol.label, v.text_value, v.payload::text, '?'))
                   FROM relation_participants rp
                   LEFT JOIN v_object_label ol ON ol.id = rp.object_id
                   LEFT JOIN "values" v ON v.id = rp.value_id
                  WHERE rp.relation_revision_id = rr.id
                  ORDER BY rp.role_key, rp.ordinal
               ) AS participants,
               ar.valid_from, ar.valid_to, ar.basis, ar.modality, ar.polarity,
               row_number() OVER (
                 PARTITION BY mine.object_id
                 ORDER BY (ar.valid_to IS NULL) DESC, ar.created_at DESC, d.key,
                          array_to_string(ARRAY(
                            SELECT rp.role_key || '=' || COALESCE(ol.label, v.text_value, '')
                              FROM relation_participants rp
                              LEFT JOIN v_object_label ol ON ol.id = rp.object_id
                              LEFT JOIN "values" v ON v.id = rp.value_id
                             WHERE rp.relation_revision_id = rr.id
                             ORDER BY rp.role_key, rp.ordinal
                          ), ','),
                          -- Two stints recorded together differ only in their period: latest first.
                          ar.valid_from_date DESC NULLS LAST, ar.valid_to_date DESC NULLS LAST
               ) AS rank
          FROM relation_participants mine
          JOIN relation_revisions rr ON rr.id = mine.relation_revision_id
          JOIN relations r ON r.id = rr.relation_id AND r.current_revision = rr.revision
          JOIN definitions d ON d.id = r.definition_id
          JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
          JOIN assertions ass ON ass.current_proposition_id = p.id
          JOIN assertion_revisions ar
            ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
         WHERE mine.object_id IN (${idList}) AND ar.status <> 'retracted'
      ) ranked
     WHERE rank <= ${CONNECTIONS_PER_PROFILE}
     ORDER BY entity_id, rank
  `.execute(db)
  const byEntity = new Map<string, ProfileConnection[]>()
  for (const row of connections.rows) {
    const list = byEntity.get(row.entity_id) ?? []
    list.push({
      relationId: row.relation_id,
      type: row.type,
      participants: row.participants,
      from: row.valid_from?.value ?? null,
      to: row.valid_to?.value ?? null,
      basis: row.basis,
      modality: row.modality,
      polarity: row.polarity,
    })
    byEntity.set(row.entity_id, list)
  }
  const profiles = new Map<string, EntityProfile>()
  for (const row of identities.rows) {
    profiles.set(row.id, {
      id: row.id,
      label: row.label ?? row.names[0] ?? 'Unnamed',
      described: row.label_kind === 'description',
      names: row.names,
      typeKeys: row.type_keys ?? [],
      description: row.description,
      connections: byEntity.get(row.id) ?? [],
    })
  }
  return profiles
}

function formatConnection(connection: ProfileConnection, self: string, ownerId: string): string {
  const roles = connection.participants
    .map((participant) => {
      const who =
        participant.id === self ? 'this' : participant.id === ownerId ? 'owner' : participant.label
      return `${participant.role}=${who}`
    })
    .join(', ')
  const qualifiers = [
    connection.polarity === 'negative' ? 'not' : null,
    connection.modality !== 'actual' ? connection.modality : null,
    connection.basis === 'reported' || connection.basis === 'inferred' ? connection.basis : null,
  ].filter(Boolean)
  const period =
    connection.from || connection.to ? ` ${connection.from ?? '?'}–${connection.to ?? 'open'}` : ''
  return `    · relation ${connection.relationId} ${connection.type}(${roles})${period}${
    qualifiers.length ? ` [${qualifiers.join(', ')}]` : ''
  }`
}

/** A profile as the reader sees it: names, kind, what it is, and its current connections. */
export function formatProfile(profile: EntityProfile, ownerId: string): string {
  const others = profile.names.filter((name) => name !== profile.label)
  const lines = [
    `- existing ${profile.id} | ${profile.label}${profile.described ? ' (a description, not a name)' : ''}${
      others.length ? ` | also ${others.join(', ')}` : ''
    } | types=${profile.typeKeys.join(',') || 'unclassified'}`,
  ]
  if (profile.description)
    lines.push(`    ${truncate(profile.description.replace(/\s+/g, ' '), 240)}`)
  for (const connection of profile.connections) {
    lines.push(formatConnection(connection, profile.id, ownerId))
  }
  return lines.join('\n')
}
