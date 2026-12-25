export interface Mention {
  id: string
  start: number
  end: number
}

/**
 * Turns the ranges the server found into links, so each name opens its item. Ranges refer
 * to the finished answer, so nothing is linked while the answer is still being written.
 */
export function withMentions(text: string, mentions: readonly Mention[] | undefined): string {
  let result = text
  for (const mention of [...(mentions ?? [])].sort((a, b) => b.start - a.start)) {
    const name = result.slice(mention.start, mention.end).replace(/[[\]]/g, '')
    result = `${result.slice(0, mention.start)}[${name}](datum-object:${mention.id})${result.slice(mention.end)}`
  }
  return result
}

/** Hides a source marker that has only half arrived, so it never flashes on screen. */
export function withoutPartialMarker(text: string): string {
  return text.replace(/\[\[[0-9a-f-]*\]?$/i, '').replace(/\[$/, '')
}

/** The answer as plain text, for copying: source markers carry no meaning outside the app. */
export function withoutMarkers(text: string): string {
  return text.replace(/\s*\[\[[0-9a-f-]{36}\]\]/gi, '')
}
