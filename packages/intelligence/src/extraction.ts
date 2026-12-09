import type { ServiceContext } from '@datum/application'
import type { ExtractionResult } from '@datum/contracts'
import type { Database } from '@datum/database'
import { type Kysely, sql } from 'kysely'
import { buildExtractionContext } from './context'
import {
  limitClarifications,
  PROMPT_VERSION,
  parseExtraction,
  systemPrompt,
} from './extraction-prompt'
import { type ReferenceGrounding, reviewExtraction } from './extraction-review'
import {
  type AiProvider,
  AiProviderError,
  type ChatMessage,
  type ChatResponse,
  REPLY_TOKEN_LIMIT,
} from './provider'
import { auditRelations } from './relation-audit'

export interface InterpretResult {
  attemptId: string
  proposalId: string | null
  status: 'completed' | 'empty' | 'failed'
  requiresReview: boolean
  reviewReasons: string[]
  integration?: {
    changesetId: string
    affectedObjects: Array<{ id: string; kind: string; label: string }>
    warnings: Array<{ code: string; message: string }>
  }
  error?: { code: string; message: string }
}

/**
 * Applies the owner's plain-language correction to an existing extraction and returns the
 * whole corrected extraction. Never asks questions: the owner has already answered.
 */
export async function reviseExtraction(
  context: ServiceContext,
  provider: AiProvider,
  input: {
    sourceText: string
    current: ExtractionResult
    instruction: string
    problems?: string[]
    signal?: AbortSignal
  },
): Promise<ExtractionResult> {
  const extractionContext = await buildExtractionContext(
    context,
    provider,
    `${input.sourceText}\n${input.instruction}`,
  )
  const system = `${systemPrompt(extractionContext)}

REVISION MODE
You are correcting an extraction you made earlier, not reading a new capture. The owner has told
you what to fix. Apply it exactly, keep everything else that is still right, and return the
COMPLETE corrected JSON object. Quote evidence verbatim from the ORIGINAL CAPTURE or from the
OWNER'S CORRECTION. Return "clarifications": []: the owner has already answered, so do not ask
again. If the correction needs a type that is missing from the catalog, put it in
"suggestedDefinitions" (with "roles" for a relation type) instead of leaving it unresolved.`
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `ORIGINAL CAPTURE
---
${input.sourceText}
---

CURRENT EXTRACTION
${JSON.stringify(input.current)}

OWNER'S CORRECTION
---
${input.instruction}
---${
        input.problems?.length
          ? `\n\nPROBLEMS FOUND IN THE CURRENT EXTRACTION (fix every one: use only roles, types and values the catalog allows, and drop an item that cannot be made valid)\n${input.problems.map((line) => `- ${line}`).join('\n')}`
          : ''
      }`,
    },
  ]
  let lastError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await provider.chat({
      messages,
      temperature: 0.1,
      responseFormat: 'json',
      maxOutputTokens: REPLY_TOKEN_LIMIT,
      ...(input.signal ? { signal: input.signal } : {}),
    })
    if (response.finishReason === 'length') {
      lastError = cutOff(response)
      continue
    }
    try {
      return { ...parseExtraction(response.content), clarifications: [] }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      messages.push({ role: 'assistant', content: response.content })
      messages.push({
        role: 'user',
        content: `Your previous output was not valid according to the contract: ${lastError}. Return only corrected JSON.`,
      })
    }
  }
  throw new AiProviderError(
    'AI_INVALID_OUTPUT',
    `The model did not return a valid correction: ${lastError}`,
  )
}

/**
 * Names an answer cut off at the output budget. Feeding it back as invalid output would only
 * lengthen the conversation, so the caller asks again from the same messages instead.
 */
function cutOff(response: ChatResponse): string {
  const spent = response.usage?.completionTokens
  return `the answer was cut off at the output limit${spent ? ` after ${spent} tokens` : ''}${
    response.content ? '' : ' before any of it was written'
  }`
}

