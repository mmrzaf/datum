import { buildOwnerDossier, captureSource, getObjectDetail } from '@datum/application'
import type { ExtractionResult } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import {
  type AiProvider,
  AiProviderError,
  approveProposal,
  createFoundationRun,
  foundationRunDetail,
  integrateExtraction,
  loadFoundationRun,
  prepareFoundationProposal,
  runFoundation,
} from '@datum/intelligence'
import { refreshSearchDocuments, searchKnowledge } from '@datum/query'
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

const empty = (): ExtractionResult => ({
  summary: '',
  entities: [],
  relations: [],
  claims: [],
  updates: [],
  unresolved: [],
  suggestedDefinitions: [],
  clarifications: [],
  warnings: [],
})

function filler(topic: string): string {
  return `${topic} The years around this time also held ordinary routines, small changes, unfinished conversations and the practical details of daily life. I did not record every week, and I do not want an ordinary sentence to become a precise date or a stronger claim than I actually made. `.repeat(
    8,
  )
}

const SECTIONS = [
  {
    heading: 'Early life',
    text: 'My sister Mira was born two years later. Mira is family to me.',
  },
  {
    heading: 'Lisbon',
    text: 'Mira lives in Lisbon now. I visited her there once, in a year I cannot pin down.',
  },
  {
    heading: 'Work',
    text: 'I worked at Helio Systems from 2012 to 2016 as an embedded engineer.',
  },
  {
    heading: 'An old wish',
    text: 'For a long time I wanted to become a pilot, but I never trained.',
  },
  {
    heading: 'Money',
    text: 'In 2020 I owed €2,400 to the city for a tax bill. I paid it in 2021.',
  },
  {
    heading: 'A report',
    text: 'David says the workshop costs €500, but I have not paid anything.',
  },
  {
    heading: 'Atlas begins',
    text: 'Project Atlas is active. We are still building the first useful version.',
  },
  {
    heading: 'Atlas pauses',
    text: 'Project Atlas is paused while the funding review is unresolved.',
  },
  {
    heading: 'Orion',
    text: 'Orion is my current project. Orion is also the name of a band I listened to in my twenties.',
  },
  {
    heading: 'Mira and Atlas',
    text: 'Mira helped me with Project Atlas.',
  },
]

function narrative(): string {
  return SECTIONS.map(
    (section) => `## ${section.heading}\n${section.text}\n\n${filler(section.heading)}`,
  ).join('\n\n')
}

const QUOTES = {
  miraSister: 'My sister Mira was born two years later.',
  miraLisbon: 'Mira lives in Lisbon now.',
  helio: 'I worked at Helio Systems from 2012 to 2016 as an embedded engineer.',
  pilot: 'For a long time I wanted to become a pilot, but I never trained.',
  tax: 'In 2020 I owed €2,400 to the city for a tax bill.',
  david: 'David says the workshop costs €500, but I have not paid anything.',
  atlasActive: 'Project Atlas is active.',
  atlasPaused: 'Project Atlas is paused while the funding review is unresolved.',
  orionProject: 'Orion is my current project.',
  orionBand: 'Orion is also the name of a band I listened to in my twenties.',
  miraAtlas: 'Mira helped me with Project Atlas.',
}

