import { semanticQuerySchema } from '@datum/contracts'
import { compactJson, QUERY_TOOL_SCHEMA } from '@datum/intelligence'
import { describe, expect, it } from 'vitest'

describe('AI tool results', () => {
  it('derives the query tool schema from the semantic query contract', () => {
    expect(QUERY_TOOL_SCHEMA).toMatchObject({
      type: 'object',
      required: expect.arrayContaining(['version', 'select']),
    })
    const properties = (QUERY_TOOL_SCHEMA as Record<string, unknown>).properties as Record<
      string,
      unknown
    >
    expect(properties).toHaveProperty('patterns')
    expect(properties).toHaveProperty('where')
    expect(properties).toHaveProperty('aggregates')
    expect(properties).toHaveProperty('scope')
    expect(properties).toHaveProperty('search')
    for (const example of QUERY_TOOL_SCHEMA.examples as unknown[]) {
      expect(() => semanticQuerySchema.parse(example)).not.toThrow()
    }
    expect(JSON.stringify(QUERY_TOOL_SCHEMA).length).toBeLessThan(20_000)
  })

  it('never truncates JSON into an invalid document', () => {
    const huge = {
      data: Array.from({ length: 4_000 }, (_, index) => ({
        id: `item-${index}`,
        label: `A label ${index}`,
        value: { kind: 'text', value: 'x'.repeat(400) },
      })),
      metadata: { returned: 4_000, completeness: 'complete' },
      warnings: [],
      evidence: Array.from({ length: 500 }, (_, index) => ({
        assertionId: `assertion-${index}`,
        excerpt: 'y'.repeat(2_000),
      })),
    }
    const text = compactJson(huge, 12_000)
    expect(text.length).toBeLessThanOrEqual(12_000)
    const parsed = JSON.parse(text) as Record<string, unknown>
    expect(parsed.truncated).toBe(true)
    expect(parsed.metadata).toMatchObject({ returned: 4_000 })
    expect(Array.isArray(parsed.data)).toBe(true)
  })

  it('wraps oversized arrays in a valid object', () => {
    const text = compactJson(
      Array.from({ length: 1_000 }, (_, index) => ({ index, payload: 'z'.repeat(100) })),
      2_000,
    )
    const parsed = JSON.parse(text) as { items: unknown[]; truncated: boolean }
    expect(parsed.truncated).toBe(true)
    expect(parsed.items.length).toBeGreaterThan(0)
  })

  it('returns a small valid object when even the reduced shape cannot fit', () => {
    const text = compactJson({ data: 'q'.repeat(100_000) }, 300)
    const parsed = JSON.parse(text) as Record<string, unknown>
    expect(parsed.truncated).toBe(true)
  })
})
