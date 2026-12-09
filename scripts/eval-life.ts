/**
 * Lives through a synthetic life with Datum and scores what it understood. Every capture in
 * tests/eval/life/corpus.ts is recorded at its own date through the same path as the capture
 * route and interpreted by the real job handlers. With `--review all` (the default) an owner who
 * trusts Datum approves whatever the Inbox offers after each note; with `--review none` the Inbox
 * is left alone, which measures what Datum applies by itself. The final graph is scored against
 * the gold standard.
 *
 *   pnpm eval:life                 replay recorded model replies; fails on a reply it has not seen
 *   pnpm eval:life --live          ask the configured model for anything not yet recorded
 *   pnpm eval:life --until c12 --ask   questions always reach the model; see ask()
 *
 * The run uses its own database, `datum_eval` on the local development server unless
 * DATUM_EVAL_DATABASE_URL names another, and refuses any database whose name does not contain
 * "eval". Recorded replies are kept in tmp/eval-life/cache, reports in tmp/eval-life/<review>.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { captureSource, type ServiceContext } from '@datum/application'
import { migrateToLatest, resetSchemaForTests, seedCoreOntology } from '@datum/database'
import { approveProposal, pruneInvalidProposal, runAsk } from '@datum/intelligence'
import { sql } from 'kysely'
import pg from 'pg'
import { loadEnvFile } from '../apps/server/src/bootstrap'
import { loadConfig } from '../apps/server/src/config'
import { createOwnerAccount, queueInterpretation } from '../apps/server/src/service'
import {
  afterWrite,
  createServerServices,
  loadServiceContext,
  type ServerServices,
} from '../apps/server/src/service-context'
import { registerJobHandlers } from '../apps/server/src/service-jobs'
import { captures, OWNER, questions } from '../tests/eval/life/corpus'
import { RecordingProvider } from '../tests/eval/life/recording-provider'
import { type LifeScore, scoreLife } from '../tests/eval/life/score'

const { values: options } = parseArgs({
  options: {
    live: { type: 'boolean', default: false },
    until: { type: 'string' },
    ask: { type: 'boolean', default: false },
    review: { type: 'string', default: 'all' },
  },
})
if (options.review !== 'all' && options.review !== 'none') {
  throw new Error('--review is all or none')
}
const ROOT = path.resolve('tmp/eval-life')
const OUTPUT = path.join(ROOT, options.review)
/** A live reading can take minutes; a replayed one is instant, so a stall there is a bug. */
const DRAIN_DEADLINE_MS = options.live ? 15 * 60_000 : 60_000

loadEnvFile()
const databaseUrl = evalDatabaseUrl()
const config = loadConfig({
  ...process.env,
  DATABASE_URL: databaseUrl,
  ARTIFACT_ROOT: path.join(ROOT, 'artifacts'),
})
if (config.ai.provider === 'none') {
  throw new Error('No model is configured; set DATUM_AI_PROVIDER as for the app')
}

const base = createServerServices(config, 'datum-eval-life')
const provider = new RecordingProvider(base.provider, path.join(ROOT, 'cache'), options.live, {
  name: config.ai.provider,
  model: config.ai.model,
  embeddingModel: config.ai.embeddingModel ?? null,
})
const services: ServerServices = { ...base, provider }

interface CaptureLog {
  capture: string
  attempt: string
  error?: string
  approved: number
  /** Diagnostic codes of the items the owner removed so the rest could be approved. */
  pruned: Array<{ code: string; message: string }>
  refused: Array<{ code: string; message: string }>
  /** Model calls this note needed that were not recorded before. */
  liveCalls: number
  ms: number
}

interface Answer {
  id: string
  question: string
  answer: string
  correct: boolean
  reason: string
}

