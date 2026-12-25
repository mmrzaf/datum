import { captureSource } from '@datum/application'
import { type ExtractionRef, type ExtractionResult, todayIsoDate } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  AiProviderError,
  approveProposal,
  getProposal,
  interpretSource,
  pruneInvalidExtraction,
  reviewExtraction,
  reviseProposal,
  updateProposal,
} from '@datum/intelligence'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assessLinks } from '../../packages/intelligence/src/resolve/decide'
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

const TEXT =
  'Met Daniel today. He develops embedded systems. Need to pay €240 electricity bill before December 15. Also need to renew my passport.'

function extraction(overrides: Partial<ExtractionResult> = {}): ExtractionResult {
  return {
    summary: 'Met Daniel; noted an electricity obligation and a passport task.',
    entities: [
      { tempId: 'daniel', label: 'Daniel', types: ['core.person'], confidence: 0.95 },
      { tempId: 'embedded', label: 'Embedded systems', types: ['core.skill'], confidence: 0.9 },
      {
        tempId: 'provider',
        label: 'Electricity provider',
        types: ['core.organization'],
        confidence: 0.8,
      },
      { tempId: 'passport', label: 'Passport renewal', types: ['core.task'], confidence: 0.9 },
    ],
    relations: [
      {
        type: 'core.expertise',
        roles: { person: { kind: 'temp', id: 'daniel' }, skill: { kind: 'temp', id: 'embedded' } },
        properties: [],
        basis: 'reported',
        modality: 'actual',
        polarity: 'positive',
        assertedBy: { kind: 'temp', id: 'daniel' },
        confidence: 0.9,
        evidence: [{ quote: 'He develops embedded systems', relation: 'supports' }],
      },
      {
        type: 'core.obligation',
        roles: { debtor: { kind: 'me' }, creditor: { kind: 'temp', id: 'provider' } },
        properties: [
          { property: 'core.amount', value: { kind: 'money', amount: '240', currency: 'EUR' } },
          { property: 'core.due', value: { kind: 'date', value: '2026-12-15', precision: 'day' } },
        ],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        confidence: 0.9,
        evidence: [
          { quote: 'Need to pay €240 electricity bill before December 15', relation: 'supports' },
        ],
      },
    ],
    claims: [
      {
        subject: { kind: 'temp', id: 'passport' },
        property: 'core.action',
        value: { kind: 'text', value: 'Renew passport' },
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        confidence: 0.9,
        evidence: [{ quote: 'need to renew my passport', relation: 'supports' }],
      },
    ],
    updates: [],
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
    ...overrides,
  }
}

function assertionRoleExtraction(): ExtractionResult {
  return extraction({
    entities: [
      {
        tempId: 'opinion',
        label: 'Opinion of the manager',
        types: ['core.entity'],
        confidence: 0.8,
      },
    ],
    relations: [
      {
        type: 'core.assessment',
        roles: {
          assessor: { kind: 'me' },
          subject: { kind: 'temp', id: 'opinion' },
        },
        properties: [],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        confidence: 0.8,
        evidence: [{ quote: 'I think my manager is insincere', relation: 'supports' }],
      },
    ],
    claims: [],
  })
}

function providerReturning(value: ExtractionResult): AiProvider {
  return {
    name: 'fake',
    model: 'fake-model',
    embeddingModel: null,
    async chat() {
      return { content: JSON.stringify(value), toolCalls: [] }
    },
    async embed() {
      return []
    },
    async probe() {
      return true
    },
  }
}

async function sourceRevision(text = TEXT) {
  const captured = await captureSource(world.context, {
    text,
    sourceKind: 'capture',
    interpret: false,
    idempotencyKey: `extraction-${crypto.randomUUID()}`,
  })
  return captured.sourceRevisionId
}

