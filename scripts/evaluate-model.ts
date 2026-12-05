/**
 * Real-model extraction evaluation. It uses synthetic captures only and a
 * separate database; it never reads the owner's records.
 *
 *   DATABASE_URL_TEST=postgres://... pnpm eval:model
 *
 * Set DATUM_AI_PROVIDER/DATUM_AI_BASE_URL/DATUM_AI_MODEL as for the app. The
 * script exits non-zero when no model is configured, so an unavailable model is
 * never reported as a passing evaluation.
 */
import { randomUUID } from 'node:crypto'
import { type ExtractionResult, extractionResultSchema } from '@datum/contracts'
import {
  createDatabase,
  migrateToLatest,
  resetSchemaForTests,
  seedCoreOntology,
} from '@datum/database'
import { buildExtractionContext, createProvider, extractionSystemPrompt } from '@datum/intelligence'
import { foldLabel } from '@datum/kernel'
import { loadEnvFile } from '../apps/server/src/bootstrap.js'
import { loadConfig } from '../apps/server/src/config.js'

loadEnvFile()

interface EvalCase {
  name: string
  text: string
  people: string[]
  relations: string[]
  claims: string[]
  modalities: string[]
  evidenceMustContain: string[]
}

const CASES: EvalCase[] = [
  {
    name: 'family and work history',
    text: 'My sister Mira was born in 1988. She worked at Helio Systems from 2012 to 2016.',
    people: ['Mira', 'Helio Systems'],
    relations: ['core.family', 'core.employment'],
    claims: [],
    modalities: ['actual'],
    evidenceMustContain: ['Mira', 'Helio Systems'],
  },
  {
    name: 'reported claim',
    text: 'David says Daniel earns €80,000 a year, but I have not seen the contract.',
    people: ['David', 'Daniel'],
    relations: [],
    claims: ['core.compensation'],
    modalities: ['actual'],
    evidenceMustContain: ['David says', '80,000'],
  },
  {
    name: 'past intention',
    text: 'For years I wanted to become a pilot, but I never trained.',
    people: [],
    relations: [],
    claims: ['core.note', 'core.description'],
    modalities: ['intended', 'desired'],
    evidenceMustContain: ['wanted to become a pilot'],
  },
  {
    name: 'uncertain date and negation',
    text: 'Around 1999 I stopped working at Bosch. I do not work there now.',
    people: ['Bosch'],
    relations: ['core.employment'],
    claims: [],
    modalities: ['actual'],
    evidenceMustContain: ['Around 1999', 'do not work'],
  },
  {
    name: 'two people with the same name',
    text: 'Daniel from Bosch called. Daniel from Siemens sent an email the same day.',
    people: ['Daniel', 'Bosch', 'Siemens'],
    relations: ['core.employment'],
    claims: [],
    modalities: ['actual'],
    evidenceMustContain: ['Daniel from Bosch', 'Daniel from Siemens'],
  },
]

