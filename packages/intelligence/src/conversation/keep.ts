import { stripJsonFences } from '../extraction-prompt'
import type { AiProvider } from '../provider'
import { KEEP_PROMPT } from './prompt'

const REPLY_LIMIT = 4_000

/**
 * Whether the owner's message tells something worth keeping as a note, rather than only asking or
 * reacting. Anything but a clear no keeps it: a stray note is easy to let go, a lost one is not.
 */
export async function worthKeeping(
  provider: AiProvider,
  input: { message: string; before: string | null; served?: string; signal?: AbortSignal },
): Promise<boolean> {
  const response = await provider.chat({
    messages: [
      { role: 'system', content: KEEP_PROMPT },
      {
        role: 'user',
        content: `${input.before ? `DATUM HAD SAID\n${input.before.slice(-1_000)}\n\n` : ''}${input.served ? `ALREADY USED FOR\n${input.served.slice(0, 600)}\n\n` : ''}THEIR LATEST MESSAGE\n${input.message.slice(0, 6_000)}`,
      },
    ],
    temperature: 0,
    responseFormat: 'json',
    maxOutputTokens: REPLY_LIMIT,
    ...(input.signal ? { signal: input.signal } : {}),
  })
  try {
    return (JSON.parse(stripJsonFences(response.content)) as { keep?: unknown }).keep !== false
  } catch {
    return true
  }
}