async function main(): Promise<void> {
  await ensureDatabase(databaseUrl)
  const db = services.database.db
  await resetSchemaForTests(db)
  const migration = await migrateToLatest(db)
  if (!migration.ok) throw migration.error ?? new Error('Migration failed')
  await seedCoreOntology(services.database)
  const owner = await createOwnerAccount(services, { ...OWNER, password: 'synthetic-eval-life' })
  const context = await loadServiceContext(services, owner.userId)
  registerJobHandlers(services)
  await services.jobs.start()

  const lastIndex = options.until ? captures.findIndex((c) => c.id === options.until) : -1
  if (options.until && lastIndex < 0) throw new Error(`No capture ${options.until}`)
  const selected = lastIndex >= 0 ? captures.slice(0, lastIndex + 1) : captures
  const sourceRevisionByCapture = new Map<string, string>()
  const threads = new Map<string, string>()
  const refusedBefore = new Set<string>()
  const log: CaptureLog[] = []
  for (const capture of selected) {
    provider.label = capture.id
    const started = performance.now()
    const threadId = capture.thread ? threads.get(capture.thread) : undefined
    const captured = await captureSource(context, {
      text: capture.text,
      sourceKind: 'capture',
      interpret: true,
      recordedAt: capture.at,
      clientTimezone: OWNER.timezone,
      idempotencyKey: `eval-life:${capture.id}`,
      ...(threadId ? { threadId } : {}),
    })
    if (capture.thread && captured.threadId) threads.set(capture.thread, captured.threadId)
    sourceRevisionByCapture.set(capture.id, captured.sourceRevisionId)
    await afterWrite(services, [captured.sourceId])
    await queueInterpretation(services, context, captured.sourceRevisionId)
    await drain()
    const review =
      options.review === 'all'
        ? await approveInbox(context, refusedBefore)
        : { approved: 0, pruned: [], refused: [] }
    await drain()
    const attempt = await sql<{ status: string; error_message: string | null }>`
      SELECT status, error_message FROM interpretation_attempts
       WHERE source_revision_id = ${captured.sourceRevisionId}
       ORDER BY created_at DESC LIMIT 1
    `.execute(db)
    const entry: CaptureLog = {
      capture: capture.id,
      attempt: attempt.rows[0]?.status ?? 'none',
      ...(attempt.rows[0]?.error_message ? { error: attempt.rows[0].error_message } : {}),
      ...review,
      liveCalls: provider.calls.filter((call) => call.label === capture.id && !call.cached).length,
      ms: Math.round(performance.now() - started),
    }
    log.push(entry)
    console.log(
      `${capture.id.padEnd(4)} ${entry.attempt.padEnd(9)} approved ${entry.approved} pruned ${entry.pruned.length} refused ${entry.refused.length} live ${entry.liveCalls} ${entry.ms}ms${entry.error ? ` · ${entry.error}` : ''}`,
    )
  }

  const failedJobs = await sql<{ count: string }>`
    SELECT count(*)::text AS count FROM jobs WHERE status = 'failed'
  `.execute(db)
  const failedReadings = log.filter((entry) => entry.attempt === 'failed').length
  if (!options.live && (failedReadings > 0 || failedJobs.rows[0]?.count !== '0')) {
    throw new Error(
      `${failedReadings} readings and ${failedJobs.rows[0]?.count} jobs failed while replaying: the recorded replies no longer match the prompts. Run with --live.`,
    )
  }

  provider.label = 'score'
  const score = await scoreLife(db, { ownerId: context.ownerEntityId, sourceRevisionByCapture })
  const lastCapture = selected.at(-1)
  // Answers cannot replay across runs: Ask's tools list records written in one changeset in
  // identifier order, and identifiers are new on every run. Readings replay; questions are asked.
  provider.live = true
  const answers = options.ask && lastCapture ? await ask(context, new Date(lastCapture.at)) : []
  await services.jobs.stop()
  const report = {
    at: new Date().toISOString(),
    model: config.ai.model,
    embeddingModel: config.ai.embeddingModel ?? null,
    temperature: config.ai.extractionTemperature,
    review: options.review,
    captures: selected.length,
    cost: cost(log),
    score,
    answers,
    log,
  }
  await mkdir(OUTPUT, { recursive: true })
  await writeFile(path.join(OUTPUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  await writeFile(path.join(OUTPUT, 'report.md'), markdown(score, answers, log))
  console.log(`\n${summary(score, answers, log)}`)
  console.log(`Report: ${path.join(OUTPUT, 'report.md')}`)
}

/** Waits until the queue has nothing left to run, including retries and follow-up work. */
async function drain(): Promise<void> {
  const deadline = Date.now() + DRAIN_DEADLINE_MS
  for (;;) {
    const open = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM jobs WHERE status IN ('queued', 'running')
    `.execute(services.database.db)
    if (open.rows[0]?.count === '0') return
    if (Date.now() > deadline) throw new Error('The job queue did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * The owner approves every pending proposal. When Datum refuses because some items are invalid,
 * the owner removes those items (the Inbox's own action) and approves the rest. A proposal that
 * still cannot be approved stays pending and is reported once, on the note that produced it.
 */
async function approveInbox(
  context: ServiceContext,
  refusedBefore: Set<string>,
): Promise<Pick<CaptureLog, 'approved' | 'pruned' | 'refused'>> {
  const pending = await sql<{ id: string }>`
    SELECT id FROM proposals WHERE status = 'pending' ORDER BY created_at
  `.execute(services.database.db)
  let approved = 0
  const pruned: CaptureLog['pruned'] = []
  const refused: CaptureLog['refused'] = []
  const approve = async (id: string) => {
    try {
      return await approveProposal(context, id)
    } catch (error) {
      const blocking = (error as { details?: Array<{ code: string; message: string }> }).details
      if (!Array.isArray(blocking) || refusedBefore.has(id)) throw error
      await pruneInvalidProposal(context, id)
      pruned.push(
        ...blocking.map((diagnostic) => ({ code: diagnostic.code, message: diagnostic.message })),
      )
      return approveProposal(context, id)
    }
  }
  for (const proposal of pending.rows) {
    try {
      const result = await approve(proposal.id)
      await afterWrite(
        services,
        result.affectedObjects.map((object) => object.id),
      )
      approved += 1
    } catch (error) {
      if (refusedBefore.has(proposal.id)) continue
      refusedBefore.add(proposal.id)
      refused.push({
        code: (error as { code?: string }).code ?? 'ERROR',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { approved, pruned, refused }
}

/** Asks every question as of `now`, the end of the replayed life, so answers replay too. */
async function ask(context: ServiceContext, now: Date): Promise<Answer[]> {
  const answers: Answer[] = []
  for (const question of questions) {
    provider.label = question.id
    let text = ''
    for await (const event of runAsk(
      context,
      provider,
      { question: question.text, conversation: [] },
      { now },
    )) {
      if (event.type === 'done') text = event.text
      if (event.type === 'error') text = `[error] ${event.message}`
    }
    const verdict = await judge(question.text, question.reference, text)
    answers.push({ id: question.id, question: question.text, answer: text, ...verdict })
  }
  return answers
}

const JUDGE_PROMPT = `You grade answers from a personal knowledge assistant against a reference answer.
An answer is correct when it gives what the reference gives for the question and asserts nothing
the reference contradicts. Different wording, extra detail and citation markers are fine. Hedging
is right where the reference is uncertain; presenting an outdated or wrong state as current is not.
Reply with JSON only: {"correct": true or false, "reason": "one sentence"}.`

/**
 * Keyword checks pass answers that name the right thing while saying the wrong thing about it
 * ("Lotte still lives in Utrecht; the move to Lisbon is planned"), so the model grades each answer
 * against a written reference. Its verdicts are recorded like every other reply.
 */
async function judge(
  question: string,
  reference: string,
  answer: string,
): Promise<{ correct: boolean; reason: string }> {
  const response = await provider.chat({
    messages: [
      { role: 'system', content: JUDGE_PROMPT },
      {
        role: 'user',
        content: `Question: ${question}\n\nReference: ${reference}\n\nAnswer: ${answer}`,
      },
    ],
    temperature: 0,
    responseFormat: 'json',
  })
  const verdict = JSON.parse(response.content) as { correct?: unknown; reason?: unknown }
  if (typeof verdict.correct !== 'boolean') {
    throw new Error(`The judge did not return a verdict: ${response.content}`)
  }
  return { correct: verdict.correct, reason: String(verdict.reason ?? '') }
}

function cost(log: CaptureLog[]) {
  const chat = provider.calls.filter((call) => call.kind === 'chat')
  const live = chat.filter((call) => !call.cached)
  return {
    chatCalls: chat.length,
    liveChatCalls: live.length,
    cutOffReplies: chat.filter((call) => call.cutOff).length,
    embeddingCalls: provider.calls.length - chat.length,
    promptTokens: live.reduce((sum, call) => sum + (call.promptTokens ?? 0), 0),
    completionTokens: live.reduce((sum, call) => sum + (call.completionTokens ?? 0), 0),
    failedReadings: log.filter((entry) => entry.attempt === 'failed').length,
  }
}

function summary(score: LifeScore, answers: Answer[], log: CaptureLog[]): string {
  const { identity, relationQuality: relations, hiddenConnections: hidden } = score
  const spend = cost(log)
  return [
    `Identity      B³ F1 ${identity.f1} (P ${identity.precision}, R ${identity.recall}) · ${identity.duplicates.length} duplicated · ${identity.conflations.length} conflated · ${identity.missed.length} missed mentions · ${identity.ambiguousGuessed.length} ambiguous guessed`,
    `Relations     recall ${relations.recall} (${relations.matched}/${relations.gold}) · standing right ${relations.standingCorrect}/${relations.matched} · dates right ${relations.temporal.correct}/${relations.temporal.checked}`,
    `Pollution     ${relations.forbiddenHits.length} forbidden · ${relations.unjudged.length} unjudged`,
    `Hidden        ${hidden.found}/${hidden.gold} found · ${hidden.surfaced} offered`,
    answers.length
      ? `Questions     ${answers.filter((answer) => answer.correct).length}/${answers.length} correct`
      : 'Questions     not asked (--ask)',
    `Graph         ${score.entities} entities · ${score.relations} relations · ${score.pendingProposals} pending proposals`,
    `Cost          ${spend.chatCalls} chat calls (${spend.liveChatCalls} live, ${spend.cutOffReplies} cut off) · ${spend.embeddingCalls} embedding calls · ${spend.promptTokens}+${spend.completionTokens} live tokens · ${spend.failedReadings} failed readings`,
  ].join('\n')
}

function markdown(score: LifeScore, answers: Answer[], log: CaptureLog[]): string {
  const { identity, relationQuality: relations, hiddenConnections: hidden } = score
  const list = (items: string[]) => (items.length ? items.map((item) => `- ${item}`) : ['- none'])
  return [
    `# Synthetic life evaluation (review: ${options.review})`,
    '',
    '```',
    summary(score, answers, log),
    '```',
    '',
    '## Identity',
    '',
    '### Duplicated',
    ...list(
      identity.duplicates.map(
        (item) => `${item.gold}: ${item.systemNames.map((names) => names.join(' / ')).join(' | ')}`,
      ),
    ),
    '',
    '### Conflated',
    ...list(
      identity.conflations.map(
        (item) => `${item.systemNames.join(' / ')} ← ${item.gold.join(', ')}`,
      ),
    ),
    '',
    '### Ambiguous references resolved without asking',
    ...list(identity.ambiguousGuessed.map((item) => `${item.capture}: chose ${item.chose}`)),
    '',
    '### Missed mentions',
    ...list(identity.missed.map((item) => `${item.capture}: ${item.gold}`)),
    '',
    '### Not in the gold standard',
    ...list(identity.unaligned),
    '',
    '## Connections',
    '',
    '### Forbidden connections asserted',
    ...list(relations.forbiddenHits.map((hit) => `${hit.id}: ${hit.relation} (${hit.why})`)),
    '',
    '### Missing',
    ...list(relations.misses),
    '',
    '### Wrong dates',
    ...list(relations.temporal.errors),
    '',
    '### Unjudged (read for precision)',
    ...list(relations.unjudged),
    '',
    '## Hidden connections',
    ...list(
      hidden.details.map(
        (item) => `${item.id}: ${item.found ? `found as ${item.as}` : 'not found'}`,
      ),
    ),
    '',
    '### Offered, not in the gold standard (read for precision)',
    ...list(hidden.unmatched),
    '',
    '## Questions',
    ...list(
      answers.map(
        (answer) =>
          `${answer.correct ? '✓' : '✗'} ${answer.question}\n  > ${answer.answer.replaceAll('\n', ' ').slice(0, 400)}\n  Judge: ${answer.reason}`,
      ),
    ),
    '',
    '## Captures',
    ...list(
      log.map(
        (entry) =>
          `${entry.capture}: ${entry.attempt}, approved ${entry.approved}${entry.pruned.length ? `, removed ${entry.pruned.map((item) => `${item.code} (${item.message})`).join('; ')}` : ''}${entry.refused.length ? `, refused ${entry.refused.map((r) => r.code).join(', ')}` : ''}${entry.error ? ` · ${entry.error}` : ''}`,
      ),
    ),
    '',
  ].join('\n')
}

function evalDatabaseUrl(): string {
  const explicit = process.env.DATUM_EVAL_DATABASE_URL
  const url = new URL(
    explicit ??
      process.env.DATABASE_URL ??
      'postgres://datum:datum_dev_password@127.0.0.1:55432/datum',
  )
  if (!explicit) {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      throw new Error(
        `DATABASE_URL points at ${url.hostname}; set DATUM_EVAL_DATABASE_URL to evaluate on a server that is not local`,
      )
    }
    url.pathname = '/datum_eval'
  }
  const name = url.pathname.replace(/^\//, '')
  if (!name.includes('eval')) {
    throw new Error(`Refusing to run the evaluation against database "${name}"`)
  }
  return url.toString()
}

async function ensureDatabase(connectionString: string): Promise<void> {
  const url = new URL(connectionString)
  const name = url.pathname.replace(/^\//, '')
  url.pathname = '/postgres'
  const client = new pg.Client({ connectionString: url.toString() })
  await client.connect()
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])
    if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`)
  } finally {
    await client.end()
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => services.database.close())
