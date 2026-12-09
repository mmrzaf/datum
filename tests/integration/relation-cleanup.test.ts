import { captureSource, runCommands } from '@datum/application'
import type { DatabaseHandle } from '@datum/database'
import { dedupeRelations } from '@datum/intelligence'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
})
afterAll(async () => {
  await handle.close()
})

async function idsByLabel(labels: string[]): Promise<Map<string, string>> {
  const rows = await sql<{ id: string; label: string }>`
    SELECT id, label FROM v_object_label
     WHERE label IN (${sql.join(
       labels.map((label) => sql`${label}`),
       sql`, `,
     )})
  `.execute(handle.db)
  return new Map(rows.rows.map((row) => [row.label, row.id]))
}

describe('relation cleanup', () => {
  it('retracts duplicate relations and keeps one survivor', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-cleanup-entities',
      commands: [
        { kind: 'createEntity', label: 'Cleanup Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Cleanup Friend', typeKeys: ['core.person'] },
      ],
    })
    const ids = await idsByLabel(['Cleanup Person', 'Cleanup Friend'])
    const person = ids.get('Cleanup Person')
    const friend = ids.get('Cleanup Friend')
    expect(person).toBeTruthy()
    expect(friend).toBeTruthy()
    if (!person || !friend) return

    for (const key of ['dedupe-cleanup-a', 'dedupe-cleanup-b']) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.friendship',
            roles: {
              person: { entityId: person },
              friend: { entityId: friend },
            },
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
          },
        ],
      })
    }

    const before = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
       WHERE d.key = 'core.friendship'
    `.execute(handle.db)
    expect(before.rows[0]?.count).toBe('2')

    const report = await dedupeRelations(world.context)
    expect(report.groups).toBe(1)
    expect(report.mergedRelations).toBe(1)

    const current = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE d.key = 'core.friendship' AND ar.status <> 'retracted'
    `.execute(handle.db)
    expect(current.rows[0]?.count).toBe('1')
  })

  it('copies unique property claims from a duplicate before retracting it', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-property-entities',
      commands: [
        { kind: 'createEntity', label: 'Property Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Property Friend', typeKeys: ['core.person'] },
      ],
    })
    const ids = await idsByLabel(['Property Person', 'Property Friend'])
    const person = ids.get('Property Person')
    const friend = ids.get('Property Friend')
    expect(person).toBeTruthy()
    expect(friend).toBeTruthy()
    if (!person || !friend) return

    for (const [key, description] of [
      ['dedupe-property-a', 'first copy'],
      ['dedupe-property-b', 'second copy'],
    ] as const) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.friendship',
            roles: {
              person: { entityId: person },
              friend: { entityId: friend },
            },
            properties: [
              {
                propertyKey: 'core.description',
                value: { kind: 'text', value: description },
              },
            ],
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
          },
        ],
      })
    }

    await dedupeRelations(world.context)

    const descriptions = await sql<{ count: string }>`
      SELECT count(DISTINCT v.text_value)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN propositions prop ON prop.subject_id = r.id AND prop.kind = 'property'
        JOIN definitions pd ON pd.id = prop.definition_id
        JOIN assertions pa ON pa.current_proposition_id = prop.id
        JOIN assertion_revisions par ON par.assertion_id = pa.id AND par.revision = pa.current_revision
        JOIN values v ON v.id = prop.value_id
       WHERE d.key = 'core.friendship'
         AND pd.key = 'core.description'
         AND ar.status <> 'retracted'
         AND par.status <> 'retracted'
    `.execute(handle.db)
    expect(descriptions.rows[0]?.count).toBe('2')
  })

  async function educationAt(
    labels: [string, string],
    periods: ReadonlyArray<readonly [string, string, string] | readonly [string]>,
  ): Promise<void> {
    await runCommands(world.context, {
      idempotencyKey: `${labels[0]}-entities`,
      commands: [
        { kind: 'createEntity', label: labels[0], typeKeys: ['core.person'] },
        { kind: 'createEntity', label: labels[1], typeKeys: ['core.organization'] },
      ],
    })
    const ids = await idsByLabel(labels)
    const student = ids.get(labels[0])
    const school = ids.get(labels[1])
    if (!student || !school) throw new Error('fixture entities missing')
    for (const [key, from, to] of periods) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.education',
            roles: {
              student: { entityId: student },
              institution: { entityId: school },
            },
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
            ...(from && to
              ? {
                  validity: {
                    kind: 'interval' as const,
                    from: { kind: 'date' as const, value: from, precision: 'month' as const },
                    to: { kind: 'date' as const, value: to, precision: 'month' as const },
                  },
                }
              : {}),
          },
        ],
      })
    }
  }

  async function currentEducation(): Promise<
    Array<{ kind: string; from: string | null; to: string | null }>
  > {
    const rows = await sql<{ kind: string; from: string | null; to: string | null }>`
      SELECT ar.validity_kind AS kind, ar.valid_from::text AS from, ar.valid_to::text AS to
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE d.key = 'core.education' AND ar.status <> 'retracted'
       ORDER BY ar.valid_from::text NULLS LAST
    `.execute(handle.db)
    return rows.rows
  }

  it('unions overlapping periods of the same stint', async () => {
    await educationAt(
      ['Validity Person', 'Validity School'],
      [
        ['dedupe-validity-a', '2022-09', '2024-06'],
        ['dedupe-validity-b', '2023-01', '2026-12'],
      ],
    )
    await dedupeRelations(world.context)
    const rows = await currentEducation()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('interval')
    expect(rows[0]?.from).toContain('2022-09')
    expect(rows[0]?.to).toContain('2026-12')
  })

  it('keeps separate stints with a gap between them as separate relations', async () => {
    await educationAt(
      ['Stint Person', 'Stint School'],
      [
        ['dedupe-stint-a', '2015-09', '2017-06'],
        ['dedupe-stint-b', '2021-09', '2023-06'],
      ],
    )
    const report = await dedupeRelations(world.context)
    expect(report.mergedRelations).toBe(0)
    const rows = await currentEducation()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.to).toContain('2017-06')
    expect(rows[1]?.from).toContain('2021-09')
  })

  it("keeps someone else's claim apart from the owner's same connection", async () => {
    await educationAt(['Told Person', 'Told School'], [['dedupe-told-owner']])
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-told-teller',
      commands: [{ kind: 'createEntity', label: 'Told Teller', typeKeys: ['core.person'] }],
    })
    const ids = await idsByLabel(['Told Person', 'Told School', 'Told Teller'])
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-told-claim',
      commands: [
        {
          kind: 'recordRelation',
          typeKey: 'core.education',
          roles: {
            student: { entityId: ids.get('Told Person') as string },
            institution: { entityId: ids.get('Told School') as string },
          },
          basis: 'reported',
          status: 'unverified',
          assertedById: ids.get('Told Teller') as string,
        },
      ],
    })
    const report = await dedupeRelations(world.context)
    expect(report.mergedRelations).toBe(0)
    expect(await currentEducation()).toHaveLength(2)
  })

  it('leaves an undated copy alone when it could belong to either stint', async () => {
    await educationAt(
      ['Undated Person', 'Undated School'],
      [
        ['dedupe-undated-a', '2015-09', '2017-06'],
        ['dedupe-undated-b', '2021-09', '2023-06'],
        ['dedupe-undated-c'],
      ],
    )
    const report = await dedupeRelations(world.context)
    expect(report.mergedRelations).toBe(0)
    expect(report.skippedGroups).toBe(1)
    expect(await currentEducation()).toHaveLength(3)
  })

  it('folds an undated copy into the only stint it can mean', async () => {
    await educationAt(
      ['Single Person', 'Single School'],
      [['dedupe-single-a', '2015-09', '2017-06'], ['dedupe-single-b']],
    )
    const report = await dedupeRelations(world.context)
    expect(report.mergedRelations).toBe(1)
    const rows = await currentEducation()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.from).toContain('2015-09')
  })

  it('keeps different role titles separate', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-role-entities',
      commands: [
        { kind: 'createEntity', label: 'Role Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Role Company', typeKeys: ['core.organization'] },
      ],
    })
    const ids = await idsByLabel(['Role Person', 'Role Company'])
    const person = ids.get('Role Person')
    const company = ids.get('Role Company')
    expect(person).toBeTruthy()
    expect(company).toBeTruthy()
    if (!person || !company) return

    for (const [key, role] of [
      ['dedupe-role-a', 'CTO'],
      ['dedupe-role-b', 'Engineer'],
    ] as const) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.employment',
            roles: {
              employee: { entityId: person },
              employer: { entityId: company },
            },
            properties: [{ propertyKey: 'core.role_title', value: { kind: 'text', value: role } }],
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
          },
        ],
      })
    }

    const report = await dedupeRelations(world.context)
    expect(report.groups).toBe(0)
    const current = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM relations r
        JOIN definitions d ON d.id = r.definition_id
        JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
        JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
       WHERE d.key = 'core.employment' AND ar.status <> 'retracted'
    `.execute(handle.db)
    expect(current.rows[0]?.count).toBe('2')
  })

  it('merges education programmes that differ only by a generic qualifier', async () => {
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-programme-entities',
      commands: [
        { kind: 'createEntity', label: 'Programme Student', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Programme University', typeKeys: ['core.organization'] },
      ],
    })
    const ids = await idsByLabel(['Programme Student', 'Programme University'])
    const student = ids.get('Programme Student')
    const university = ids.get('Programme University')
    expect(student).toBeTruthy()
    expect(university).toBeTruthy()
    if (!student || !university) return

    for (const [key, title] of [
      ['dedupe-programme-a', 'Industrial Engineering'],
      ['dedupe-programme-b', 'Industrial Engineering student'],
    ] as const) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.education',
            roles: {
              student: { entityId: student },
              institution: { entityId: university },
            },
            properties: [{ propertyKey: 'core.role_title', value: { kind: 'text', value: title } }],
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
          },
        ],
      })
    }

    const report = await dedupeRelations(world.context)
    expect(report.groups).toBe(1)
    expect(report.mergedRelations).toBe(1)

    const current = await sql<{ relations: string; titles: string }>`
      SELECT
        (SELECT count(*)::text
           FROM relations r
           JOIN definitions d ON d.id = r.definition_id
           JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
           JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
           JOIN assertions a ON a.current_proposition_id = p.id
           JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
          WHERE d.key = 'core.education' AND ar.status <> 'retracted') AS relations,
        (SELECT count(*)::text
           FROM propositions p
           JOIN definitions d ON d.id = p.definition_id
           JOIN assertions a ON a.current_proposition_id = p.id
           JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
          WHERE p.kind = 'property' AND d.key = 'core.role_title'
            AND ar.status <> 'retracted') AS titles
    `.execute(handle.db)
    expect(current.rows[0]?.relations).toBe('1')
    expect(current.rows[0]?.titles).toBe('1')
  })

  it('merges a whole-source evidence record with a located span', async () => {
    const captured = await captureSource(world.context, {
      text: 'Cleanup Person is friends with Cleanup Friend.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'dedupe-whole-source-capture',
    })
    await runCommands(world.context, {
      idempotencyKey: 'dedupe-whole-source-entities',
      commands: [
        { kind: 'createEntity', label: 'Cleanup Person', typeKeys: ['core.person'] },
        { kind: 'createEntity', label: 'Cleanup Friend', typeKeys: ['core.person'] },
      ],
    })
    const ids = await idsByLabel(['Cleanup Person', 'Cleanup Friend'])
    const person = ids.get('Cleanup Person')
    const friend = ids.get('Cleanup Friend')
    expect(person).toBeTruthy()
    expect(friend).toBeTruthy()
    if (!person || !friend) return

    for (const [key, excerpt] of [
      ['dedupe-whole-source-a', undefined],
      ['dedupe-whole-source-b', 'Cleanup Person is friends with Cleanup Friend'],
    ] as const) {
      await runCommands(world.context, {
        idempotencyKey: key,
        commands: [
          {
            kind: 'recordRelation',
            typeKey: 'core.friendship',
            roles: {
              person: { entityId: person },
              friend: { entityId: friend },
            },
            basis: 'stated',
            status: 'accepted',
            modality: 'actual',
            polarity: 'positive',
            evidence: [
              {
                sourceRevisionId: captured.sourceRevisionId,
                ...(excerpt ? { excerpt } : {}),
              },
            ],
          },
        ],
      })
    }

    const report = await dedupeRelations(world.context)
    expect(report.groups).toBe(1)
    expect(report.mergedRelations).toBe(1)

    const evidence = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM evidence e
        JOIN assertion_revisions ar ON ar.id = e.assertion_revision_id
        JOIN assertions a ON a.id = ar.assertion_id
       WHERE ar.revision = a.current_revision
         AND ar.status <> 'retracted'
         AND e.excerpt IN ('Whole source', 'Cleanup Person is friends with Cleanup Friend')
    `.execute(handle.db)
    expect(evidence.rows[0]?.count).toBe('2')
  })
})
