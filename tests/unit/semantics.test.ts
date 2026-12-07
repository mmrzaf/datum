import {
  ATEMPORAL_VALIDITY,
  normalizeValidity,
  partialDateRange,
  UNKNOWN_VALIDITY,
  validityOverlaps,
} from '@datum/contracts'
import {
  codePointLength,
  excerptForSpan,
  locateQuote,
  sliceCodePoints,
  typeClosure,
  typeDescendants,
  validateDefinitionCandidate,
  validateSpan,
} from '@datum/kernel'
import { SEED_DEFINITIONS, validateSeedSet } from '@datum/ontology'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

describe('temporal precision', () => {
  it('normalizes partial dates without inventing a day', () => {
    expect(partialDateRange('2024')).toEqual({ start: '2024-01-01', end: '2024-12-31' })
    expect(partialDateRange('2024-02')).toEqual({ start: '2024-02-01', end: '2024-02-29' })
    expect(partialDateRange('2024-02-15')).toEqual({ start: '2024-02-15', end: '2024-02-15' })
  })

  it('keeps unknown and atemporal validity distinct', () => {
    const unknown = normalizeValidity(UNKNOWN_VALIDITY)
    const atemporal = normalizeValidity(ATEMPORAL_VALIDITY)
    expect(unknown.kind).toBe('unknown')
    expect(atemporal.kind).toBe('atemporal')
    expect(
      validityOverlaps(unknown, {
        fromDate: '2024-01-01',
        toDate: '2024-12-31',
        includeUnknown: false,
      }),
    ).toBe(false)
    expect(
      validityOverlaps(atemporal, {
        fromDate: '1900-01-01',
        toDate: '1900-12-31',
        includeUnknown: false,
      }),
    ).toBe(true)
  })

  it('uses inclusive date overlap for open intervals', () => {
    const from2024 = normalizeValidity({
      kind: 'interval',
      from: { kind: 'date', value: '2024-01-01', precision: 'day' },
    })
    expect(
      validityOverlaps(from2024, {
        fromDate: '2023-01-01',
        toDate: '2023-12-31',
        includeUnknown: true,
      }),
    ).toBe(false)
    expect(
      validityOverlaps(from2024, {
        fromDate: '2026-01-01',
        toDate: '2026-12-31',
        includeUnknown: true,
      }),
    ).toBe(true)
  })
})

describe('evidence offsets', () => {
  it('uses Unicode code point offsets rather than UTF-16 code units', () => {
    const text = 'Met Daniel 🚀 today. He develops embedded systems.'
    const location = locateQuote(text, 'He develops embedded systems')
    expect(location).not.toBeNull()
    expect(location?.start).toBe(codePointLength('Met Daniel 🚀 today. '))
    expect(sliceCodePoints(text, location!.start, location!.end)).toBe(
      'He develops embedded systems',
    )
    expect(validateSpan(text, location!.start, location!.end)).toBe(true)
    expect(excerptForSpan(text, location!.start, location!.end)).toBe(
      'He develops embedded systems',
    )
  })

  it('rejects paraphrases and missing quotes', () => {
    const text = 'Met Daniel today. He develops embedded systems.'
    expect(locateQuote(text, 'Daniel develops embedded systems')).toBeNull()
    expect(locateQuote(text, 'He develops embedded systems')).not.toBeNull()
  })

  it('locates case-insensitively without corrupting offsets', () => {
    const text = 'Met Daniel today. He develops embedded systems.'
    const location = locateQuote(text, 'he develops embedded systems')
    expect(location?.exact).toBe(false)
    expect(location?.excerpt).toBe('He develops embedded systems')
  })

  it('locates a quote that dropped Markdown emphasis and a list bullet', () => {
    const text = '- **Around 2022:** Took the konkur.\n- **2023:** Started at Paya.'
    const location = locateQuote(text, 'Around 2022: Took the konkur')
    expect(location).not.toBeNull()
    expect(location?.exact).toBe(false)
    expect(sliceCodePoints(text, location!.start, location!.end)).toBe(
      'Around 2022:** Took the konkur',
    )
  })

  it('collapses whitespace across lines when locating a quote', () => {
    const text = 'Taher has been my closest friend\nsince my second university semester.'
    const location = locateQuote(text, 'my closest friend since my second')
    expect(location).not.toBeNull()
    expect(sliceCodePoints(text, location!.start, location!.end)).toBe(
      'my closest friend\nsince my second',
    )
  })
})

describe('ontology invariants', () => {
  it('validates the complete seed vocabulary', () => {
    expect(validateSeedSet(SEED_DEFINITIONS).filter((issue) => issue.severity === 'error')).toEqual(
      [],
    )
  })

  it('rejects inheritance cycles', () => {
    const catalog = new Map([
      [
        'core.a',
        {
          key: 'core.a',
          kind: 'entity_type' as const,
          status: 'active' as const,
          body: { parents: ['core.b'] },
          label: 'A',
        },
      ],
      [
        'core.b',
        {
          key: 'core.b',
          kind: 'entity_type' as const,
          status: 'active' as const,
          body: { parents: ['core.a'] },
          label: 'B',
        },
      ],
    ])
    const issues = validateDefinitionCandidate(
      { key: 'core.c', kind: 'entity_type', label: 'C', body: { parents: ['core.a'] } },
      catalog,
    )
    expect(issues.some((issue) => issue.code === 'INHERITANCE_CYCLE')).toBe(true)
  })

  it('resolves subtype closure for existing seeds', () => {
    const catalog = new Map(
      SEED_DEFINITIONS.map((seed) => [
        seed.key,
        {
          key: seed.key,
          kind: seed.kind,
          status: seed.status ?? 'active',
          body: seed.body,
          label: seed.label,
        },
      ]),
    )
    expect(typeClosure('core.person', catalog)).toContain('core.agent')
    expect(typeClosure('core.person', catalog)).toContain('core.entity')
    expect(typeDescendants('core.agent', catalog)).toContain('core.person')
    expect(typeDescendants('core.agent', catalog)).not.toContain('core.entity')
  })

  it('rejects a retired parent for a new definition', () => {
    const catalog = new Map([
      [
        'core.old',
        {
          key: 'core.old',
          kind: 'entity_type' as const,
          status: 'retired' as const,
          body: { parents: [] },
          label: 'Old',
        },
      ],
    ])
    const issues = validateDefinitionCandidate(
      { key: 'core.new', kind: 'entity_type', label: 'New', body: { parents: ['core.old'] } },
      catalog,
    )
    expect(
      issues.some((issue) => issue.code === 'RETIRED_PARENT' && issue.severity === 'error'),
    ).toBe(true)
  })
})

describe('property-based evidence slicing', () => {
  it('never slices outside the text', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), fc.nat(40), fc.nat(40), (text, a, b) => {
        const start = Math.min(a, b)
        const end = Math.max(a, b)
        if (!validateSpan(text, start, end)) return
        const excerpt = sliceCodePoints(text, start, end)
        expect(codePointLength(excerpt)).toBe(end - start)
      }),
      { numRuns: 300 },
    )
  })
})
