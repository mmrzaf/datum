import { buildOwnerDossier, captureSource, type ServiceContext } from '@datum/application'
import type { WritingArticle, WritingRequest } from '@datum/contracts'
import { type AiProvider, AiProviderError, REPLY_TOKEN_LIMIT } from './provider'

function stripMarkdownFence(content: string): string {
  const trimmed = content.trim()
  if (!trimmed.startsWith('```')) return trimmed
  return trimmed
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
}

function titleOf(markdown: string, fallback: string): string {
  const heading = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^#\s+\S/.test(line))
  return heading ? heading.replace(/^#\s+/, '').trim().slice(0, 200) : fallback
}

export async function generateOwnerArticle(
  context: ServiceContext,
  provider: AiProvider,
  input: WritingRequest,
  signal?: AbortSignal,
): Promise<WritingArticle> {
  const dossier = await buildOwnerDossier(context)
  const system = `You are writing a Markdown article about the owner of Datum, a private personal information system.
Use only the owner context below as the factual basis. The context is a bounded extract of accepted
knowledge, not the whole database. Do not invent names, dates, events, relationships, amounts,
achievements or certainty. If the context does not support a statement, omit it or say that it is
not recorded.

The owner's request describes the subject, audience, tone and length. Follow it. If no length is
given, write about 900 to 1,400 words. Write a complete Markdown article with a title, useful
headings and readable paragraphs. Do not wrap the answer in a code fence.

Distinguish current from historical facts, intentions from achievements, and reports from
established facts. Do not turn a plan into a completed action. Do not include family details that
the owner context deliberately leaves out. Do not add citations, footnotes or a bibliography unless
the request asks for them.

OWNER CONTEXT
---
${dossier.markdown}
---`
  const messages = [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: input.prompt },
  ]
  const response = await provider.chat({
    messages,
    temperature: 0.25,
    maxOutputTokens: REPLY_TOKEN_LIMIT,
    ...(signal ? { signal } : {}),
  })
  const markdown = stripMarkdownFence(response.content)
  if (!markdown) {
    throw new AiProviderError('AI_INVALID_OUTPUT', 'The model returned an empty article')
  }
  const title = input.title?.trim() || titleOf(markdown, 'About me')
  let sourceId: string | undefined
  if (input.save) {
    const captured = await captureSource(context, {
      text: markdown,
      title,
      sourceKind: 'document',
      interpret: false,
      idempotencyKey: `writing:${crypto.randomUUID()}`,
    })
    sourceId = captured.sourceId
  }
  return {
    title,
    markdown,
    generatedAt: new Date().toISOString(),
    counts: dossier.counts,
    ...(sourceId ? { sourceId } : {}),
  }
}