/** Stores the questions a model asked, skipping one already asked in the same thread. */
async function recordClarifications(
  tx: Kysely<Database>,
  input: {
    sourceId: string
    threadId: string | null
    sourceRevisionId: string
    proposalId: string | null
    clarifications: ExtractionResult['clarifications']
  },
): Promise<void> {
  for (const clarification of input.clarifications) {
    const duplicate = input.threadId
      ? await tx
          .selectFrom('clarifications as c')
          .innerJoin('sources as s', 's.id', 'c.source_id')
          .select('c.id')
          .where('s.thread_id', '=', input.threadId)
          .where('c.status', 'in', ['open', 'answered'])
          .where(sql<boolean>`lower(c.question) = lower(${clarification.question})`)
          .executeTakeFirst()
      : null
    if (duplicate) continue
    await tx
      .insertInto('clarifications')
      .values({
        source_id: input.sourceId,
        source_revision_id: input.sourceRevisionId,
        proposal_id: input.proposalId,
        question: clarification.question,
        rationale: clarification.rationale ?? null,
        candidates: JSON.stringify(clarification.candidates),
      })
      .execute()
  }
}

export async function interpretSource(
  context: ServiceContext,
  options: {
    sourceRevisionId: string
    provider: AiProvider | null
    autoIntegrate?: boolean
    attemptId?: string
    signal?: AbortSignal
  },
): Promise<InterpretResult> {
  const provider = options.provider
  const source = await sql<{
    content_text: string | null
    source_id: string
    title: string
    metadata: unknown
    created_at: Date
    thread_id: string | null
    context_object_ids: string[] | null
  }>`
    SELECT sr.content_text, sr.source_id, s.title, sr.metadata, sr.created_at,
           s.thread_id, s.context_object_ids
      FROM source_revisions sr
      JOIN sources s ON s.id = sr.source_id
     WHERE sr.id = ${options.sourceRevisionId}
  `.execute(context.db)
  const sourceRow = source.rows[0]
  if (!sourceRow) {
    throw new Error('Source revision not found')
  }
  const metadata =
    sourceRow.metadata && typeof sourceRow.metadata === 'object'
      ? (sourceRow.metadata as Record<string, unknown>)
      : {}
  const text = sourceRow.content_text ?? ''
  const priorRows = sourceRow.thread_id
    ? await sql<{ title: string; content_text: string | null }>`
        SELECT s.title, sr.content_text
          FROM sources s
          JOIN source_revisions sr ON sr.source_id = s.id AND sr.revision = s.current_revision
         WHERE s.thread_id = ${sourceRow.thread_id}
           AND s.id <> ${sourceRow.source_id}
         ORDER BY s.created_at DESC
         LIMIT 5
      `.execute(context.db)
    : { rows: [] }
  const grounding: ReferenceGrounding = {
    threadText: priorRows.rows.map((row) => row.content_text ?? '').join('\n'),
    contextObjectIds: sourceRow.context_object_ids ?? [],
  }
  const priorContext = [...priorRows.rows]
    .reverse()
    .map((row) => `- ${row.title}: ${(row.content_text ?? '').slice(0, 2_000)}`)
    .join('\n')
  const contextRows = (sourceRow.context_object_ids ?? []).length
    ? await sql<{ id: string; label: string; kind: string }>`
        SELECT o.id, vol.label, o.kind
          FROM objects o
          JOIN v_object_label vol ON vol.id = o.id
         WHERE o.id IN (${sql.join(
           (sourceRow.context_object_ids ?? []).map((id) => sql`${id}::uuid`),
           sql`, `,
         )})
      `.execute(context.db)
    : { rows: [] }
  const contextObjects = contextRows.rows
    .map((row) => `- ${row.label} (${row.kind}) ${row.id}`)
    .join('\n')
  const userContent = `ORIGINAL CAPTURE
---
${text}
---${
    priorContext
      ? `\n\nEARLIER CAPTURES IN THIS THREAD (context only; do not re-extract them)\n${priorContext}`
      : ''
  }${
    contextObjects
      ? `\n\nTHE OWNER WAS LOOKING AT THESE OBJECTS WHILE CAPTURING (do not assume the capture is about them; if it clearly refers to one, you may use its id as an existing reference)\n${contextObjects}`
      : ''
  }`

  const attemptIdInput = options.attemptId
  const attempt = attemptIdInput
    ? await (async () => {
        const updated = await context.db
          .updateTable('interpretation_attempts')
          .set({
            status: 'running',
            started_at: sql`now()`,
            provider: provider?.name ?? null,
            model: provider?.model ?? null,
            error_code: null,
            error_message: null,
          })
          .where('id', '=', attemptIdInput)
          .where('status', 'in', ['pending', 'running'])
          .returning('id')
          .executeTakeFirst()
        if (!updated) throw new Error('Interpretation attempt is no longer available')
        return updated
      })()
    : await context.db
        .insertInto('interpretation_attempts')
        .values({
          source_revision_id: options.sourceRevisionId,
          status: 'running',
          provider: provider?.name ?? null,
          model: provider?.model ?? null,
          prompt_version: PROMPT_VERSION,
          started_at: sql`now()`,
          created_by: context.ownerEntityId,
        })
        .returning('id')
        .executeTakeFirstOrThrow()

  const fail = async (error: AiProviderError | Error): Promise<InterpretResult> => {
    const code = (error as { code?: string }).code ?? 'AI_INVALID_OUTPUT'
    const message = error.message
    await context.db
      .updateTable('interpretation_attempts')
      .set({
        status: 'failed',
        completed_at: sql`now()`,
        error_code: code,
        error_message: message.slice(0, 2_000),
      })
      .where('id', '=', attempt.id)
      .where('status', 'in', ['pending', 'running'])
      .execute()
    return {
      attemptId: attempt.id,
      proposalId: null,
      status: 'failed',
      requiresReview: true,
      reviewReasons: [message],
      error: { code, message },
    }
  }

  if (!provider) {
    return fail(new AiProviderError('AI_UNAVAILABLE', 'No local model provider is configured'))
  }
  if (!text.trim()) {
    return fail(new Error('The source has no text to interpret'))
  }
  if (text.length > 60_000) {
    return fail(
      new AiProviderError(
        'AI_INPUT_TOO_LARGE',
        `This capture has ${text.length.toLocaleString()} characters. Split it into smaller captures so one interpretation can be checked against its evidence.`,
      ),
    )
  }

  try {
    const extractionContext = await buildExtractionContext(context, provider, text, metadata)
    const system = systemPrompt(extractionContext)
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ]
    let extraction: ExtractionResult | null = null
    let lastError = ''
    for (let attemptNumber = 0; attemptNumber < 2 && !extraction; attemptNumber += 1) {
      if (options.signal?.aborted) {
        throw new AiProviderError('AI_CANCELLED', 'Interpretation was cancelled')
      }
      const response = await provider.chat({
        messages,
        temperature: 0.1,
        responseFormat: 'json',
        maxOutputTokens: REPLY_TOKEN_LIMIT,
        ...(options.signal ? { signal: options.signal } : {}),
      })
      if (response.toolCalls.length) {
        messages.push({
          role: 'assistant',
          content: response.content || null,
          tool_calls: response.toolCalls,
        })
        messages.push({
          role: 'user',
          content: 'Do not call tools. Return only the JSON extraction object.',
        })
        continue
      }
      if (response.finishReason === 'length') {
        lastError = cutOff(response)
        continue
      }
      try {
        extraction = limitClarifications(parseExtraction(response.content))
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        messages.push({ role: 'assistant', content: response.content })
        messages.push({
          role: 'user',
          content: `Your previous output was not valid according to the contract: ${lastError}. Return only corrected JSON.`,
        })
      }
    }
    if (!extraction) {
      throw new AiProviderError(
        'AI_INVALID_OUTPUT',
        `The model did not return a valid extraction: ${lastError}`,
      )
    }

    const meaningful =
      extraction.entities.length > 0 ||
      extraction.relations.length > 0 ||
      extraction.claims.length > 0 ||
      extraction.updates.length > 0 ||
      extraction.unresolved.length > 0 ||
      extraction.suggestedDefinitions.length > 0
    if (meaningful && extraction.entities.length > 0) {
      extraction = await auditRelations(context, provider, {
        sourceText: text,
        extraction,
        extractionContext,
        ...(options.signal ? { signal: options.signal } : {}),
      })
    }
    if (!meaningful) {
      // A question alone is still worth asking: the owner's answer is what lets the note be read.
      await context.db.transaction().execute(async (tx) => {
        await recordClarifications(tx, {
          sourceId: sourceRow.source_id,
          threadId: sourceRow.thread_id,
          sourceRevisionId: options.sourceRevisionId,
          proposalId: null,
          clarifications: extraction.clarifications,
        })
        await tx
          .updateTable('interpretation_attempts')
          .set({
            status: 'completed',
            completed_at: sql`now()`,
            raw_output: JSON.stringify(extraction),
          })
          .where('id', '=', attempt.id)
          .where('status', '=', 'running')
          .execute()
      })
      return {
        attemptId: attempt.id,
        proposalId: null,
        status: 'empty',
        requiresReview: false,
        reviewReasons: [],
      }
    }

    if (options.signal?.aborted) {
      throw new AiProviderError('AI_CANCELLED', 'Interpretation was cancelled')
    }
    if (options.attemptId) {
      const current = await context.db
        .selectFrom('interpretation_attempts')
        .select('status')
        .where('id', '=', options.attemptId)
        .executeTakeFirst()
      if (current?.status !== 'running') {
        throw new AiProviderError('AI_CANCELLED', 'Interpretation is no longer running')
      }
    }
    const { review } = await reviewExtraction(context, text, extraction, grounding)
    const auto = options.autoIntegrate ?? context.autoIntegrate
    const proposal = await context.db.transaction().execute(async (tx) => {
      const running = await sql<{ status: string }>`
        SELECT status FROM interpretation_attempts WHERE id = ${attempt.id} FOR UPDATE
      `.execute(tx)
      if (running.rows[0]?.status !== 'running') {
        throw new AiProviderError('AI_CANCELLED', 'Interpretation is no longer running')
      }
      const inserted = await tx
        .insertInto('proposals')
        .values({
          source_revision_id: options.sourceRevisionId,
          attempt_id: attempt.id,
          status: 'pending',
          extraction: JSON.stringify(extraction),
          diagnostics: JSON.stringify(review.diagnostics),
          review: JSON.stringify({
            requiresReview: review.requiresReview,
            reasons: review.reasons,
            ...(auto ? { autoApplying: true } : {}),
          }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await recordClarifications(tx, {
        sourceId: sourceRow.source_id,
        threadId: sourceRow.thread_id,
        sourceRevisionId: options.sourceRevisionId,
        proposalId: inserted.id,
        clarifications: extraction.clarifications,
      })
      await tx
        .updateTable('interpretation_attempts')
        .set({
          status: 'completed',
          completed_at: sql`now()`,
          proposal_id: inserted.id,
          raw_output: JSON.stringify(extraction),
        })
        .where('id', '=', attempt.id)
        .execute()
      return inserted
    })

    const stillRunning = await context.db
      .selectFrom('interpretation_attempts')
      .select('status')
      .where('id', '=', attempt.id)
      .executeTakeFirst()
    if (auto && !options.signal?.aborted && stillRunning?.status === 'completed') {
      const { integrateExtraction } = await import('./integrate')
      const { hasReviewableContent, remapReviewExtraction, splitSafeExtraction } = await import(
        './split'
      )
      try {
        if (!review.requiresReview) {
          const integrated = await integrateExtraction(context, {
            proposalId: proposal.id,
            sourceRevisionId: options.sourceRevisionId,
            extraction,
          })
          await context.db
            .updateTable('proposals')
            .set({ review: JSON.stringify({ requiresReview: false, reasons: [] }) })
            .where('id', '=', proposal.id)
            .execute()
          return {
            attemptId: attempt.id,
            proposalId: proposal.id,
            status: 'completed',
            requiresReview: false,
            reviewReasons: [],
            integration: {
              changesetId: integrated.changesetId,
              affectedObjects: integrated.affectedObjects,
              warnings: integrated.warnings,
            },
          }
        }

        const split = splitSafeExtraction(
          extraction,
          review.diagnostics,
          context.confidenceThreshold,
        )
        if (!split) {
          await context.db
            .updateTable('proposals')
            .set({
              review: JSON.stringify({
                requiresReview: review.requiresReview,
                reasons: review.reasons,
              }),
            })
            .where('id', '=', proposal.id)
            .execute()
          return {
            attemptId: attempt.id,
            proposalId: proposal.id,
            status: 'completed',
            requiresReview: true,
            reviewReasons: review.reasons,
          }
        }
        const integrated = await integrateExtraction(context, {
          proposalId: proposal.id,
          sourceRevisionId: options.sourceRevisionId,
          extraction: split.safe,
          finalize: false,
        })
        const remapped = remapReviewExtraction(
          split.review,
          new Map(Object.entries(integrated.resolvedEntities)),
        )
        const remaining = await reviewExtraction(context, text, remapped, grounding)
        const approved = !hasReviewableContent(remapped)
        await context.db
          .updateTable('proposals')
          .set({
            extraction: JSON.stringify(remapped),
            auto_integrated: JSON.stringify({
              changesetId: integrated.changesetId,
              entities: split.safe.entities.length,
              relations: split.safe.relations.length,
              claims: split.safe.claims.length,
              updates: split.safe.updates.length,
            }),
            diagnostics: JSON.stringify(remaining.review.diagnostics),
            review: JSON.stringify({
              requiresReview: !approved,
              reasons: remaining.review.reasons,
            }),
            ...(approved
              ? {
                  status: 'approved',
                  reviewed_at: sql`now()`,
                  reviewed_by: context.ownerEntityId,
                  changeset_id: integrated.changesetId,
                }
              : {}),
          })
          .where('id', '=', proposal.id)
          .where('status', '=', 'pending')
          .execute()
        return {
          attemptId: attempt.id,
          proposalId: proposal.id,
          status: 'completed',
          requiresReview: !approved,
          reviewReasons: remaining.review.reasons,
          integration: {
            changesetId: integrated.changesetId,
            affectedObjects: integrated.affectedObjects,
            warnings: integrated.warnings,
          },
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await context.db
          .updateTable('proposals')
          .set({
            diagnostics: JSON.stringify([
              ...review.diagnostics,
              { code: 'INTEGRATION_FAILED', message },
            ]),
            review: JSON.stringify({
              requiresReview: true,
              reasons: [...review.reasons, `Automatic integration failed: ${message}`],
            }),
          })
          .where('id', '=', proposal.id)
          .execute()
        return {
          attemptId: attempt.id,
          proposalId: proposal.id,
          status: 'completed',
          requiresReview: true,
          reviewReasons: [...review.reasons, `Automatic integration failed: ${message}`],
        }
      }
    }

    return {
      attemptId: attempt.id,
      proposalId: proposal.id,
      status: 'completed',
      requiresReview: review.requiresReview,
      reviewReasons: review.reasons,
    }
  } catch (error) {
    return fail(error instanceof Error ? error : new Error(String(error)))
  }
}
