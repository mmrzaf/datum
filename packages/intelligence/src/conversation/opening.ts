import type { ServiceContext, StoredMessage } from '@datum/application'
import type { AiProvider } from '../provider'
import { buildBriefing, ownerName } from './briefing'
import { citationsIn } from './converse'
import { tidyMarkers, withoutMarkers } from './markers'
import { mentionsFor } from './mentions'
import { openingPrompt } from './prompt'

export interface Opening {
  text: string
  citations: string[]
  mentions: Array<{ id: string; start: number; end: number }>
}

/** What Datum says first when the owner comes back, or null when nothing is worth bringing up. */
export async function composeOpening(
  context: ServiceContext,
  provider: AiProvider,
  input: { history: readonly StoredMessage[]; now?: Date; signal?: AbortSignal },
): Promise<Opening | null> {
  const now = input.now ?? new Date()
  const said = input.history.filter((message) => message.content.trim())
  const [briefing, name] = await Promise.all([
    buildBriefing(context, provider, {
      about: said
        .filter((message) => message.role === 'owner')
        .slice(-3)
        .map((message) => message.content.slice(0, 1_000))
        .join('\n'),
      now,
    }),
    ownerName(context),
  ])
  const response = await provider.chat({
    messages: [
      { role: 'system', content: openingPrompt(context, name) },
      {
        role: 'user',
        content: `BRIEFING\n${briefing.text}\n\nTHE CONVERSATION SO FAR\n${
          said
            .slice(-10)
            .map(
              (message) =>
                `${message.role === 'owner' ? 'They' : 'You'}: ${withoutMarkers(message.content).slice(0, 800)}`,
            )
            .join('\n') || '(you have not talked yet)'
        }`,
      },
    ],
    temperature: 0.4,
    ...(input.signal ? { signal: input.signal } : {}),
  })
  const text = tidyMarkers(response.content.trim())
  if (!text || /^\W*nothing\W*$/i.test(text)) return null
  const known = new Set(briefing.objectIds)
  return {
    text,
    citations: citationsIn(text, known),
    mentions: await mentionsFor(context, text, known).catch(() => []),
  }
}
