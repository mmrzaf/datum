import type { Executor } from '@datum/application'
import { truncate } from '@datum/kernel'
import { sql } from 'kysely'

/** One current connection of an identity, with what a reader needs to end or correct it. */
export interface ProfileConnection {
  relationId: string
  type: string
  participants: Array<{ role: string; id: string | null; label: string }>
  /** The role held in it, such as a job title. */
  title: string | null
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
  /** The day an event took place or is to take place, at the precision it is known. */
  happened: string | null
  connections: ProfileConnection[]
}

/**
 * Connections shown per identity: what holds between them and others before what merely took
 * place, the open ones first, then the most recently recorded.
 */
const CONNECTIONS_PER_PROFILE = 8
/** One dinner or payment more or less says little about someone; where they live and work does. */
const OCCASIONS = [
  'core.participation',
  'core.payment',
  'core.allocation',
  'core.about',
  'core.related_to',
  'core.knows',
]

export async function loadProfiles(
  db: Executor,
  ids: readonly string[],
  options: {
    /** Connections shown per identity; the open ones come first. */
    connections?: number
    /** Only connections of these types. */
    types?: readonly string[]
  } = {},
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
    happened: string | null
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
             LIMIT 1) AS description,
           (SELECT v.payload->>'value'
              FROM propositions p
              JOIN assertions ass ON ass.current_proposition_id = p.id
              JOIN assertion_revisions ar
                ON ar.assertion_id = ass.id AND ar.revision = ass.current_revision
              JOIN definitions d ON d.id = p.definition_id
              JOIN "values" v ON v.id = p.value_id
             WHERE p.kind = 'property' AND p.subject_id = e.id AND d.key = 'core.occurred_at'
               AND ar.status <> 'retracted' AND ar.polarity = 'positive'
             ORDER BY ar.created_at DESC, v.id
             LIMIT 1) AS happened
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
    title: string | null
    valid_from: { value?: string } | null
    valid_to: { value?: string } | null
    basis: string
    modality: string
    polarity: string
  }>`
    SELECT entity_id, relation_id, type, participants, title, valid_from, valid_to,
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
               (SELECT v.text_value
                  FROM propositions tp
                  JOIN assertions ta ON ta.current_proposition_id = tp.id
                  JOIN assertion_revisions tr
                    ON tr.assertion_id = ta.id AND tr.revision = ta.current_revision
                  JOIN definitions td ON td.id = tp.definition_id
                  JOIN "values" v ON v.id = tp.value_id
                 WHERE tp.kind = 'property' AND tp.subject_id = r.id
                   AND td.key = 'core.role_title' AND tr.status <> 'retracted'
                 ORDER BY tr.created_at DESC, v.id
                 LIMIT 1) AS title,
               ar.valid_from, ar.valid_to, ar.basis, ar.modality, ar.polarity,
               row_number() OVER (
                 PARTITION BY mine.object_id
                 ORDER BY (d.key IN (${sql.join(OCCASIONS)})), (ar.valid_to IS NULL) DESC, ar.created_at DESC, d.key,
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
           ${options.types ? sql`AND d.key IN (${sql.join(options.types)})` : sql``}
      ) ranked
     WHERE rank <= ${options.connections ?? CONNECTIONS_PER_PROFILE}
     ORDER BY entity_id, rank
  `.execute(db)
  const byEntity = new Map<string, ProfileConnection[]>()
  for (const row of connections.rows) {
    const list = byEntity.get(row.entity_id) ?? []
    list.push({
      relationId: row.relation_id,
      type: row.type,
      participants: row.participants,
      title: row.title,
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
      happened: row.happened,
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
  return `    · relation ${connection.relationId} ${connection.type}(${roles})${connection.title ? ` as “${connection.title}”` : ''}${period}${
    qualifiers.length ? ` [${qualifiers.join(', ')}]` : ''
  }`
}

/** A profile as the reader sees it: names, kind, what it is, and its current connections. */
export function formatProfile(profile: EntityProfile, ownerId: string): string {
  const others = profile.names.filter((name) => name !== profile.label)
  const lines = [
    `- existing ${profile.id} | ${profile.label}${
      others.length ? ` | also ${others.join(', ')}` : ''
    } | types=${profile.typeKeys.join(',') || 'unclassified'}${
      profile.happened ? ` | on ${profile.happened.slice(0, 10)}` : ''
    }${profile.described ? ' | no name known yet' : ''}`,
  ]
  if (profile.description)
    lines.push(`    ${truncate(profile.description.replace(/\s+/g, ' '), 240)}`)
  for (const connection of profile.connections) {
    lines.push(formatConnection(connection, profile.id, ownerId))
  }
  return lines.join('\n')
}