describe('AI interpretation pipeline', () => {
  it('validates and auto-integrates a grounded owner-stated extraction', async () => {
    const revisionId = await sourceRevision()
    const grounded = extraction({
      entities: [
        { tempId: 'daniel', label: 'Daniel', types: ['core.person'], confidence: 0.95 },
        { tempId: 'embedded', label: 'Embedded systems', types: ['core.skill'], confidence: 0.9 },
        { tempId: 'passport', label: 'Passport', types: ['core.task'], confidence: 0.9 },
      ],
      relations: [
        {
          type: 'core.expertise',
          roles: {
            person: { kind: 'temp', id: 'daniel' },
            skill: { kind: 'temp', id: 'embedded' },
          },
          properties: [],
          basis: 'stated',
          modality: 'actual',
          polarity: 'positive',
          assertedBy: { kind: 'me' },
          confidence: 0.95,
          evidence: [{ quote: 'He develops embedded systems', relation: 'supports' }],
        },
      ],
      claims: [
        {
          subject: { kind: 'temp', id: 'passport' },
          property: 'core.action',
          value: { kind: 'text', value: 'renew my passport' },
          basis: 'stated',
          modality: 'actual',
          polarity: 'positive',
          confidence: 0.95,
          evidence: [{ quote: 'need to renew my passport', relation: 'supports' }],
        },
      ],
    })
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(grounded),
      autoIntegrate: true,
    })
    expect(result.status).toBe('completed')
    expect(result.requiresReview).toBe(false)
    expect(result.integration).toBeDefined()
    const proposal = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    expect(proposal.status).toBe('approved')
    const relations = await handle.db.selectFrom('relations').selectAll().execute()
    expect(relations).toHaveLength(1)
    const evidence = await handle.db.selectFrom('evidence').selectAll().execute()
    expect(evidence.length).toBeGreaterThanOrEqual(2)
    const aliases = await handle.db.selectFrom('identity_aliases').select(['label']).execute()
    expect(aliases.map((alias) => alias.label)).toEqual(
      expect.arrayContaining(['Daniel', 'Embedded systems', 'Passport']),
    )
  })

  it('records a later capture that refers to established identities and an intention', async () => {
    const first = await sourceRevision()
    await interpretSource(world.context, {
      sourceRevisionId: first,
      provider: providerReturning(
        extraction({
          entities: [
            { tempId: 'daniel', label: 'Daniel', types: ['core.person'], confidence: 0.95 },
            {
              tempId: 'embedded',
              label: 'Embedded systems',
              types: ['core.skill'],
              confidence: 0.9,
            },
          ],
          relations: [],
          claims: [],
        }),
      ),
      autoIntegrate: true,
    })
    const alias = async (label: string) =>
      (
        await handle.db
          .selectFrom('identity_aliases')
          .select('entity_id')
          .where('label', '=', label)
          .executeTakeFirstOrThrow()
      ).entity_id
    const danielId = await alias('Daniel')
    const skillId = await alias('Embedded systems')

    const text = 'Daniel works with embedded systems. I need to send Daniel the proposal by Monday.'
    const second = await sourceRevision(text)
    const result = await interpretSource(world.context, {
      sourceRevisionId: second,
      provider: providerReturning(
        extraction({
          entities: [
            {
              tempId: 'proposal',
              label: 'Proposal Daniel',
              types: ['core.task'],
              confidence: 0.9,
            },
          ],
          relations: [
            {
              type: 'core.expertise',
              roles: {
                person: { kind: 'existing', id: danielId },
                skill: { kind: 'existing', id: skillId },
              },
              properties: [],
              basis: 'stated',
              modality: 'actual',
              polarity: 'positive',
              assertedBy: { kind: 'me' },
              confidence: 0.95,
              evidence: [{ quote: 'Daniel works with embedded systems', relation: 'supports' }],
            },
          ],
          claims: [
            {
              subject: { kind: 'temp', id: 'proposal' },
              property: 'core.action',
              value: { kind: 'text', value: 'send Daniel the proposal' },
              basis: 'stated',
              modality: 'intended',
              polarity: 'positive',
              assertedBy: { kind: 'me' },
              confidence: 0.9,
              evidence: [{ quote: 'I need to send Daniel the proposal', relation: 'supports' }],
            },
          ],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.reviewReasons).toEqual([])
    expect(result.requiresReview).toBe(false)
    const proposal = await handle.db
      .selectFrom('proposals')
      .select(['status', 'diagnostics'])
      .where('source_revision_id', '=', second)
      .executeTakeFirstOrThrow()
    expect(proposal.status).toBe('approved')
    expect(proposal.diagnostics).toEqual([])

    if (!result.proposalId) throw new Error('Expected a proposal id')
    const detail = await getProposal(world.context, result.proposalId)
    expect(detail).not.toBeNull()
    expect(detail?.preview.relations[0]?.roles).toContainEqual({
      role: 'person',
      label: 'Daniel',
    })
    expect(detail?.preview.claims[0]).toMatchObject({
      subjectLabel: 'Proposal Daniel',
      valueLabel: 'send Daniel the proposal',
    })
  })

  async function establish(label: string): Promise<string> {
    const revision = await sourceRevision(`${label} came by.`)
    await interpretSource(world.context, {
      sourceRevisionId: revision,
      provider: providerReturning(
        extraction({
          entities: [{ tempId: 'p', label, types: ['core.person'], confidence: 0.95 }],
          relations: [],
          claims: [],
        }),
      ),
      autoIntegrate: true,
    })
    return (
      await handle.db
        .selectFrom('identity_aliases')
        .select('entity_id')
        .where('label', '=', label)
        .executeTakeFirstOrThrow()
    ).entity_id
  }

  async function aliasesOf(entityId: string): Promise<string[]> {
    const rows = await handle.db
      .selectFrom('identity_aliases')
      .select('label')
      .where('entity_id', '=', entityId)
      .orderBy('label')
      .execute()
    return rows.map((row) => row.label)
  }

  function skillOf(person: ExtractionRef, quote: string): ExtractionResult['relations'][number] {
    return {
      type: 'core.expertise',
      roles: { person, skill: { kind: 'temp', id: 'skill' } },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      confidence: 0.95,
      evidence: [{ quote, relation: 'supports' }],
    }
  }

  it('holds a link to an identity whose names the mention does not match', async () => {
    const oskar = await establish('Oskar Lindqvist')
    const text = 'Benedikt knows pottery glazing.'
    const revision = await sourceRevision(text)
    const result = await interpretSource(world.context, {
      sourceRevisionId: revision,
      provider: providerReturning(
        extraction({
          entities: [
            {
              tempId: 'b',
              label: 'Benedikt',
              types: ['core.person'],
              existingId: oskar,
              confidence: 0.95,
            },
            { tempId: 'skill', label: 'pottery glazing', types: ['core.skill'], confidence: 0.9 },
          ],
          relations: [skillOf({ kind: 'temp', id: 'b' }, 'Benedikt knows pottery glazing')],
          claims: [],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(true)
    expect(result.integration?.affectedObjects.map((item) => item.id) ?? []).not.toContain(oskar)
    expect(await aliasesOf(oskar)).toEqual(['Oskar Lindqvist'])
    const proposal = await handle.db
      .selectFrom('proposals')
      .select('diagnostics')
      .where('source_revision_id', '=', revision)
      .executeTakeFirstOrThrow()
    expect(JSON.stringify(proposal.diagnostics)).toContain('IDENTITY_LINK_UNCONFIRMED')
  })

  it('asks when the note says who someone is to the owner and the one it knows is nothing to them', async () => {
    const bruno = await establish('Bruno Falk')
    const linked = async (text: string) =>
      interpretSource(world.context, {
        sourceRevisionId: await sourceRevision(text),
        provider: providerReturning(
          extraction({
            entities: [
              {
                tempId: 'b',
                label: 'Bruno Falk',
                types: ['core.person'],
                existingId: bruno,
                identityEvidence: text,
                confidence: 0.95,
              },
              { tempId: 'skill', label: 'plastering', types: ['core.skill'], confidence: 0.9 },
            ],
            relations: [skillOf({ kind: 'temp', id: 'b' }, text)],
            claims: [],
          }),
        ),
        autoIntegrate: true,
      })
    const introduced = await linked('My neighbour Bruno knows plastering.')
    expect(introduced.requiresReview).toBe(true)
    expect(introduced.integration?.affectedObjects.map((item) => item.id) ?? []).not.toContain(
      bruno,
    )
    expect((await linked('Bruno knows plastering.')).requiresReview).toBe(false)
  })

  it('takes who "he" is from what Datum had just said, and only that', async () => {
    const oskar = await establish('Oskar Lindqvist')
    const decide = async (answering?: string) => {
      const { byTempId } = await assessLinks(handle.db, {
        ownerId: world.ownerId,
        sourceText: 'He is moving in spring.',
        ...(answering ? { answering } : {}),
        extraction: extraction({
          entities: [
            {
              tempId: 'o',
              label: 'Oskar Lindqvist',
              types: [],
              existingId: oskar,
              identityEvidence: 'He is moving',
              confidence: 0.9,
            },
          ],
          relations: [],
          claims: [],
        }),
      })
      return byTempId.get('o')?.kind
    }
    expect(await decide()).toBe('unconfirmed')
    expect(await decide('How is Oskar doing?')).toBe('confirmed')
  })

  it('asks before giving a person a name they are not known by', async () => {
    const neighbour = await establish('Daniel')
    const text = 'Lunch with Daniel Kaya. Daniel Kaya knows pottery glazing.'
    const revision = await sourceRevision(text)
    const result = await interpretSource(world.context, {
      sourceRevisionId: revision,
      provider: providerReturning(
        extraction({
          entities: [
            {
              tempId: 'd',
              label: 'Daniel Kaya',
              types: ['core.person'],
              existingId: neighbour,
              identityEvidence: 'Lunch with Daniel Kaya',
              confidence: 0.95,
            },
            { tempId: 'skill', label: 'pottery glazing', types: ['core.skill'], confidence: 0.9 },
          ],
          relations: [skillOf({ kind: 'temp', id: 'd' }, 'Daniel Kaya knows pottery glazing')],
          claims: [],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(true)
    expect(await aliasesOf(neighbour)).toEqual(['Daniel'])
    const proposal = await handle.db
      .selectFrom('proposals')
      .select('diagnostics')
      .where('source_revision_id', '=', revision)
      .executeTakeFirstOrThrow()
    expect(JSON.stringify(proposal.diagnostics)).toContain('who is not known as “Kaya”')
  })

  it('holds a direct reference to an identity the note never names', async () => {
    const oskar = await establish('Oskar Lindqvist')
    const text = 'Someone at the studio knows pottery glazing.'
    const revision = await sourceRevision(text)
    const result = await interpretSource(world.context, {
      sourceRevisionId: revision,
      provider: providerReturning(
        extraction({
          entities: [
            { tempId: 'skill', label: 'pottery glazing', types: ['core.skill'], confidence: 0.9 },
          ],
          relations: [
            skillOf({ kind: 'existing', id: oskar }, 'Someone at the studio knows pottery glazing'),
          ],
          claims: [],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(true)
    const relations = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM relation_participants WHERE object_id = ${oskar}
    `.execute(handle.db)
    expect(relations.rows[0]?.count).toBe('0')
  })

  it('accepts a first-name reference without adding it as another alias', async () => {
    const oskar = await establish('Oskar Lindqvist')
    const text = 'Oskar knows pottery glazing.'
    const revision = await sourceRevision(text)
    const result = await interpretSource(world.context, {
      sourceRevisionId: revision,
      provider: providerReturning(
        extraction({
          entities: [
            {
              tempId: 'o',
              label: 'Oskar',
              types: ['core.person'],
              existingId: oskar,
              confidence: 0.95,
            },
            { tempId: 'skill', label: 'pottery glazing', types: ['core.skill'], confidence: 0.9 },
          ],
          relations: [skillOf({ kind: 'temp', id: 'o' }, 'Oskar knows pottery glazing')],
          claims: [],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(false)
    expect(await aliasesOf(oskar)).toEqual(['Oskar Lindqvist'])
    const relations = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM relation_participants WHERE object_id = ${oskar}
    `.execute(handle.db)
    expect(relations.rows[0]?.count).toBe('1')
  })

  async function interpret(text: string, value: ExtractionResult) {
    const revision = await sourceRevision(text)
    const result = await interpretSource(world.context, {
      sourceRevisionId: revision,
      provider: providerReturning(value),
      autoIntegrate: true,
    })
    return { revision, result }
  }

  async function diagnosticsOf(revision: string): Promise<string> {
    const proposal = await handle.db
      .selectFrom('proposals')
      .select('diagnostics')
      .where('source_revision_id', '=', revision)
      .executeTakeFirstOrThrow()
    return JSON.stringify(proposal.diagnostics)
  }

  async function preferredName(entityId: string): Promise<string | undefined> {
    const row = await handle.db
      .selectFrom('identity_aliases')
      .select('label')
      .where('entity_id', '=', entityId)
      .where('is_preferred', '=', true)
      .executeTakeFirst()
    return row?.label
  }

  function describeAs(label: string, description: string, types = ['core.person']) {
    return extraction({
      entities: [{ tempId: 'p', label, types, description, confidence: 0.95 }],
      relations: [],
      claims: [],
    })
  }

  it('confirms a link the note makes by describing what is known, without a name', async () => {
    await interpret(
      'Sketched the harbour sensor project: cheap buoys measuring water temperature.',
      describeAs('harbour sensor project', 'Cheap buoys measuring water temperature.', [
        'core.project',
      ]),
    )
    const project = (
      await handle.db
        .selectFrom('identity_aliases')
        .select('entity_id')
        .where('label', '=', 'harbour sensor project')
        .executeTakeFirstOrThrow()
    ).entity_id
    const text = 'The buoys drained their batteries in five weeks.'
    const { result } = await interpret(
      text,
      extraction({
        entities: [
          {
            tempId: 'h',
            label: 'harbour sensor project',
            types: [],
            existingId: project,
            identityEvidence: 'The buoys',
            confidence: 0.9,
          },
        ],
        relations: [],
        claims: [
          {
            subject: { kind: 'temp', id: 'h' },
            property: 'core.description',
            value: { kind: 'text', value: 'The buoys drained their batteries in five weeks.' },
            basis: 'observed',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.9,
            evidence: [{ quote: text, relation: 'supports' }],
          },
        ],
      }),
    )
    expect(result.requiresReview).toBe(false)
    const described = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM propositions
       WHERE subject_id = ${project} AND kind = 'property'
    `.execute(handle.db)
    expect(described.rows[0]?.count).toBe('2')
    expect(await aliasesOf(project)).toEqual(['harbour sensor project'])
  })

  it('asks who is meant when a bare name fits two people, and links when the note tells', async () => {
    const kaya = (
      await interpret('Daniel Kaya came by.', describeAs('Daniel Kaya', 'Works with 3D printers.'))
    ).result
    const weber = (
      await interpret('Daniel Weber came by.', describeAs('Daniel Weber', 'An architect.'))
    ).result
    const kayaId = kaya.integration?.affectedObjects.find(
      (item) => item.label === 'Daniel Kaya',
    )?.id
    expect(kayaId).toBeDefined()
    expect(weber.requiresReview).toBe(false)
    const linkedTo = (text: string, quote: string) =>
      interpret(
        text,
        extraction({
          entities: [
            {
              tempId: 'd',
              label: 'Daniel',
              types: ['core.person'],
              existingId: kayaId as string,
              identityEvidence: quote,
              confidence: 0.95,
            },
            { tempId: 'skill', label: 'pottery glazing', types: ['core.skill'], confidence: 0.9 },
          ],
          relations: [skillOf({ kind: 'temp', id: 'd' }, quote)],
          claims: [],
        }),
      )
    const bare = await linkedTo('Daniel knows pottery glazing.', 'Daniel knows pottery glazing')
    expect(bare.result.requiresReview).toBe(true)
    expect(await diagnosticsOf(bare.revision)).toContain('IDENTITY_LINK_AMBIGUOUS')
    const told = await linkedTo(
      'Daniel, the one with the 3D printers, knows pottery glazing.',
      'Daniel, the one with the 3D printers, knows pottery glazing',
    )
    expect(told.result.requiresReview).toBe(false)
  })

  it('learns a real name for an identity known by a description, and a fuller name', async () => {
    const company = await interpret(
      'Sam is starting a company.',
      extraction({
        entities: [
          {
            tempId: 'c',
            label: 'the company Sam is starting',
            labelKind: 'description',
            types: ['core.organization'],
            confidence: 0.9,
          },
        ],
        relations: [],
        claims: [],
      }),
    )
    const companyId = company.result.integration?.affectedObjects.find(
      (item) => item.kind === 'entity',
    )?.id as string
    await interpret(
      "Sam's company is called Kiln Labs.",
      extraction({
        entities: [
          {
            tempId: 'c',
            label: 'Kiln Labs',
            types: [],
            existingId: companyId,
            identityEvidence: "Sam's company",
            confidence: 0.9,
          },
        ],
        relations: [],
        claims: [],
      }),
    )
    expect(await preferredName(companyId)).toBe('Kiln Labs')

    const neighbour = await interpret(
      'My neighbour Daniel came by.',
      describeAs('Daniel (neighbour)', 'An architect who lives next door.'),
    )
    const neighbourId = neighbour.result.integration?.affectedObjects.find(
      (item) => item.kind === 'entity',
    )?.id as string
    expect(await preferredName(neighbourId)).toBe('Daniel')
    await interpret(
      "My neighbour Daniel's surname is Weber: a parcel came for Daniel Weber.",
      extraction({
        entities: [
          {
            tempId: 'd',
            label: 'Daniel Weber',
            types: [],
            existingId: neighbourId,
            identityEvidence: 'My neighbour Daniel',
            confidence: 0.9,
          },
        ],
        relations: [],
        claims: [],
      }),
    )
    expect(await preferredName(neighbourId)).toBe('Daniel Weber')
  })

  it('ends a connection a later note says has stopped, and corrects it on the owner’s word', async () => {
    const started = await interpret(
      'Tomas works at the Maassluis ferry yard.',
      extraction({
        entities: [
          { tempId: 't', label: 'Tomas', types: ['core.person'], confidence: 0.95 },
          {
            tempId: 'y',
            label: 'Maassluis ferry yard',
            types: ['core.organization'],
            confidence: 0.95,
          },
        ],
        relations: [
          {
            type: 'core.employment',
            roles: { employee: { kind: 'temp', id: 't' }, employer: { kind: 'temp', id: 'y' } },
            properties: [],
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            validity: {
              kind: 'interval',
              from: { kind: 'date', value: '2024', precision: 'year' },
            },
            confidence: 0.95,
            evidence: [{ quote: 'Tomas works at the Maassluis ferry yard', relation: 'supports' }],
          },
        ],
        claims: [],
      }),
    )
    expect(started.result.requiresReview).toBe(false)
    const relation = await sql<{ id: string }>`
      SELECT r.id FROM relations r JOIN definitions d ON d.id = r.definition_id
       WHERE d.key = 'core.employment'
    `.execute(handle.db)
    const relationId = relation.rows[0]?.id as string
    const validity = async () =>
      (
        await sql<{
          valid_from: { value: string } | null
          valid_to: { value: string; approximate?: boolean } | null
          evidence: string
        }>`
          SELECT ar.valid_from, ar.valid_to,
                 (SELECT count(*)::text FROM evidence ev WHERE ev.assertion_revision_id = ar.id) AS evidence
            FROM relations r
            JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
            JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
            JOIN assertions a ON a.current_proposition_id = p.id
            JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
           WHERE r.id = ${relationId}
        `.execute(handle.db)
      ).rows[0]

    const ended = await interpret(
      'Tomas left the ferry yard.',
      extraction({
        entities: [],
        relations: [],
        claims: [],
        updates: [
          {
            relation: relationId,
            change: 'ended',
            basis: 'stated',
            confidence: 0.9,
            evidence: [{ quote: 'Tomas left the ferry yard', relation: 'supports' }],
          },
        ],
      }),
    )
    expect(ended.result.requiresReview).toBe(false)
    const afterEnd = await validity()
    expect(afterEnd?.valid_from?.value).toBe('2024')
    expect(afterEnd?.valid_to?.value).toBe(todayIsoDate(world.context.timezone).slice(0, 7))
    expect(afterEnd?.valid_to?.approximate).toBe(true)
    expect(afterEnd?.evidence).toBe('2')

    const corrected = await interpret(
      'Correction: Tomas worked at the ferry yard until September 2025.',
      extraction({
        entities: [],
        relations: [],
        claims: [],
        updates: [
          {
            relation: relationId,
            change: 'corrected',
            to: { kind: 'date', value: '2025-09', precision: 'month' },
            basis: 'stated',
            confidence: 0.9,
            evidence: [{ quote: 'until September 2025', relation: 'supports' }],
          },
        ],
      }),
    )
    // The owner's own correction is their word on their own record.
    expect(corrected.result.requiresReview).toBe(false)
    expect((await validity())?.valid_to?.value).toBe('2025-09')
  })

  it('makes a plan a fact once a later note says it came true', async () => {
    const planned = await interpret(
      'Tilda starts at Orrin Boatworks in 2031.',
      extraction({
        entities: [
          { tempId: 't', label: 'Tilda', types: ['core.person'], confidence: 0.95 },
          { tempId: 'o', label: 'Orrin Boatworks', types: ['core.organization'], confidence: 0.95 },
        ],
        relations: [
          {
            type: 'core.employment',
            roles: { employee: { kind: 'temp', id: 't' }, employer: { kind: 'temp', id: 'o' } },
            basis: 'stated',
            modality: 'intended',
            polarity: 'positive',
            validity: {
              kind: 'interval',
              from: { kind: 'date', value: '2031', precision: 'year' },
            },
            properties: [],
            confidence: 0.95,
            evidence: [{ quote: 'Tilda starts at Orrin Boatworks', relation: 'supports' }],
          },
        ],
        claims: [],
      }),
    )
    const relationId = planned.result.integration?.affectedObjects.find(
      (item) => item.kind === 'relation',
    )?.id as string
    const text = 'Tilda had her first week at the boatworks, earlier than planned.'
    const started = await interpret(
      text,
      extraction({
        entities: [],
        relations: [],
        claims: [],
        updates: [
          {
            relation: relationId,
            change: 'started',
            basis: 'stated',
            confidence: 0.9,
            evidence: [{ quote: 'her first week at the boatworks', relation: 'supports' }],
          },
        ],
      }),
    )
    expect(started.result.requiresReview).toBe(false)
    const now = (
      await sql<{ modality: string; status: string; from: { value: string } }>`
        SELECT ar.modality, ar.status, ar.valid_from AS "from"
          FROM propositions p
          JOIN relation_revisions rr ON rr.id = p.relation_revision_id
          JOIN assertions a ON a.current_proposition_id = p.id
          JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
         WHERE rr.relation_id = ${relationId} AND p.kind = 'relation'
      `.execute(handle.db)
    ).rows[0]
    expect(now).toMatchObject({ modality: 'actual', status: 'accepted' })
    // The planned day is still ahead, so it cannot be the day it began.
    expect(now?.from.value).toBe(todayIsoDate(world.context.timezone).slice(0, 7))
  })

  it("keeps someone's word on a connection beside what another person said of it", async () => {
    const approved = async (revision: string) => {
      const proposal = await handle.db
        .selectFrom('proposals')
        .select(['id', 'status'])
        .where('source_revision_id', '=', revision)
        .executeTakeFirstOrThrow()
      if (proposal.status !== 'approved') await approveProposal(world.context, proposal.id)
    }
    const first = await interpret(
      'Joss says Priya is leaving Calder Freight in the summer.',
      extraction({
        entities: [
          { tempId: 'j', label: 'Joss', types: ['core.person'], confidence: 0.95 },
          { tempId: 'p', label: 'Priya', types: ['core.person'], confidence: 0.95 },
          { tempId: 'c', label: 'Calder Freight', types: ['core.organization'], confidence: 0.95 },
        ],
        relations: [
          {
            type: 'core.employment',
            roles: { employee: { kind: 'temp', id: 'p' }, employer: { kind: 'temp', id: 'c' } },
            properties: [],
            basis: 'reported',
            modality: 'possible',
            polarity: 'positive',
            validity: {
              kind: 'interval',
              from: { kind: 'date', value: '2019', precision: 'year' },
              to: { kind: 'date', value: '2025-07', precision: 'month' },
            },
            assertedBy: { kind: 'temp', id: 'j' },
            confidence: 0.8,
            evidence: [{ quote: 'Priya is leaving Calder Freight', relation: 'supports' }],
          },
        ],
        claims: [],
      }),
    )
    await approved(first.revision)
    const people = await sql<{ label: string; id: string }>`
      SELECT label, entity_id AS id FROM identity_aliases WHERE label IN ('Joss', 'Priya')
    `.execute(handle.db)
    const id = (label: string) => people.rows.find((row) => row.label === label)?.id as string
    const employment = async () =>
      (
        await sql<{
          id: string
          asserted_by_id: string | null
          modality: string
          valid_from: { value: string } | null
          valid_to: { value: string } | null
        }>`
          SELECT r.id, ar.asserted_by_id, ar.modality, ar.valid_from, ar.valid_to
            FROM relations r
            JOIN definitions d ON d.id = r.definition_id AND d.key = 'core.employment'
            JOIN relation_revisions rr ON rr.relation_id = r.id AND rr.revision = r.current_revision
            JOIN propositions p ON p.relation_revision_id = rr.id AND p.kind = 'relation'
            JOIN assertions a ON a.current_proposition_id = p.id
            JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
           ORDER BY r.created_at
        `.execute(handle.db)
      ).rows
    const [rumour] = await employment()

    const later = await interpret(
      "Priya told me she's staying at Calder Freight until 2027.",
      extraction({
        entities: [],
        relations: [],
        claims: [],
        updates: [
          {
            relation: rumour?.id as string,
            change: 'corrected',
            to: { kind: 'date', value: '2027', precision: 'year' },
            basis: 'reported',
            assertedBy: { kind: 'existing', id: id('Priya') },
            confidence: 0.85,
            evidence: [
              { quote: "she's staying at Calder Freight until 2027", relation: 'supports' },
            ],
          },
        ],
      }),
    )
    await approved(later.revision)

    const [joss, priya] = await employment()
    expect(joss).toMatchObject({
      id: rumour?.id,
      asserted_by_id: id('Joss'),
      modality: 'possible',
      valid_from: { value: '2019' },
      valid_to: { value: '2025-07' },
    })
    // Her own word carries only the date she gave, none of Joss's.
    expect(priya).toMatchObject({
      asserted_by_id: id('Priya'),
      modality: 'actual',
      valid_from: null,
      valid_to: { value: '2027' },
    })
  })

  it('does not leave a decision behind when only a model warning remains', async () => {
    const revisionId = await sourceRevision()
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(
        extraction({
          entities: [
            { tempId: 'passport', label: 'Passport', types: ['core.task'], confidence: 0.9 },
          ],
          relations: [],
          claims: [
            {
              subject: { kind: 'temp', id: 'passport' },
              property: 'core.action',
              value: { kind: 'text', value: 'renew my passport' },
              basis: 'stated',
              modality: 'intended',
              polarity: 'positive',
              assertedBy: { kind: 'me' },
              confidence: 0.95,
              evidence: [{ quote: 'need to renew my passport', relation: 'supports' }],
            },
          ],
          warnings: ['No deadline was given for the passport.'],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(false)
    const proposal = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    expect(proposal.status).toBe('approved')
    const stored = proposal.extraction as {
      warnings?: string[]
    }
    expect(stored.warnings).toEqual(['No deadline was given for the passport.'])
  })

  it('rejects an invented assertedBy and reference value before integration', async () => {
    const unknown = '00000000-0000-4000-8000-000000000001'
    const { review } = await reviewExtraction(
      world.context,
      'Acme works in the market.',
      extraction({
        entities: [
          { tempId: 'acme', label: 'Acme', types: ['core.organization'], confidence: 0.9 },
        ],
        relations: [],
        claims: [
          {
            subject: { kind: 'temp', id: 'acme' },
            property: 'core.industry',
            value: { kind: 'reference', id: unknown },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            assertedBy: { kind: 'existing', id: unknown },
            confidence: 0.9,
            evidence: [{ quote: 'Acme works in the market', relation: 'supports' }],
          },
        ],
      }),
    )
    const unknownReferences = review.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'UNKNOWN_REFERENCE',
    )
    expect(unknownReferences.length).toBeGreaterThanOrEqual(2)
    expect(review.requiresReview).toBe(true)
  })

  it('rejects an assertion-only role filled by an entity', async () => {
    const source = 'I think my manager is insincere.'
    const { review } = await reviewExtraction(world.context, source, assertionRoleExtraction())
    expect(review.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'ROLE_TYPE_MISMATCH',
        message: expect.stringContaining('core.assessment.subject'),
      }),
    )
    expect(review.requiresReview).toBe(true)

    const pruned = await pruneInvalidExtraction(world.context, source, assertionRoleExtraction())
    expect(pruned.removed.relations).toBe(1)
    expect(pruned.extraction.relations).toHaveLength(0)
    expect(pruned.remainingBlocking).toHaveLength(0)
  })

  it('adds a connection found by the relation audit', async () => {
    const revisionId = await sourceRevision('Alice and Bob are classmates.')
    let calls = 0
    const provider: AiProvider = {
      name: 'audit-fake',
      model: 'audit-fake',
      embeddingModel: null,
      async chat(request) {
        calls += 1
        const system = request.messages.find((message) => message.role === 'system')?.content ?? ''
        if (system.includes('relation auditor')) {
          return {
            content: JSON.stringify({
              relations: [
                {
                  type: 'core.classmate',
                  roles: {
                    person: { kind: 'temp', id: 'alice' },
                    classmate: { kind: 'temp', id: 'bob' },
                  },
                  properties: [],
                  basis: 'stated',
                  modality: 'actual',
                  polarity: 'positive',
                  confidence: 0.9,
                  evidence: [{ quote: 'Alice and Bob are classmates', relation: 'supports' }],
                },
              ],
              warnings: [],
            }),
            toolCalls: [],
          }
        }
        return {
          content: JSON.stringify(
            extraction({
              entities: [
                { tempId: 'alice', label: 'Alice', types: ['core.person'], confidence: 0.9 },
                { tempId: 'bob', label: 'Bob', types: ['core.person'], confidence: 0.9 },
              ],
              relations: [],
              claims: [],
            }),
          ),
          toolCalls: [],
        }
      },
      async embed() {
        return []
      },
      async probe() {
        return true
      },
    }
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider,
      autoIntegrate: false,
    })
    expect(calls).toBe(2)
    const proposal = await handle.db
      .selectFrom('proposals')
      .select('extraction')
      .where('id', '=', result.proposalId!)
      .executeTakeFirstOrThrow()
    const stored =
      typeof proposal.extraction === 'string'
        ? (JSON.parse(proposal.extraction) as ExtractionResult)
        : (proposal.extraction as ExtractionResult)
    expect(stored.relations).toHaveLength(1)
    expect(stored.relations[0]?.type).toBe('core.classmate')
  })

  it('accepts a quote that dropped Markdown emphasis from a timeline line', async () => {
    const { review } = await reviewExtraction(
      world.context,
      '- **Around 2022:** Took the konkur.',
      extraction({
        entities: [{ tempId: 'konkur', label: 'Konkur', types: ['core.event'], confidence: 0.9 }],
        relations: [
          {
            type: 'core.participation',
            roles: {
              participant: { kind: 'me' },
              event: { kind: 'temp', id: 'konkur' },
            },
            properties: [],
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.9,
            evidence: [{ quote: 'Around 2022: Took the konkur', relation: 'supports' }],
          },
        ],
        claims: [],
      }),
    )
    expect(review.diagnostics.some((diagnostic) => diagnostic.code === 'EVIDENCE_NOT_FOUND')).toBe(
      false,
    )
  })

  it('flags an unrecorded connection without blocking a clear capture', async () => {
    const { review } = await reviewExtraction(
      world.context,
      'Alice and Bob are classmates.',
      extraction({
        entities: [
          { tempId: 'alice', label: 'Alice', types: ['core.person'], confidence: 0.9 },
          { tempId: 'bob', label: 'Bob', types: ['core.person'], confidence: 0.9 },
        ],
        relations: [],
        claims: [],
      }),
    )
    expect(review.diagnostics.some((item) => item.code === 'MISSING_CONNECTION')).toBe(true)
    expect(review.diagnostics.some((item) => item.code === 'UNLINKED_MENTION')).toBe(true)
    expect(review.requiresReview).toBe(false)
  })

  it('allows an organization to be the owned party in an ownership relation', async () => {
    const { review } = await reviewExtraction(
      world.context,
      'Sam owns the Acme factory.',
      extraction({
        entities: [
          { tempId: 'owner', label: 'Sam', types: ['core.person'], confidence: 0.9 },
          {
            tempId: 'factory',
            label: 'Acme factory',
            types: ['core.organization'],
            confidence: 0.9,
          },
        ],
        relations: [
          {
            type: 'core.ownership',
            roles: {
              owner: { kind: 'temp', id: 'owner' },
              asset: { kind: 'temp', id: 'factory' },
            },
            properties: [],
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.9,
            evidence: [{ quote: 'Sam owns the Acme factory', relation: 'supports' }],
          },
        ],
        claims: [],
      }),
    )
    expect(review.diagnostics.filter((item) => item.code === 'ROLE_TYPE_MISMATCH')).toHaveLength(0)
  })

  it('treats a value outside a property allowed list as a blocking review item', async () => {
    const { review } = await reviewExtraction(
      world.context,
      'My Persian is native.',
      extraction({
        entities: [{ tempId: 'persian', label: 'Persian', types: ['core.skill'], confidence: 0.9 }],
        relations: [],
        claims: [
          {
            subject: { kind: 'temp', id: 'persian' },
            property: 'core.skill_level',
            value: { kind: 'text', value: 'native' },
            basis: 'stated',
            modality: 'actual',
            polarity: 'positive',
            confidence: 0.9,
            evidence: [{ quote: 'My Persian is native.', relation: 'supports' }],
          },
        ],
      }),
    )
    expect(review.requiresReview).toBe(true)
    expect(review.diagnostics.map((item) => item.code)).toContain('INVALID_VALUE')
  })

  it('keeps a reported claim unverified until the owner reviews it', async () => {
    const revisionId = await sourceRevision()
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(extraction()),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(true)
    expect(result.integration).toBeUndefined()
    const pending = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    await approveProposal(world.context, pending.id)
    const expertise = await handle.db
      .selectFrom('assertion_revisions')
      .innerJoin('propositions', 'propositions.id', 'assertion_revisions.proposition_id')
      .innerJoin('definitions', 'definitions.id', 'propositions.definition_id')
      .select(['assertion_revisions.status'])
      .where('definitions.key', '=', 'core.expertise')
      .where('propositions.kind', '=', 'relation')
      .execute()
    expect(expertise.length).toBeGreaterThan(0)
    expect(expertise.every((row) => row.status === 'unverified')).toBe(true)
  })

  it('does not integrate when review is required, and approves without the suggested type', async () => {
    const revisionId = await sourceRevision()
    const withSuggestion = extraction({
      suggestedDefinitions: [
        {
          key: 'personal.electricity_market',
          kind: 'entity_type',
          label: 'Electricity market',
          description: 'A proposed concept.',
          rationale: 'The capture talks about a provider.',
        },
      ],
    })
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(withSuggestion),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(true)
    const pending = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    expect(pending.status).toBe('pending')
    // A suggested type the owner has not created does not block the rest of the findings.
    const approved = await approveProposal(world.context, pending.id)
    expect(approved.changesetId).toBeTruthy()
  })

  it('revises a proposal in place, grounds the correction as evidence and still approves', async () => {
    const revisionId = await sourceRevision()
    await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(
        extraction({
          suggestedDefinitions: [
            {
              key: 'personal.electricity_market',
              kind: 'entity_type',
              label: 'Electricity market',
              description: 'A proposed concept.',
            },
          ],
        }),
      ),
      autoIntegrate: false,
    })
    const pending = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    const sourcesBefore = await handle.db.selectFrom('sources').select('id').execute()

    const correction = 'Daniel is my neighbour'
    const base = extraction()
    const revised = await reviseProposal(
      world.context,
      providerReturning({
        ...base,
        relations: [
          {
            ...(base.relations[0] as ExtractionResult['relations'][number]),
            evidence: [{ quote: correction, relation: 'supports' }],
          },
        ],
        clarifications: [{ question: 'Anything else?', rationale: 'x', candidates: [] }],
      }),
      pending.id,
      correction,
    )

    expect(revised.status).toBe('pending')
    expect(revised.extraction.suggestedDefinitions).toEqual([])
    expect(revised.extraction.clarifications).toEqual([])
    expect(revised.diagnostics.map((item) => item.code)).not.toContain('EVIDENCE_NOT_FOUND')
    expect(await handle.db.selectFrom('sources').select('id').execute()).toHaveLength(
      sourcesBefore.length,
    )
    const approved = await approveProposal(world.context, pending.id)
    expect(approved.changesetId).toBeTruthy()
  })

  it('lets the owner correct a proposal before approving', async () => {
    const revisionId = await sourceRevision()
    const blocked = extraction({
      suggestedDefinitions: [
        {
          key: 'personal.electricity_market',
          kind: 'entity_type',
          label: 'Electricity market',
          description: 'A proposed concept.',
        },
      ],
    })
    await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(blocked),
      autoIntegrate: true,
    })
    const pending = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()

    const corrected = await updateProposal(world.context, pending.id, {
      extraction: { ...extraction(), summary: 'Owner-corrected summary.' },
      note: 'Dismissed a suggestion that does not apply.',
    })
    expect(corrected.edited).toBe(true)
    expect(corrected.summary).toBe('Owner-corrected summary.')
    expect(corrected.extraction.suggestedDefinitions).toEqual([])
    expect(corrected.reviewReasons.join(' ')).not.toMatch(/suggested definitions/i)

    const stored = await handle.db
      .selectFrom('proposals')
      .select(['original_extraction', 'note'])
      .where('id', '=', pending.id)
      .executeTakeFirstOrThrow()
    expect(stored.note).toBe('Dismissed a suggestion that does not apply.')
    expect(JSON.stringify(stored.original_extraction)).toContain('personal.electricity_market')

    const approved = await approveProposal(world.context, pending.id)
    expect(approved.changesetId).toBeTruthy()
    const aliases = await handle.db.selectFrom('identity_aliases').select('label').execute()
    expect(aliases.map((alias) => alias.label)).toContain('Daniel')
  })

  it('does not integrate a proposal that became empty after correction', async () => {
    const revisionId = await sourceRevision()
    const noise = extraction({
      entities: [],
      relations: [],
      claims: [],
      unresolved: [{ mention: 'hiu', reason: 'A typo with no inferable meaning.' }],
    })
    await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(noise),
      autoIntegrate: true,
    })
    const pending = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    const corrected = await updateProposal(world.context, pending.id, {
      extraction: { ...noise, unresolved: [] },
    })
    expect(corrected.unresolvedCount).toBe(0)
    await expect(approveProposal(world.context, pending.id)).rejects.toThrow(/no records/i)
  })

  it('rejects unsupported evidence and keeps the proposal out of canonical data', async () => {
    const revisionId = await sourceRevision()
    const invalid = extraction()
    invalid.relations[0] = {
      ...invalid.relations[0]!,
      evidence: [{ quote: 'He writes kernel patches', relation: 'supports' }],
    }
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(invalid),
      autoIntegrate: true,
    })
    expect(result.requiresReview).toBe(true)
    expect(result.integration).toBeUndefined()
    expect(await handle.db.selectFrom('relations').selectAll().execute()).toEqual([])
    const proposal = await handle.db.selectFrom('proposals').selectAll().executeTakeFirstOrThrow()
    expect(proposal.status).toBe('pending')
    expect(JSON.stringify(proposal.diagnostics)).toContain('EVIDENCE_NOT_FOUND')
  })

  it('stops before creating a proposal when interpretation is cancelled', async () => {
    const revisionId = await sourceRevision()
    let started: (() => void) | undefined
    const began = new Promise<void>((resolve) => {
      started = resolve
    })
    const provider: AiProvider = {
      ...providerReturning(extraction()),
      async chat(request) {
        started?.()
        return await new Promise((_resolve, reject) => {
          request.signal?.addEventListener(
            'abort',
            () => reject(new AiProviderError('AI_CANCELLED', 'Cancelled')),
            { once: true },
          )
        })
      },
    }
    const controller = new AbortController()
    const pending = interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider,
      autoIntegrate: true,
      signal: controller.signal,
    })
    await began
    controller.abort()
    const result = await pending
    expect(result.status).toBe('failed')
    expect(result.error?.code).toBe('AI_CANCELLED')
    expect(await handle.db.selectFrom('proposals').selectAll().execute()).toEqual([])
    expect(await handle.db.selectFrom('relations').selectAll().execute()).toEqual([])
    const attempt = await handle.db
      .selectFrom('interpretation_attempts')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(attempt.status).toBe('failed')
    expect(attempt.error_code).toBe('AI_CANCELLED')
  })

  it('records a failed attempt without losing the source', async () => {
    const revisionId = await sourceRevision()
    const provider: AiProvider = {
      ...providerReturning(extraction()),
      async chat() {
        return { content: 'not json', toolCalls: [] }
      },
    }
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider,
      autoIntegrate: true,
    })
    expect(result.status).toBe('failed')
    const attempt = await handle.db
      .selectFrom('interpretation_attempts')
      .selectAll()
      .executeTakeFirstOrThrow()
    expect(attempt.status).toBe('failed')
    expect(attempt.error_code).toBeTruthy()
    const source = await handle.db
      .selectFrom('source_revisions')
      .selectAll()
      .where('id', '=', revisionId)
      .executeTakeFirstOrThrow()
    expect(source.content_text).toBe(TEXT)
  })

  it('asks again from the same messages when an answer is cut off at the output limit', async () => {
    const revisionId = await sourceRevision()
    const sent: number[] = []
    const provider: AiProvider = {
      ...providerReturning(extraction()),
      async chat(request) {
        sent.push(request.messages.length)
        return sent.length === 1
          ? {
              content: '',
              toolCalls: [],
              finishReason: 'length',
              usage: { completionTokens: 8192 },
            }
          : { content: JSON.stringify(extraction()), toolCalls: [] }
      },
    }
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider,
      autoIntegrate: true,
    })
    expect(result.status).not.toBe('failed')
    expect(sent[1]).toBe(sent[0])
  })
})

describe('capture lifecycle', () => {
  it('persists a clarification alongside safely integrated information', async () => {
    const revisionId = await sourceRevision('Met Mira at the print shop.')
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(
        extraction({
          summary: 'Met Mira.',
          entities: [{ tempId: 'mira', label: 'Mira', types: ['core.person'], confidence: 0.9 }],
          relations: [],
          claims: [
            {
              subject: { kind: 'temp', id: 'mira' },
              property: 'core.description',
              value: { kind: 'text', value: 'At the print shop' },
              basis: 'stated',
              modality: 'actual',
              polarity: 'positive',
              confidence: 0.9,
              evidence: [{ quote: 'Met Mira at the print shop', relation: 'supports' }],
            },
          ],
          clarifications: [
            {
              question: 'Is this the same Mira from the studio?',
              rationale: 'Identity changes where the claim belongs.',
              candidates: ['Same Mira', 'Someone new'],
            },
          ],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.status).toBe('completed')
    expect(result.proposalId).toBeTruthy()
    const rows = await sql<{ question: string; status: string; candidates: unknown }>`
      SELECT question, status, candidates FROM clarifications ORDER BY created_at
    `.execute(world.context.db)
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.question).toContain('same Mira')
    expect(rows.rows[0]?.status).toBe('open')
    // The safe claim is committed without waiting for the answer.
    const claim = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN values v ON v.id = p.value_id
       WHERE p.kind = 'property' AND v.text_value = 'At the print shop'
    `.execute(world.context.db)
    expect(Number(claim.rows[0]?.count)).toBe(1)
  })

  it('keeps a question the model asked even when it found nothing to record', async () => {
    const revisionId = await sourceRevision(
      'Met Mira at the print shop. Is she the one from the studio?',
    )
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(
        extraction({
          summary: 'Met someone called Mira.',
          entities: [],
          relations: [],
          claims: [],
          clarifications: [
            {
              question: 'Is this the same Mira from the studio?',
              rationale: 'Identity changes where the note belongs.',
              candidates: ['Same Mira', 'Someone new'],
            },
          ],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.status).toBe('empty')
    const rows = await sql<{ question: string; status: string; proposal_id: string | null }>`
      SELECT question, status, proposal_id FROM clarifications
    `.execute(world.context.db)
    expect(rows.rows).toEqual([
      { question: 'Is this the same Mira from the studio?', status: 'open', proposal_id: null },
    ])
  })

  it('applies the safe portion of a mixed capture and leaves the rest for judgment', async () => {
    const revisionId = await sourceRevision(
      'Daniel develops embedded systems. The other one might be the same person.',
    )
    const result = await interpretSource(world.context, {
      sourceRevisionId: revisionId,
      provider: providerReturning(
        extraction({
          summary: 'Daniel and an ambiguous second mention.',
          entities: [
            { tempId: 'daniel', label: 'Daniel', types: ['core.person'], confidence: 0.95 },
          ],
          relations: [],
          claims: [
            {
              subject: { kind: 'temp', id: 'daniel' },
              property: 'core.description',
              value: { kind: 'text', value: 'Develops embedded systems' },
              basis: 'stated',
              modality: 'actual',
              polarity: 'positive',
              confidence: 0.95,
              evidence: [{ quote: 'Daniel develops embedded systems', relation: 'supports' }],
            },
          ],
          unresolved: [
            {
              mention: 'the other one',
              reason: 'The capture does not identify who this refers to.',
            },
          ],
        }),
      ),
      autoIntegrate: true,
    })
    expect(result.status).toBe('completed')
    expect(result.requiresReview).toBe(true)
    expect(result.integration?.affectedObjects.length).toBeGreaterThan(0)
    const proposal = await sql<{
      status: string
      extraction: unknown
      auto_integrated: unknown
    }>`
      SELECT status, extraction, auto_integrated FROM proposals WHERE id = ${result.proposalId}
    `.execute(world.context.db)
    expect(proposal.rows[0]?.status).toBe('pending')
    const auto = proposal.rows[0]?.auto_integrated as { claims?: number } | null
    expect(auto?.claims).toBe(1)
    const remaining =
      typeof proposal.rows[0]?.extraction === 'string'
        ? JSON.parse(proposal.rows[0].extraction as string)
        : proposal.rows[0]?.extraction
    expect((remaining as { claims: unknown[] }).claims).toHaveLength(0)
    expect((remaining as { unresolved: unknown[] }).unresolved).toHaveLength(1)

    const claim = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN values v ON v.id = p.value_id
       WHERE p.kind = 'property' AND v.text_value = 'Develops embedded systems'
    `.execute(world.context.db)
    expect(Number(claim.rows[0]?.count)).toBe(1)
  })

  it('does not let a decision race the automatic safe-subset write', async () => {
    const revisionId = await sourceRevision('A capture whose safe part is being applied.')
    const inserted = await world.context.db
      .insertInto('proposals')
      .values({
        source_revision_id: revisionId,
        status: 'pending',
        extraction: JSON.stringify(extraction()),
        diagnostics: JSON.stringify([]),
        review: JSON.stringify({ requiresReview: true, reasons: [], autoApplying: true }),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await expect(approveProposal(world.context, inserted.id)).rejects.toMatchObject({
      code: 'CONFLICT',
    })
  })

  it('gives later captures the thread and the object context', async () => {
    const first = await captureSource(world.context, {
      text: 'First thought about the studio.',
      sourceKind: 'capture',
      interpret: false,
      idempotencyKey: 'thread-first',
    })
    const second = await captureSource(world.context, {
      text: 'Second thought about the firing.',
      sourceKind: 'capture',
      interpret: false,
      threadId: first.threadId as string,
      contextObjectIds: [world.ownerId],
      idempotencyKey: 'thread-second',
    })
    expect(second.threadId).toBe(first.threadId)
    let prompt = ''
    const provider: AiProvider = {
      name: 'capture',
      model: 'capture',
      embeddingModel: null,
      async chat(request) {
        prompt = request.messages.map((message) => message.content ?? '').join('\n')
        return {
          content: JSON.stringify(extraction({ entities: [], relations: [], claims: [] })),
          toolCalls: [],
        }
      },
      async embed() {
        return []
      },
      async probe() {
        return true
      },
    }
    const result = await interpretSource(world.context, {
      sourceRevisionId: second.sourceRevisionId,
      provider,
      autoIntegrate: false,
    })
    expect(result.status).toBe('empty')
    expect(prompt).toContain('EARLIER CAPTURES IN THIS THREAD')
    expect(prompt).toContain('First thought about the studio.')
    expect(prompt).toContain('THE OWNER WAS LOOKING AT THESE OBJECTS')
    expect(prompt).toContain('Owner')
  })
})
