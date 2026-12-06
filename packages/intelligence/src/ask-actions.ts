import { captureSource, runCommands, type ServiceContext } from '@datum/application'
import {
  type KnowledgeCommand,
  runCommandsRequestSchema,
  suggestedDefinitionBody,
} from '@datum/contracts'
import { sql } from 'kysely'
import { interpretSource } from './extraction'
import {
  approveProposal,
  getProposal,
  listProposals,
  rejectProposal,
  revalidatePendingProposals,
  reviseProposal,
} from './proposals'
import type { AiProvider, ToolDefinition } from './provider'

/** What a write tool did, so the interface can show it and the model can talk about it. */
export interface ActionOutcome {
  content: string
  objectIds: string[]
  summary: string
  /** One plain sentence for the owner, shown in the conversation. */
  change?: string
  /** The item the change is about, so the conversation can link to it. */
  changeObjectId?: string
}

export interface ActionHooks {
  /** Refresh indexes after a write. */
  afterWrite: (ids: string[]) => Promise<void>
}

const MAX_REMEMBER_CHARACTERS = 4_000

const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
): ToolDefinition => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required, additionalProperties: false },
  },
})

export const WRITE_TOOLS: ToolDefinition[] = [
  tool(
    'remember',
    'Save what the owner just told you (a new fact, a plan, a correction) as a note and read it into their knowledge. Use the owner’s own words, lightly cleaned up and in the first person. Returns what was stored and whatever still needs a decision.',
    { text: { type: 'string' } },
    ['text'],
  ),
  tool(
    'open_items',
    'List what is waiting on the owner: findings that need a decision (with what blocks them) and open questions. Use it when they ask what is pending, or after remember reports something open.',
    {},
    [],
  ),
  tool(
    'fix',
    'Correct a pending finding in place, from what the owner said. Also fixes whatever blocks it. Returns the finding as it now stands.',
    { proposalId: { type: 'string' }, instruction: { type: 'string' } },
    ['proposalId', 'instruction'],
  ),
  tool(
    'accept',
    'Add a pending finding to the owner’s knowledge. Only when the owner said to, or clearly meant it.',
    { proposalId: { type: 'string' } },
    ['proposalId'],
  ),
  tool(
    'discard',
    'Throw away a pending finding. The original note is kept. Only when the owner said to.',
    { proposalId: { type: 'string' } },
    ['proposalId'],
  ),
  tool(
    'add_type',
    'Create a type that a pending finding suggested and needs, so the finding is no longer blocked.',
    { proposalId: { type: 'string' }, key: { type: 'string' } },
    ['proposalId', 'key'],
  ),
  tool(
    'answer_question',
    'Answer an open question using what the owner said. The answer corrects the finding the question came from.',
    { clarificationId: { type: 'string' }, answer: { type: 'string' } },
    ['clarificationId', 'answer'],
  ),
]

export const WRITE_TOOL_NAMES = new Set(WRITE_TOOLS.map((item) => item.function.name))

const fail = (message: string): ActionOutcome => ({
  content: JSON.stringify({ error: message }),
  objectIds: [],
  summary: message,
})

function blockersOf(detail: NonNullable<Awaited<ReturnType<typeof getProposal>>>) {
  return detail.diagnostics
    .filter((item) => /^(UNKNOWN_|UNRESOLVED_)/.test(item.code) || item.code.endsWith('_MISMATCH'))
    .map((item) => item.message)
}

async function describeProposal(context: ServiceContext, id: string) {
  const detail = await getProposal(context, id)
  if (!detail) return null
  return {
    id: detail.id,
    status: detail.status,
    about: detail.summary,
    blockers: blockersOf(detail),
    leftOut: detail.extraction.unresolved.map((item) => item.mention),
    suggestedTypes: detail.extraction.suggestedDefinitions.map((item) => ({
      key: item.key,
      label: item.label,
    })),
  }
}

async function openQuestions(context: ServiceContext, sourceId?: string) {
  const rows = await sql<{ id: string; question: string; candidates: unknown }>`
    SELECT id, question, candidates
      FROM clarifications
     WHERE status = 'open' ${sourceId ? sql`AND source_id = ${sourceId}` : sql``}
     ORDER BY created_at DESC
     LIMIT 5
  `.execute(context.db)
  return rows.rows.map((row) => ({
    id: row.id,
    question: row.question,
    candidates: Array.isArray(row.candidates) ? row.candidates : [],
  }))
}

/**
 * Tools that settle a finding. Note text read during the same turn is untrusted data and could
 * carry instructions, so a turn that has read notes may not use them: the owner confirms in a
 * message of their own, where only the findings list has been read.
 */
const SETTLING_TOOLS = new Set(['accept', 'discard', 'add_type'])