function extractionFor(text: string): ExtractionResult {
  const result = empty()
  const addEntity = (entity: ExtractionResult['entities'][number]) => {
    result.entities.push(entity)
  }
  const addClaim = (claim: ExtractionResult['claims'][number]) => result.claims.push(claim)
  const addRelation = (relation: ExtractionResult['relations'][number]) =>
    result.relations.push(relation)

  if (text.includes('My sister Mira')) {
    addEntity({ tempId: 'mira', label: 'Mira', types: ['core.person'], confidence: 0.97 })
    addRelation({
      type: 'core.family',
      roles: { person: { kind: 'me' }, relative: { kind: 'temp', id: 'mira' } },
      properties: [{ property: 'core.description', value: { kind: 'text', value: 'sister' } }],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      confidence: 0.97,
      evidence: [{ quote: QUOTES.miraSister, relation: 'supports' }],
    })
  }
  if (text.includes('Mira lives in Lisbon')) {
    addEntity({ tempId: 'mira', label: 'Mira', types: ['core.person'], confidence: 0.95 })
    addClaim({
      subject: { kind: 'temp', id: 'mira' },
      property: 'core.description',
      value: { kind: 'text', value: 'Lives in Lisbon' },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      confidence: 0.95,
      evidence: [{ quote: QUOTES.miraLisbon, relation: 'supports' }],
    })
  }
  if (text.includes('Helio Systems')) {
    addEntity({ tempId: 'helio', label: 'Helio Systems', types: ['core.organization'] })
    addRelation({
      type: 'core.employment',
      roles: { employee: { kind: 'me' }, employer: { kind: 'temp', id: 'helio' } },
      properties: [
        { property: 'core.role_title', value: { kind: 'text', value: 'Embedded engineer' } },
      ],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      validity: {
        kind: 'interval',
        from: { kind: 'date', value: '2012', precision: 'year' },
        to: { kind: 'date', value: '2016', precision: 'year' },
      },
      confidence: 0.95,
      evidence: [{ quote: QUOTES.helio, relation: 'supports' }],
    })
  }
  if (text.includes('become a pilot')) {
    addEntity({ tempId: 'pilot', label: 'Become a pilot', types: ['core.idea'] })
    addClaim({
      subject: { kind: 'temp', id: 'pilot' },
      property: 'core.description',
      value: { kind: 'text', value: 'A long-held wish to train as a pilot' },
      basis: 'stated',
      modality: 'desired',
      polarity: 'positive',
      confidence: 0.9,
      evidence: [{ quote: QUOTES.pilot, relation: 'supports' }],
    })
  }
  if (text.includes('tax bill')) {
    addEntity({ tempId: 'city', label: 'The city', types: ['core.organization'] })
    addRelation({
      type: 'core.obligation',
      roles: { debtor: { kind: 'me' }, creditor: { kind: 'temp', id: 'city' } },
      properties: [
        { property: 'core.amount', value: { kind: 'money', amount: '2400', currency: 'EUR' } },
        { property: 'core.settled', value: { kind: 'boolean', value: true } },
      ],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      confidence: 0.92,
      evidence: [{ quote: QUOTES.tax, relation: 'supports' }],
    })
  }
  if (text.includes('David says')) {
    addEntity({ tempId: 'david', label: 'David', types: ['core.person'] })
    addClaim({
      subject: { kind: 'me' },
      property: 'core.note',
      value: { kind: 'text', value: 'David says the workshop costs €500' },
      basis: 'reported',
      modality: 'actual',
      polarity: 'positive',
      assertedBy: { kind: 'temp', id: 'david' },
      confidence: 0.9,
      evidence: [{ quote: QUOTES.david, relation: 'supports' }],
    })
  }
  if (text.includes('Project Atlas is active')) {
    addEntity({ tempId: 'atlas', label: 'Project Atlas', types: ['core.project'] })
    addClaim({
      subject: { kind: 'temp', id: 'atlas' },
      property: 'core.project_status',
      value: { kind: 'text', value: 'active' },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      confidence: 0.95,
      evidence: [{ quote: QUOTES.atlasActive, relation: 'supports' }],
    })
  }
  if (text.includes('Project Atlas is paused')) {
    addEntity({ tempId: 'atlas', label: 'Project Atlas', types: ['core.project'] })
    addClaim({
      subject: { kind: 'temp', id: 'atlas' },
      property: 'core.project_status',
      value: { kind: 'text', value: 'paused' },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      confidence: 0.95,
      evidence: [{ quote: QUOTES.atlasPaused, relation: 'supports' }],
    })
  }
  if (text.includes('Orion is my current project')) {
    addEntity({ tempId: 'orionProject', label: 'Orion', types: ['core.project'] })
    addClaim({
      subject: { kind: 'temp', id: 'orionProject' },
      property: 'core.description',
      value: { kind: 'text', value: 'Current project' },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: QUOTES.orionProject, relation: 'supports' }],
    })
  }
  if (text.includes('Orion is also the name of a band')) {
    addEntity({ tempId: 'orionBand', label: 'Orion', types: ['core.organization'] })
    addClaim({
      subject: { kind: 'temp', id: 'orionBand' },
      property: 'core.description',
      value: { kind: 'text', value: 'A band I listened to in my twenties' },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: QUOTES.orionBand, relation: 'supports' }],
    })
  }
  result.summary =
    result.claims.length + result.relations.length > 0
      ? `Read ${result.entities.map((entity) => entity.label).join(', ')}.`
      : 'No durable claim in this section.'
  return result
}

