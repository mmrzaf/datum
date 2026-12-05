import { captureSource } from '@datum/application'
import type { ExtractionResult } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  AiProviderError,
  approveProposal,
  interpretSource,
  updateProposal,
} from '@datum/intelligence'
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
      { tempId: 'passport', label: 'Renew passport', types: ['core.task'], confidence: 0.9 },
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
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
    ...overrides,
  }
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

  it('does not integrate when review is required, and approves after review', async () => {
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
    await expect(approveProposal(world.context, pending.id)).rejects.toThrow(
      /suggested definitions/i,
    )
    await handle.db
      .updateTable('proposals')
      .set({ extraction: JSON.stringify(extraction()) })
      .where('id', '=', pending.id)
      .execute()
    const approved = await approveProposal(world.context, pending.id)
    expect(approved.changesetId).toBeTruthy()
  })

  it('lets the owner correct a blocked proposal before approving', async () => {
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
    await expect(approveProposal(world.context, pending.id)).rejects.toThrow(
      /suggested definitions/i,
    )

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
