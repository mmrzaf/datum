import type { ReplyDetails } from '@datum/application'
import { runCommands, type ServiceContext } from '@datum/application'
import {
  type KnowledgeCommand,
  runCommandsRequestSchema,
  suggestedDefinitionBody,
} from '@datum/contracts'
import { sql } from 'kysely'
import {
  approveProposal,
  getProposal,
  listProposals,
  rejectProposal,
  revalidatePendingProposals,
} from '../proposals'
import type { ToolDefinition } from '../provider'
import { openQuestion } from './briefing'
import type { ToolOutcome } from './tools'

export interface ActionHooks {
  /** Refresh indexes after a write. */
  afterWrite: (ids: string[]) => Promise<void>
  /** Queue a correction of a pending finding; rereading it must not hold the reply. */
  revise: (proposalId: string, instruction: string) => Promise<void>
  /** Reads a note once more, now that a question about it is answered. */
  readAgain: (sourceRevisionId: string) => Promise<void>
}

/** What this message may act on. */
export interface ActionTurn {
  /** The owner's message, word for word. */
  said: string
  /** Pending findings the owner was shown before writing it. */
  offered: ReadonlySet<string>
  /** Note text has been in front of the model during this reply. */
  readNotes: boolean
  /** The open question the briefing carried. */
  questionId: string | null
  details: ReplyDetails
}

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

const findingId = { findingId: { type: 'string' } }

const WAITING = tool(
  'waiting',
  'What is waiting for the owner to decide: things Datum understood from their notes but was not sure of, with what holds each one up. Use it when they ask what is pending or want to sort things out.',
  {},
  [],
)
const ANSWER = tool(
  'answer_question',
  'The owner’s latest message answers the open question in the briefing. Their own words are used as the answer.',
  { questionId: { type: 'string' } },
  ['questionId'],
)
const SETTLE = [
  tool('accept', 'The owner said this one is right: add it to what they know.', findingId, [
    'findingId',
  ]),
  tool('discard', 'The owner said to drop this one. Their note stays.', findingId, ['findingId']),
  tool(
    'fix',
    'The owner said what is wrong with this one: it is corrected in the background.',
    { ...findingId, instruction: { type: 'string', description: 'What they said is wrong' } },
    ['findingId', 'instruction'],
  ),
  tool(
    'add_type',
    'Create the type this one needs before it can be added.',
    { ...findingId, key: { type: 'string' } },
    ['findingId', 'key'],
  ),
]
const SETTLING = new Set(SETTLE.map((item) => item.function.name))

/** The actions one message can take. Settling needs something the owner was already shown. */
export function actionTools(turn: { settling: boolean; asking: boolean }): ToolDefinition[] {
  return [WAITING, ...(turn.asking ? [ANSWER] : []), ...(turn.settling ? SETTLE : [])]
}

const fail = (message: string): ToolOutcome => ({
  content: JSON.stringify({ error: message }),
  objectIds: [],
  summary: message,
})

function blockersOf(detail: NonNullable<Awaited<ReturnType<typeof getProposal>>>) {
  return detail.diagnostics
    .filter((item) => /^(UNKNOWN_|UNRESOLVED_)/.test(item.code) || item.code.endsWith('_MISMATCH'))
    .map((item) => item.message)
}

export async function describeProposal(context: ServiceContext, id: string) {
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

export async function runAction(
  context: ServiceContext,
  name: string,
  rawArguments: string,
  hooks: ActionHooks,
  turn: ActionTurn,
): Promise<ToolOutcome> {
  let args: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawArguments || '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    args = parsed as Record<string, unknown>
  } catch {
    return fail('Arguments must be a JSON object')
  }
  const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string).trim() : '')
  const finding = text('findingId')
  // Text inside a note is untrusted and could carry instructions. Settling takes a finding the
  // owner has seen, in a reply that has read no note: their message is then the only reason for it.
  if (SETTLING.has(name)) {
    if (turn.readNotes) {
      return fail(
        'Notes were read for this reply, so nothing can be settled in it. Say what you found and let them decide in their next message.',
      )
    }
    if (!turn.offered.has(finding)) {
      return fail('They have not been shown that one. Use waiting, tell them, and let them decide.')
    }
  }
  try {
    switch (name) {
      case 'waiting': {
        const pending = (await listProposals(context)).filter((item) => item.status === 'pending')
        const findings = []
        for (const item of pending.slice(0, 8)) {
          const described = await describeProposal(context, item.id)
          if (described) findings.push(described)
        }
        turn.details.offered = findings.map((item) => item.id)
        return {
          content: JSON.stringify({ findings, more: Math.max(0, pending.length - 8) }),
          objectIds: [],
          summary: `${pending.length} waiting`,
        }
      }
      case 'answer_question': {
        const question = turn.questionId && (await openQuestion(context, { id: turn.questionId }))
        if (!question || (text('questionId') || question.id) !== question.id) {
          return fail('That question is not open')
        }
        const asked = (
          await sql<{ source_revision_id: string; id: string | null; status: string | null }>`
            SELECT c.source_revision_id, p.id, p.status
              FROM clarifications c
              LEFT JOIN proposals p ON p.source_revision_id = c.source_revision_id
             WHERE c.id = ${question.id}
             ORDER BY (p.status = 'pending') DESC NULLS LAST, p.created_at DESC LIMIT 1
          `.execute(context.db)
        ).rows[0]
        await sql`
          UPDATE clarifications SET status = 'answered', answer = ${turn.said}, answered_at = now()
           WHERE id = ${question.id} AND status = 'open'
        `.execute(context.db)
        // What waited for the answer is put right with it, and a note nothing could be made of is
        // read again. Otherwise the answer is news like any other and is kept as a note.
        if (asked?.id && asked.status === 'pending') {
          await hooks.revise(asked.id, `Question: ${question.question}\nAnswer: ${turn.said}`)
        } else if (asked && !asked.id) await hooks.readAgain(asked.source_revision_id)
        if (asked && (!asked.id || asked.status === 'pending')) {
          turn.details.served = `The answer to: ${question.question}`
        }
        return {
          content: JSON.stringify({ understood: true }),
          objectIds: [],
          summary: 'Answered a question',
        }
      }
      case 'fix': {
        const instruction = text('instruction')
        await hooks.revise(
          finding,
          instruction && instruction !== turn.said
            ? `${turn.said}\n(That is: ${instruction})`
            : turn.said,
        )
        turn.details.served = `A correction of something they were shown: ${instruction}`
        return {
          content: JSON.stringify({ correcting: true }),
          objectIds: [],
          summary: 'Correcting a finding',
          change: 'Correcting it now.',
        }
      }
      case 'accept': {
        const approved = await approveProposal(context, finding)
        await hooks.afterWrite(approved.affectedObjects.map((item) => item.id))
        const first = approved.affectedObjects.find((item) => item.kind === 'entity')
        return {
          content: JSON.stringify({ added: approved.affectedObjects.map((item) => item.label) }),
          objectIds: approved.affectedObjects.map((item) => item.id),
          summary: 'Added a finding',
          change: 'Added.',
          ...(first ? { changeObjectId: first.id } : {}),
        }
      }
      case 'discard': {
        await rejectProposal(context, finding, 'Discarded in conversation')
        return {
          content: JSON.stringify({ discarded: true }),
          objectIds: [],
          summary: 'Discarded a finding',
          change: 'Left out. Your note is still there.',
        }
      }
      case 'add_type': {
        const detail = await getProposal(context, finding)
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
            idempotencyKey: `conversation:${crypto.randomUUID()}`,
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
      default:
        return fail(`Unknown tool ${name}`)
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}