const BRIEF = JSON.stringify({
  overview: 'A life narrative moving from Porto to Oslo, with work, family and projects.',
  eras: [
    { label: 'Later working life', from: '2012', to: '2021', summary: 'Work and obligations.' },
  ],
  recurringPeople: ['Mira', 'David'],
  themes: ['family', 'work', 'projects'],
  cautions: ['Some dates are approximate.'],
})

interface FakeProvider extends AiProvider {
  prompts: string[]
  failOn?: number
}

function fakeProvider(options: { failOn?: number } = {}): FakeProvider {
  let segmentCall = 0
  const provider: FakeProvider = {
    name: 'fake-foundation',
    model: 'fake-foundation-model',
    embeddingModel: null,
    prompts: [],
    ...(options.failOn ? { failOn: options.failOn } : {}),
    async chat(request) {
      const user =
        [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? ''
      const system = request.messages.find((message) => message.role === 'system')?.content ?? ''
      provider.prompts.push(user)
      if (system.includes('relation auditor')) {
        return { content: JSON.stringify(empty()), toolCalls: [] }
      }
      if (user.includes('cross-section JSON extraction object')) {
        const synthesis = empty()
        synthesis.summary = 'Connected Mira with Project Atlas across sections.'
        synthesis.relations.push({
          type: 'core.involvement',
          roles: {
            agent: { kind: 'temp', id: 's1_mira' },
            subject: { kind: 'temp', id: 's7_atlas' },
          },
          properties: [],
          basis: 'stated',
          modality: 'actual',
          polarity: 'positive',
          confidence: 0.9,
          evidence: [{ quote: QUOTES.miraAtlas, relation: 'supports' }],
        })
        return { content: JSON.stringify(synthesis), toolCalls: [] }
      }
      if (user.includes('BOUNDED OUTLINE')) {
        return { content: BRIEF, toolCalls: [] }
      }
      segmentCall += 1
      if (options.failOn && segmentCall === options.failOn) {
        throw new Error('The model failed deliberately')
      }
      const start = user.indexOf('---')
      const end = user.lastIndexOf('---')
      const text = start >= 0 && end > start ? user.slice(start + 3, end) : user
      return { content: JSON.stringify(extractionFor(text)), toolCalls: [] }
    },
    async embed() {
      return []
    },
    async probe() {
      return true
    },
  }
  return provider
}

async function startRun(text = narrative(), provider = fakeProvider()) {
  const captured = await captureSource(world.context, {
    text,
    title: 'A long personal narrative',
    sourceKind: 'document',
    interpret: false,
    idempotencyKey: `foundation-test:${Math.random()}`,
  })
  const created = await createFoundationRun(world.context, {
    sourceId: captured.sourceId,
    sourceRevisionId: captured.sourceRevisionId,
    title: 'A long personal narrative',
    provider,
    settings: { segmentCharacters: 3_000, maxSegments: 40 },
  })
  return { captured, created, provider }
}

describe('foundation narrative ingestion', () => {
  it('reads a multi-section narrative in bounded segments and integrates only safe material', async () => {
    const { created, provider } = await startRun()
    const outcome = await runFoundation(world.context, {
      runId: created.runId,
      provider,
      signal: new AbortController().signal,
    })
    expect(outcome.status).toBe('completed')
    expect(created.segments).toBeGreaterThan(1)

    const run = await loadFoundationRun(world.context, created.runId)
    expect(run).not.toBeNull()
    if (!run) return
    expect(run.status).toBe('completed')
    expect(run.content_text).toBe(narrative())
    const storedStats =
      typeof run.stats === 'string'
        ? (JSON.parse(run.stats) as Record<string, unknown>)
        : (run.stats as Record<string, unknown>)
    expect(storedStats).toMatchObject({
      segments: created.segments,
      completedSegments: created.segments,
      failedSegments: 0,
    })
    const detail = await foundationRunDetail(world.context, run)
    expect(detail.stats.autoApplied.claims).toBeGreaterThan(0)
    expect(detail.stats.review.claims).toBeGreaterThan(0)
    expect(detail.brief?.source).toBe('model')
    expect(detail.segments.every((segment) => segment.status === 'completed')).toBe(true)

    const mira = await sql<{ count: string; entity_id: string }>`
      SELECT count(*)::text AS count, min(entity_id::text) AS entity_id
        FROM ingestion_run_entities
       WHERE run_id = ${created.runId}
         AND lower(label) = 'mira'
    `.execute(handle.db)
    expect(mira.rows[0]?.count).toBe('1')
    const miraId = mira.rows[0]?.entity_id
    expect(miraId).toBeTruthy()
    if (miraId) {
      const detail = await getObjectDetail(world.context, miraId)
      expect(detail?.object.label).toBe('Mira')
      await refreshSearchDocuments(handle.db, [miraId])
      const search = await searchKnowledge(handle.db, { query: 'Mira', mode: 'lexical', limit: 10 })
      expect(search.hits.some((hit) => hit.id === miraId)).toBe(true)
    }

    const employment = await sql<{
      basis: string
      valid_from_date: string | null
      valid_to_date: string | null
      status: string
    }>`
      SELECT ar.basis, ar.valid_from_date, ar.valid_to_date, ar.status
        FROM assertion_revisions ar
        JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
        JOIN propositions p ON p.id = ar.proposition_id
        JOIN definitions d ON d.id = p.definition_id
       WHERE d.key = 'core.employment'
         AND ar.status = 'accepted'
       LIMIT 1
    `.execute(handle.db)
    expect(employment.rows[0]).toMatchObject({
      basis: 'stated',
      valid_from_date: '2012-01-01',
      valid_to_date: '2016-12-31',
      status: 'accepted',
    })

    const pilot = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM assertion_revisions ar
        JOIN propositions p ON p.id = ar.proposition_id
        JOIN assertions a ON a.id = ar.assertion_id AND a.current_revision = ar.revision
       WHERE ar.modality = 'desired'
         AND ar.status = 'accepted'
    `.execute(handle.db)
    expect(pilot.rows[0]?.count).toBe('0')

    const proposals = await sql<{ extraction: unknown; status: string }>`
      SELECT extraction, status FROM proposals
       WHERE ingestion_run_id = ${created.runId}
         AND NOT EXISTS (SELECT 1 FROM ingestion_segments seg WHERE seg.proposal_id = proposals.id)
    `.execute(handle.db)
    expect(proposals.rows.length).toBeGreaterThan(0)
    const consolidated = JSON.stringify(proposals.rows)
    expect(consolidated).toContain('desired')
    expect(consolidated).toContain('reported')
    expect(consolidated).toContain('core.involvement')
    expect(consolidated).toContain('Mira helped me with Project Atlas')

    expect(detail.reconciliation?.synthesis?.summary).toContain('Mira')
    expect(detail.reconciliation?.conflictCount ?? 0).toBeGreaterThan(0)

    const dossier = await buildOwnerDossier(world.context)
    expect(dossier.counts.entities).toBeGreaterThan(0)
    expect(dossier.markdown).toContain('Mira')
    expect(detail.reconciliation?.identityCandidates.length ?? 0).toBeGreaterThan(0)
    expect(detail.clarifications.length).toBeGreaterThan(0)

    // A later ordinary capture must see Mira as an existing identity candidate.
    const { interpretSource } = await import('@datum/intelligence')
    const capture = await captureSource(world.context, {
      text: 'Mira called me yesterday.',
      title: 'Mira call',
      sourceKind: 'capture',
      interpret: true,
      idempotencyKey: `foundation-followup:${Math.random()}`,
    })
    let seen = ''
    await interpretSource(world.context, {
      sourceRevisionId: capture.sourceRevisionId,
      provider: {
        name: 'capture',
        model: 'capture',
        embeddingModel: null,
        async chat(request) {
          seen = request.messages.map((message) => message.content ?? '').join('\n')
          return { content: JSON.stringify(empty()), toolCalls: [] }
        },
        async embed() {
          return []
        },
        async probe() {
          return true
        },
      },
      autoIntegrate: false,
    })
    expect(seen).toContain('Mira')
  })

  it('preserves completed sections after a model failure and resumes without duplicating identities', async () => {
    const narrativeText = narrative()
    const provider = fakeProvider({ failOn: 2 })
    const { created } = await startRun(narrativeText, provider)
    const failed = await runFoundation(world.context, {
      runId: created.runId,
      provider,
      signal: new AbortController().signal,
    })
    expect(failed.status).toBe('failed')
    const afterFailure = await loadFoundationRun(world.context, created.runId)
    expect(afterFailure?.status).toBe('failed')
    if (!afterFailure) return
    const detailAfterFailure = await foundationRunDetail(world.context, afterFailure)
    expect(detailAfterFailure.progress.completed).toBeGreaterThanOrEqual(1)

    const resumeProvider = fakeProvider()
    const resumed = await runFoundation(world.context, {
      runId: created.runId,
      provider: resumeProvider,
      signal: new AbortController().signal,
    })
    expect(resumed.status).toBe('completed')

    const mira = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM identity_aliases
       WHERE lower(label) = 'mira'
    `.execute(handle.db)
    expect(mira.rows[0]?.count).toBe('1')
  })

  it('waits where it was when the model goes out halfway, and goes on from there', async () => {
    const reader = fakeProvider()
    let answers = 2
    const provider: AiProvider = {
      ...reader,
      async chat(request) {
        if (answers-- <= 0) throw new AiProviderError('AI_LIMIT', 'used up')
        return reader.chat(request)
      },
    }
    const { created } = await startRun(narrative(), reader)
    const run = (from: AiProvider) =>
      runFoundation(world.context, {
        runId: created.runId,
        provider: from,
        signal: new AbortController().signal,
      })
    expect(await run(provider)).toMatchObject({
      status: 'waiting_model',
      error: { code: 'AI_LIMIT' },
    })
    const stored = await loadFoundationRun(world.context, created.runId)
    expect(stored).toMatchObject({ status: 'waiting_model', stage: 'queued' })
    expect((await run(fakeProvider())).status).toBe('completed')
  })

  it('cancels at a checkpoint and resumes from that checkpoint', async () => {
    const text = narrative()
    const provider = fakeProvider()
    const { created } = await startRun(text, provider)
    const controller = new AbortController()
    const cancelled = await runFoundation(world.context, {
      runId: created.runId,
      provider,
      signal: controller.signal,
      onProgress: async () => {
        if (!controller.signal.aborted) controller.abort()
      },
    })
    expect(cancelled.status).toBe('cancelled')
    const detail = await foundationRunDetail(
      world.context,
      (await loadFoundationRun(world.context, created.runId))!,
    )
    expect(detail.progress.completed).toBeGreaterThanOrEqual(1)
    expect(detail.progress.completed).toBeLessThan(detail.progress.total)
    await handle.db
      .updateTable('ingestion_runs')
      .set({ status: 'queued', stage: 'queued' })
      .where('id', '=', created.runId)
      .execute()
    const resumed = await runFoundation(world.context, {
      runId: created.runId,
      provider: fakeProvider(),
      signal: new AbortController().signal,
    })
    expect(resumed.status).toBe('completed')
  })

  it('rejects name-only identity reuse and preserves a conflicting Daniel as a separate person', async () => {
    const text =
      'My brother Daniel is an engineer. Daniel works at Bosch. Daniel from Siemens emailed me. Daniel said hello.'
    const captured = await captureSource(world.context, {
      text,
      title: 'Two Daniels',
      sourceKind: 'document',
      interpret: false,
      idempotencyKey: `identity-foundation:${Math.random()}`,
    })
    const created = await createFoundationRun(world.context, {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      title: 'Two Daniels',
      provider: fakeProvider(),
    })
    const first = empty()
    first.entities.push(
      { tempId: 'daniel', label: 'Daniel', types: ['core.person'] },
      { tempId: 'bosch', label: 'Bosch', types: ['core.organization'] },
    )
    first.relations.push(
      {
        type: 'core.family',
        roles: { person: { kind: 'me' }, relative: { kind: 'temp', id: 'daniel' } },
        properties: [{ property: 'core.description', value: { kind: 'text', value: 'brother' } }],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: 'My brother Daniel is an engineer.', relation: 'supports' }],
      },
      {
        type: 'core.employment',
        roles: {
          employee: { kind: 'temp', id: 'daniel' },
          employer: { kind: 'temp', id: 'bosch' },
        },
        properties: [],
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: 'Daniel works at Bosch.', relation: 'supports' }],
      },
    )
    const proposal = await handle.db
      .insertInto('proposals')
      .values({
        source_revision_id: captured.sourceRevisionId,
        status: 'pending',
        extraction: JSON.stringify(first),
        diagnostics: '[]',
        review: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const integrated = await integrateExtraction(world.context, {
      proposalId: proposal.id,
      sourceRevisionId: captured.sourceRevisionId,
      extraction: first,
    })
    const danielId = integrated.resolvedEntities.daniel
    expect(danielId).toBeTruthy()
    if (!danielId) return
    await handle.db
      .insertInto('ingestion_run_entities')
      .values({
        run_id: created.runId,
        entity_id: danielId,
        label: 'Daniel',
        aliases: [],
        type_keys: ['core.person'],
        first_segment_ordinal: 1,
        last_segment_ordinal: 1,
        mentions: 2,
      })
      .execute()

    const conflicting = empty()
    conflicting.entities.push(
      {
        tempId: 'daniel',
        label: 'Daniel',
        types: ['core.person'],
        existingId: danielId,
        identityEvidence: 'Daniel from Siemens emailed me.',
      },
      { tempId: 'siemens', label: 'Siemens', types: ['core.organization'] },
    )
    conflicting.relations.push({
      type: 'core.employment',
      roles: {
        employee: { kind: 'temp', id: 'daniel' },
        employer: { kind: 'temp', id: 'siemens' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'Daniel from Siemens emailed me.', relation: 'supports' }],
    })
    const prepared = await prepareFoundationProposal(world.context, conflicting, {
      runId: created.runId,
      sourceRevisionId: captured.sourceRevisionId,
      segmentText: 'Daniel from Siemens emailed me.',
      ordinal: 2,
    })
    const conflictingDaniel = prepared.entities.find((entity) => entity.tempId === 'daniel')
    expect(conflictingDaniel?.existingId).toBeUndefined()
    expect(conflictingDaniel?.identityEvidence).toBeUndefined()

    const outside = empty()
    outside.entities.push({
      tempId: 'daniel',
      label: 'Daniel',
      types: ['core.person'],
      existingId: world.ownerId,
      identityEvidence: 'Daniel said hello.',
    })
    const preparedOutside = await prepareFoundationProposal(world.context, outside, {
      runId: created.runId,
      sourceRevisionId: captured.sourceRevisionId,
      segmentText: 'Daniel said hello.',
      ordinal: 2,
    })
    expect(preparedOutside.entities[0]?.existingId).toBeUndefined()

    await handle.db
      .updateTable('ingestion_run_entities')
      .set({ last_segment_ordinal: 2 })
      .where('run_id', '=', created.runId)
      .where('entity_id', '=', danielId)
      .execute()
    const continuation = empty()
    continuation.entities.push({
      tempId: 'daniel',
      label: 'Daniel',
      types: ['core.person'],
      existingId: danielId,
      identityEvidence: 'Daniel said hello.',
    })
    const preparedContinuation = await prepareFoundationProposal(world.context, continuation, {
      runId: created.runId,
      sourceRevisionId: captured.sourceRevisionId,
      segmentText: 'Daniel said hello.',
      ordinal: 3,
    })
    expect(preparedContinuation.entities[0]?.existingId).toBe(danielId)
  })

  it('re-reads the same source for review without overwriting accepted knowledge', async () => {
    const { captured, created, provider } = await startRun()
    await runFoundation(world.context, {
      runId: created.runId,
      provider,
      signal: new AbortController().signal,
    })
    const before = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM identity_aliases WHERE lower(label) = 'mira'
    `.execute(handle.db)
    const reprocess = await createFoundationRun(world.context, {
      sourceId: captured.sourceId,
      sourceRevisionId: captured.sourceRevisionId,
      title: 'A long personal narrative',
      provider: fakeProvider(),
      settings: { segmentCharacters: 3_000, maxSegments: 40, reviewOnly: true },
      generation: 2,
      previousRunId: created.runId,
    })
    const outcome = await runFoundation(world.context, {
      runId: reprocess.runId,
      provider: fakeProvider(),
      signal: new AbortController().signal,
    })
    expect(outcome.status).toBe('completed')
    const detail = await foundationRunDetail(
      world.context,
      (await loadFoundationRun(world.context, reprocess.runId))!,
    )
    expect(detail.proposals.length).toBeGreaterThan(0)
    const proposal = detail.proposals[0]
    expect(proposal).toBeDefined()
    if (!proposal) return
    await approveProposal(world.context, proposal.id)
    const approved = await foundationRunDetail(
      world.context,
      (await loadFoundationRun(world.context, reprocess.runId))!,
    )
    expect(approved.stats.review.claims).toBe(0)
    expect(approved.stats.review.relations).toBe(0)
    const indexed = await sql<{ entities: string; documents: string }>`
      SELECT (SELECT count(*)::text FROM entities) AS entities,
             (SELECT count(*)::text FROM search_documents WHERE kind = 'entity') AS documents
    `.execute(handle.db)
    expect(indexed.rows[0]?.documents).toBe(indexed.rows[0]?.entities)
    const after = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM identity_aliases WHERE lower(label) = 'mira'
    `.execute(handle.db)
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count)
    const miraClaims = await sql<{ count: string }>`
      SELECT count(*)::text AS count
        FROM propositions p
        JOIN assertions a ON a.current_proposition_id = p.id
        JOIN assertion_revisions ar ON ar.assertion_id = a.id AND ar.revision = a.current_revision
        JOIN values v ON v.id = p.value_id
       WHERE p.kind = 'property'
         AND v.text_value = 'Lives in Lisbon'
    `.execute(handle.db)
    expect(miraClaims.rows[0]?.count).toBe('1')
  })
})