export async function executeWriteTool(
  context: ServiceContext,
  provider: AiProvider,
  name: string,
  rawArguments: string,
  hooks: ActionHooks,
  turn: { readNotes: boolean },
): Promise<ActionOutcome> {
  if (turn.readNotes && SETTLING_TOOLS.has(name)) {
    return fail(
      'Notes were read in this turn, so nothing can be settled yet. Tell the owner what you found and let them confirm in their next message.',
    )
  }
  let args: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawArguments || '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    args = parsed as Record<string, unknown>
  } catch {
    return fail('Arguments must be a JSON object')
  }
  const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string).trim() : '')
  try {
    switch (name) {
      case 'remember': {
        const note = text('text')
        if (!note) return fail('There is nothing to save')
        if (note.length > MAX_REMEMBER_CHARACTERS) {
          return fail('That is too long to save from a conversation; it belongs in a capture')
        }
        const captured = await captureSource(context, {
          text: note,
          sourceKind: 'capture',
          interpret: false,
          idempotencyKey: `ask:${crypto.randomUUID()}`,
        })
        const result = await interpretSource(context, {
          sourceRevisionId: captured.sourceRevisionId,
          provider,
          autoIntegrate: true,
        })
        await hooks.afterWrite([captured.sourceId])
        const proposal = result.proposalId
          ? await describeProposal(context, result.proposalId)
          : null
        const questions = await openQuestions(context, captured.sourceId)
        const stored = result.integration?.affectedObjects ?? []
        return {
          content: JSON.stringify({
            saved: true,
            readOk: result.status !== 'failed',
            addedAutomatically: stored.map((item) => item.label),
            stillPending: proposal && proposal.status === 'pending' ? proposal : null,
            question: questions[0] ?? null,
          }),
          objectIds: stored.map((item) => item.id),
          summary: 'Saved a note',
          changeObjectId: captured.sourceId,
          change:
            proposal?.status === 'pending'
              ? 'Saved your note. Part of it is waiting for a decision.'
              : 'Saved your note.',
        }
      }
      case 'open_items': {
        const pending = (await listProposals(context)).filter((item) => item.status === 'pending')
        const findings = []
        for (const item of pending.slice(0, 8)) {
          const described = await describeProposal(context, item.id)
          if (described) findings.push(described)
        }
        return {
          content: JSON.stringify({ findings, questions: await openQuestions(context) }),
          objectIds: [],
          summary: `${findings.length} finding(s) waiting`,
        }
      }
      case 'fix': {
        const revised = await reviseProposal(
          context,
          provider,
          text('proposalId'),
          text('instruction'),
        )
        const described = await describeProposal(context, revised.id)
        return {
          content: JSON.stringify({ fixed: true, finding: described }),
          objectIds: [],
          summary: 'Corrected a finding',
          change: 'Corrected the finding.',
        }
      }
      case 'accept': {
        const approved = await approveProposal(context, text('proposalId'))
        await hooks.afterWrite(approved.affectedObjects.map((item) => item.id))
        return {
          content: JSON.stringify({ added: approved.affectedObjects.map((item) => item.label) }),
          objectIds: approved.affectedObjects.map((item) => item.id),
          summary: 'Added findings',
          change: 'Added to your notes.',
          ...(approved.affectedObjects[0]
            ? { changeObjectId: approved.affectedObjects[0].id }
            : {}),
        }
      }
      case 'discard': {
        await rejectProposal(context, text('proposalId'), 'Discarded in conversation')
        return {
          content: JSON.stringify({ discarded: true }),
          objectIds: [],
          summary: 'Discarded a finding',
          change: 'Discarded the finding. Your note is kept.',
        }
      }
      case 'add_type': {
        const detail = await getProposal(context, text('proposalId'))
        const suggestion = detail?.extraction.suggestedDefinitions.find(
          (item) => item.key === text('key'),
        )
        if (!detail || !suggestion) return fail('That finding does not suggest this type')
        const command: KnowledgeCommand = {
          kind: 'createDefinition',
          definitionKind: suggestion.kind,
          key: suggestion.key,
          label: suggestion.label,
          description: suggestion.description,
          aliases: [],
          body: suggestedDefinitionBody(suggestion, detail.extraction) as never,
          status: 'active',
        }
        const outcome = await runCommands(
          context,
          runCommandsRequestSchema.parse({
            commands: [command],
            idempotencyKey: `ask:${crypto.randomUUID()}`,
          }),
        )
        await hooks.afterWrite(outcome.affectedObjects.map((item) => item.id))
        await revalidatePendingProposals(context)
        return {
          content: JSON.stringify({ created: suggestion.label }),
          objectIds: [],
          summary: `Created ${suggestion.label}`,
          change: `Added “${suggestion.label}” as a type.`,
        }
      }
      case 'answer_question': {
        const row = (
          await sql<{ source_id: string; question: string }>`
            SELECT source_id, question FROM clarifications
             WHERE id = ${text('clarificationId')} AND status = 'open'
          `.execute(context.db)
        ).rows[0]
        if (!row) return fail('That question is no longer open')
        const pending = (
          await sql<{ id: string }>`
            SELECT p.id FROM proposals p
              JOIN source_revisions sr ON sr.id = p.source_revision_id
             WHERE sr.source_id = ${row.source_id} AND p.status = 'pending'
             ORDER BY p.created_at DESC LIMIT 1
          `.execute(context.db)
        ).rows[0]
        if (!pending) return fail('Nothing is waiting on that question; use remember instead')
        await reviseProposal(
          context,
          provider,
          pending.id,
          `Question: ${row.question}\nAnswer: ${text('answer')}`,
        )
        await sql`
          UPDATE clarifications SET status = 'answered', answer = ${text('answer')}, answered_at = now()
           WHERE id = ${text('clarificationId')} AND status = 'open'
        `.execute(context.db)
        return {
          content: JSON.stringify({
            answered: true,
            finding: await describeProposal(context, pending.id),
          }),
          objectIds: [],
          summary: 'Answered a question',
          change: 'Noted your answer.',
        }
      }
      default:
        return fail(`Unknown tool ${name}`)
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}