async function main(): Promise<void> {
  const config = loadConfig()
  const testUrl = process.env.DATABASE_URL_TEST
  if (!testUrl) {
    throw new Error('Set DATABASE_URL_TEST to an isolated, disposable PostgreSQL database')
  }
  if (testUrl === config.databaseUrl) {
    throw new Error('Refusing to evaluate against the application database')
  }
  const provider = createProvider({
    provider: config.ai.provider,
    baseUrl: config.ai.baseUrl,
    ...(config.ai.apiKey ? { apiKey: config.ai.apiKey } : {}),
    ...(Object.keys(config.ai.headers).length > 0 ? { headers: config.ai.headers } : {}),
    model: config.ai.model,
    ...(config.ai.embeddingModel ? { embeddingModel: config.ai.embeddingModel } : {}),
    timeoutMs: config.ai.timeoutMs,
    temperature: config.ai.extractionTemperature,
  })
  if (!provider) {
    throw new Error('No model is configured; set DATUM_AI_PROVIDER and DATUM_AI_MODEL')
  }
  const handle = createDatabase({ connectionString: testUrl, maxConnections: 2 })
  try {
    await resetSchemaForTests(handle.db)
    const migration = await migrateToLatest(handle.db)
    if (!migration.ok) throw migration.error
    await seedCoreOntology(handle)
    const ownerId = randomUUID()
    await handle.db.insertInto('objects').values({ id: ownerId, kind: 'entity' }).execute()
    await handle.db.insertInto('entities').values({ id: ownerId }).execute()
    await handle.db
      .insertInto('identity_aliases')
      .values({
        entity_id: ownerId,
        label: 'Eval owner',
        normalized: 'eval owner',
        kind: 'name',
        is_preferred: true,
      })
      .execute()
    const context = {
      db: handle.db,
      ownerEntityId: ownerId,
      actorId: ownerId,
      timezone: 'Europe/Berlin',
      locale: 'en',
      baseCurrency: 'EUR',
      autoIntegrate: false,
      confidenceThreshold: 0.55,
    }
    const results = []
    const selected = process.env.DATUM_EVAL_CASE
      ? CASES.filter((testCase) => testCase.name.includes(process.env.DATUM_EVAL_CASE as string))
      : CASES
    for (const testCase of selected) {
      const started = performance.now()
      const extractionContext = await buildExtractionContext(context, testCase.text)
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: extractionSystemPrompt(extractionContext) },
        { role: 'user', content: `ORIGINAL CAPTURE\n---\n${testCase.text}\n---` },
      ]
      let parsed: ExtractionResult | null = null
      let parseError: string | null = null
      let usage: { promptTokens?: number; completionTokens?: number } | undefined
      let response = await provider.chat({
        messages,
        temperature: 0.1,
        responseFormat: 'json',
        maxOutputTokens: 8_192,
      })
      usage = response.usage
      try {
        parsed = extractionResultSchema.parse(JSON.parse(response.content))
      } catch (error) {
        parseError = error instanceof Error ? error.message : String(error)
      }
      if (!parsed) {
        messages.push({ role: 'assistant', content: response.content })
        messages.push({
          role: 'user',
          content: `Your previous output was not valid according to the contract: ${parseError}. Return only one complete, corrected JSON object.`,
        })
        response = await provider.chat({
          messages,
          temperature: 0.1,
          responseFormat: 'json',
          maxOutputTokens: 8_192,
        })
        usage = {
          promptTokens: (usage?.promptTokens ?? 0) + (response.usage?.promptTokens ?? 0),
          completionTokens:
            (usage?.completionTokens ?? 0) + (response.usage?.completionTokens ?? 0),
        }
        try {
          parsed = extractionResultSchema.parse(JSON.parse(response.content))
          parseError = null
        } catch (error) {
          parseError = error instanceof Error ? error.message : String(error)
        }
      }
      const durationMs = Math.round(performance.now() - started)
      if (!parsed) {
        results.push({
          name: testCase.name,
          valid: false,
          parseError,
          durationMs,
          usage: response.usage ?? null,
        })
        continue
      }
      const entities = parsed.entities.map((entity) => foldLabel(entity.label))
      const expectedPeople = testCase.people.map(foldLabel)
      const entityHits = expectedPeople.filter((label) => entities.includes(label)).length
      const relationKeys = parsed.relations.map((relation) => relation.type)
      const relationHits = testCase.relations.filter((key) => relationKeys.includes(key)).length
      const claimKeys = parsed.claims.map((claim) => claim.property)
      const claimHits = testCase.claims.filter((key) => claimKeys.includes(key)).length
      const modalities = new Set([
        ...parsed.relations.map((relation) => relation.modality),
        ...parsed.claims.map((claim) => claim.modality),
      ])
      const modalityHit = testCase.modalities.some((modality) => modalities.has(modality as never))
      const quotes = [
        ...parsed.relations.flatMap((relation) => relation.evidence.map((item) => item.quote)),
        ...parsed.claims.flatMap((claim) => claim.evidence.map((item) => item.quote)),
      ]
      const grounded = quotes.filter((quote) => testCase.text.includes(quote)).length
      const evidenceHit = testCase.evidenceMustContain.every((phrase) =>
        quotes.some((quote) => quote.includes(phrase)),
      )
      results.push({
        name: testCase.name,
        valid: true,
        durationMs,
        usage: usage ?? null,
        entityRecall:
          expectedPeople.length === 0 ? 1 : Number((entityHits / expectedPeople.length).toFixed(2)),
        relationRecall:
          testCase.relations.length === 0
            ? 1
            : Number((relationHits / testCase.relations.length).toFixed(2)),
        claimRecall:
          testCase.claims.length === 0
            ? 1
            : Number((claimHits / testCase.claims.length).toFixed(2)),
        modalityPresent: modalityHit,
        evidenceGrounded: quotes.length === 0 ? 0 : Number((grounded / quotes.length).toFixed(2)),
        distinguishingEvidencePresent: evidenceHit,
        clarificationCount: parsed.clarifications.length,
        unresolvedCount: parsed.unresolved.length,
        warnings: parsed.warnings,
      })
    }
    console.log(JSON.stringify({ model: provider.model, results }, null, 2))
    const invalid = results.filter((result) => !result.valid).length
    if (invalid) process.exitCode = 1
  } finally {
    await handle.close()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
