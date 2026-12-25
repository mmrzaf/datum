/**
 * What the scripted models of the demo and the browser tests answer when Datum is not reading a
 * note: what to keep, what to say first, the portrait and an ordinary reply.
 */
interface ScriptedRequest {
  messages?: Array<{ role: string; content: string | null }>
  tools?: unknown[]
}

export function lastSaid(request: ScriptedRequest): string {
  const last = [...(request.messages ?? [])].reverse().find((item) => item.role === 'user')
  return (last?.content ?? '').split('[End of briefing]').at(-1)?.trim() ?? ''
}

/** The answer when the request is not a note to read, or null when it is. */
export function companionReply(
  request: ScriptedRequest,
  reply: (said: string) => string,
): string | null {
  const system = request.messages?.find((item) => item.role === 'system')?.content ?? ''
  const said = lastSaid(request)
  if (request.tools?.length) return reply(said)
  if (system.startsWith('Someone talks to Datum')) {
    return JSON.stringify({ keep: !said.endsWith('?') })
  }
  if (system.includes('and you speak first')) return 'NOTHING'
  if (system.startsWith("You keep Datum's understanding")) {
    return JSON.stringify({ lines: portraitFrom(said) })
  }
  return null
}

/** One line for every new note in which the owner says how something is for them. */
function portraitFrom(input: string) {
  const notes = input.split('NEW NOTES\n').at(-1) ?? ''
  return [...notes.matchAll(/note (\d+), [\d-]+:\n([^\n]*)/g)].flatMap(([, note, text]) => {
    const quote = text?.match(/\bI (?:love|miss|worry about|look forward to) [^.!?]+/)?.[0]
    return quote
      ? [
          {
            theme: 'matters',
            text: `${quote.replace(/^I /, 'You ')}.`,
            evidence: [{ note: Number(note), quote }],
          },
        ]
      : []
  })
}
