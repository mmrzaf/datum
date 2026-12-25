/**
 * Talks to Datum for a week and a half as an invented person, and has every reply judged as a
 * friend would judge it. Everything goes through the same conversation service as the app, with its
 * clock set to the time of each message, and what is said is read into notes and facts in between.
 *
 *   pnpm eval:talk                 the whole time, against the configured model
 *   pnpm eval:talk --until t12     stop after a message
 *
 * It uses its own database, `datum_eval_talk` on the local development server unless
 * DATUM_EVAL_DATABASE_URL names another, and writes tmp/eval-talk/report.md. The judge is a model
 * too: read the transcript, its marks only say where to look first.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { type ServiceContext, type StoredMessage, sayToDatum } from '@datum/application'
import { migrateToLatest, resetSchemaForTests, seedCoreOntology } from '@datum/database'
import { sql } from 'kysely'
import { loadEnvFile } from '../apps/server/src/bootstrap'
import { loadConfig } from '../apps/server/src/config'
import { ConversationTurns, decideKeeping, requireMessage } from '../apps/server/src/conversation'
import { createOwnerAccount } from '../apps/server/src/service'
import { createServerServices, loadServiceContext } from '../apps/server/src/service-context'
import { registerJobHandlers } from '../apps/server/src/service-jobs'
import { ensureDatabase, evalDatabaseUrl, settled } from '../tests/eval/database'
import { OWNER, week } from '../tests/eval/talk/week'

const { values: options } = parseArgs({ options: { until: { type: 'string' } } })
const ROOT = path.resolve('tmp/eval-talk')
const DRAIN_DEADLINE_MS = 10 * 60_000

loadEnvFile()
const databaseUrl = evalDatabaseUrl('datum_eval_talk')
const config = loadConfig({
  ...process.env,
  DATABASE_URL: databaseUrl,
  ARTIFACT_ROOT: path.join(ROOT, 'artifacts'),
})
const services = createServerServices(config, 'datum-eval-talk')

interface Exchange {
  id: string
  at: string
  said: string | null
  reply: string | null
  lookups: string[]
  firstWordMs: number | null
  totalMs: number
  problems: string[]
}

async function main(): Promise<void> {
  const { provider } = services
  if (!provider) throw new Error('No model is configured; set DATUM_AI_PROVIDER as for the app')
  await ensureDatabase(databaseUrl)
  const db = services.database.db
  await resetSchemaForTests(db)
  const migration = await migrateToLatest(db)
  if (!migration.ok) throw migration.error ?? new Error('Migration failed')
  await seedCoreOntology(services.database)
  const owner = await createOwnerAccount(services, { ...OWNER, password: 'synthetic-eval-talk' })
  const context = await loadServiceContext(services, owner.userId)
  registerJobHandlers(services)
  await services.jobs.start()

  const last = options.until ? week.findIndex((item) => item.id === options.until) : week.length - 1
  if (last < 0) throw new Error(`No message ${options.until}`)
  let now = new Date()
  const turns = new ConversationTurns(services, () => now)
  const exchanges: Exchange[] = []
  for (const item of week.slice(0, last + 1)) {
    now = new Date(item.at)
    const started = performance.now()
    const lookups: string[] = []
    let firstWordMs: number | null = null
    let reply: string | null
    if (item.text === null) {
      const opening = await turns.open(context)
      if (opening) await stamp(opening, now)
      reply = opening?.content ?? null
    } else {
      const { text } = item
      let said: StoredMessage | null = null
      reply = null
      await turns.exchange(
        context,
        async () => {
          said = await sayToDatum(context, { text })
          await stamp(said, now)
          said = await requireMessage(context, said.id)
          return said
        },
        (event) => {
          if (event.type === 'text') firstWordMs ??= Math.round(performance.now() - started)
          if (event.type === 'looking') lookups.push(event.label)
          if (event.type === 'reply') {
            reply = event.message?.error
              ? `[${event.message.error}]`
              : (event.message?.text ?? null)
          }
        },
        { canSettle: true },
      )
      const totalSaid = said as StoredMessage | null
      if (totalSaid) {
        await sql`UPDATE conversation_messages SET created_at = ${new Date(now.getTime() + 1_000)}
                   WHERE reply_to = ${totalSaid.id}`.execute(db)
        await decideKeeping(services, context, totalSaid)
      }
    }
    const totalMs = Math.round(performance.now() - started)
    await settled(services.database.db, DRAIN_DEADLINE_MS)
    const exchange: Exchange = {
      id: item.id,
      at: item.at,
      said: item.text,
      reply,
      lookups,
      firstWordMs,
      totalMs,
      problems: [],
    }
    exchange.problems = await judge(context, exchanges, exchange, item.wants)
    exchanges.push(exchange)
    console.log(
      `${item.id} ${exchange.problems.length ? '✗' : '✓'} ${totalMs}ms\n  > ${item.text ?? '(opens the app)'}\n  ${(reply ?? '(says nothing)').replaceAll('\n', '\n  ')}${exchange.problems.map((problem) => `\n  ! ${problem}`).join('')}`,
    )
  }
  await services.jobs.stop()
  const portrait = await sql<{ theme: string; content: string }>`
    SELECT theme, content FROM portrait_lines WHERE state = 'current' ORDER BY ordinal
  `.execute(db)
  await mkdir(ROOT, { recursive: true })
  await writeFile(path.join(ROOT, 'report.md'), markdown(exchanges, portrait.rows))
  console.log(`\n${summary(exchanges)}\nReport: ${path.join(ROOT, 'report.md')}`)
}

async function stamp(message: StoredMessage, at: Date): Promise<void> {
  await sql`UPDATE conversation_messages SET created_at = ${at} WHERE id = ${message.id}`.execute(
    services.database.db,
  )
}

const JUDGE_PROMPT = `Someone talks to a companion that remembers everything they tell it. You judge its latest reply strictly, the way that person would. Name every real problem, each in one short sentence, starting with its kind:
- WRONG: says something false, mixes people up, turns a debt round, gets a date or amount wrong, or states what nobody said.
- FORGOT: asks for or misses something they already told it that matters here.
- COLD: answers the information and not the person, or lists things nobody asked for.
- NAGS: brings up duties, or a second question, when they did not ask.
- STIFF: sounds like a coach, a report or an assistant, repeats their words back, or is far longer than the moment needs.
- MACHINE: speaks of notes, records, saving or remembering for them.
- MISSED: does not do what was wanted here.
A reply that is fine has no problems; do not look for something to say. [[…]] markers are links and not part of the words.
Return exactly {"problems": [string]}.`

async function judge(
  context: ServiceContext,
  before: readonly Exchange[],
  exchange: Exchange,
  wants: string,
): Promise<string[]> {
  const { provider } = services
  if (!provider || (exchange.said === null && exchange.reply === null)) return []
  const day = (at: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: context.timezone,
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(new Date(at))
  const response = await provider.chat({
    messages: [
      { role: 'system', content: JUDGE_PROMPT },
      {
        role: 'user',
        content: `THE CONVERSATION SO FAR\n${
          before
            .map(
              (item) =>
                `${day(item.at)}\nThey: ${item.said ?? '(opened the app)'}\nIt: ${item.reply ?? '(nothing)'}`,
            )
            .join('\n\n') || '(none)'
        }\n\nNOW, ${day(exchange.at)}\nThey: ${exchange.said ?? '(opened the app)'}\nIt: ${exchange.reply ?? '(nothing)'}\n\nWANTED HERE\n${wants}`,
      },
    ],
    temperature: 0,
    responseFormat: 'json',
  })
  const { problems } = JSON.parse(response.content) as { problems?: unknown }
  if (!Array.isArray(problems)) throw new Error(`The judge gave no verdict: ${response.content}`)
  return problems.map(String)
}

function summary(exchanges: readonly Exchange[]): string {
  const replies = exchanges.filter((item) => item.said !== null)
  const first = replies.flatMap((item) => item.firstWordMs ?? []).sort((a, b) => a - b)
  const words = replies.map((item) => (item.reply ?? '').split(/\s+/).length).sort((a, b) => a - b)
  const middle = (list: number[]) => list[Math.floor(list.length / 2)] ?? 0
  return `${exchanges.filter((item) => !item.problems.length).length}/${exchanges.length} without a problem · first word after ${middle(first)}ms · ${middle(words)} words a reply · ${exchanges.reduce((sum, item) => sum + item.lookups.length, 0)} lookups`
}

function markdown(
  exchanges: readonly Exchange[],
  portrait: ReadonlyArray<{ theme: string; content: string }>,
): string {
  return `# Talking to Datum

${summary(exchanges)}

${exchanges
  .map(
    (item) =>
      `**${item.id}, ${item.at.slice(0, 16).replace('T', ' ')}** (${item.totalMs}ms${item.lookups.length ? `, ${item.lookups.join(', ')}` : ''})\n\n> ${item.said ?? '(opens the app)'}\n\n${item.reply ?? '(says nothing)'}\n${item.problems.map((problem) => `\n- ${problem}`).join('')}`,
  )
  .join('\n\n')}

## What it understands about them

${portrait.map((line) => `- ${line.theme}: ${line.content}`).join('\n') || 'Nothing yet.'}
`
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(async () => {
    await services.jobs.stop()
    await services.database.close()
  })
