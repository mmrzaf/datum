const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const SOURCE_MARKER = new RegExp(`\\[\\[(${UUID})\\]\\]`, 'gi')

/**
 * Models told to cite with `[[id]]` also write `[[id|Name]]` and `[[Name]]`. The first is the name
 * followed by its source. The second is only a name: it is kept as plain text where it is part of
 * the sentence, and dropped where it was added after the sentence said what it had to say.
 */
export function tidyMarkers(text: string): string {
  return text
    .replace(new RegExp(`\\[\\[(${UUID})\\|([^\\]|]+)\\]\\]`, 'gi'), '$2 [[$1]]')
    .replace(/([.!?:)])[ \t]*\[\[([^\]|[]+)\]\](?=[ \t]*(?:\n|$))/g, (marker, end, inner) =>
      isId(inner) ? marker : end,
    )
    .replace(/\[\[([^\]|[]+)\]\]/g, (marker: string, inner: string) =>
      isId(inner) ? marker : inner,
    )
}

function isId(value: string): boolean {
  return new RegExp(`^${UUID}$`, 'i').test(value)
}

/** A reply as it reads, for putting an earlier one back in front of the model. */
export function withoutMarkers(text: string): string {
  return text.replace(new RegExp(`\\s*\\[\\[${UUID}\\]\\]`, 'gi'), '')
}
