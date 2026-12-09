import type { ExtractionResult } from '@datum/contracts'
import {
  batchFoundationExtraction,
  mergeFoundationExtractions,
  planFoundationSegments,
} from '@datum/intelligence'
import { describe, expect, it } from 'vitest'

function extraction(overrides: Partial<ExtractionResult> = {}): ExtractionResult {
  return {
    summary: '',
    entities: [],
    relations: [],
    claims: [],
    updates: [],
    unresolved: [],
    suggestedDefinitions: [],
    clarifications: [],
    warnings: [],
    ...overrides,
  }
}

describe('foundation segmentation', () => {
  it('follows headings and keeps every non-whitespace character in one segment', () => {
    const text = [
      '## Early life',
      'I grew up in Porto. My sister Mira was born later.',
      '',
      '## Oslo',
      'I moved to Oslo in 2007 to study computer science. '.repeat(120),
      '',
      '## Later',
      'Years later I worked on embedded systems. '.repeat(120),
    ].join('\n')
    const plan = planFoundationSegments(text, { segmentCharacters: 2_000 })
    expect(plan.segments.length).toBeGreaterThan(1)
    expect(plan.segments[0]?.heading).toBe('Early life')
    expect(plan.segments.every((segment) => segment.characters <= 2_700)).toBe(true)
    const joined = plan.segments
      .map((segment) => Array.from(text).slice(segment.start, segment.end).join(''))
      .join('')
    expect(joined.replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''))
    expect(plan.outline).toContain('Reading units')
  })

  it('uses code-point offsets for non-BMP text', () => {
    const text = `## Notes\n${'🙂 family history and ordinary days. '.repeat(180)}`
    const plan = planFoundationSegments(text, { segmentCharacters: 1_500 })
    expect(plan.segments.length).toBeGreaterThan(1)
    for (const segment of plan.segments) {
      expect(segment.start).toBeGreaterThanOrEqual(0)
      expect(segment.end).toBeGreaterThan(segment.start)
      expect(segment.end).toBeLessThanOrEqual(Array.from(text).length)
    }
    const first = plan.segments[0]
    expect(first).toBeDefined()
    if (!first) return
    expect(Array.from(text).slice(first.start, first.end).join('')).toContain('🙂')
  })

  it('keeps top-level sections as boundaries and does not label a part by a subheading', () => {
    const text = [
      '# Personal notes',
      'Opening metadata.',
      '## 1. Early life',
      'I grew up in a small city. '.repeat(70),
      '### School',
      'I attended a gifted school. '.repeat(70),
      '## 2. Work',
      'I worked at a company. '.repeat(70),
      '### Projects',
      'I built several projects. '.repeat(70),
    ].join('\n\n')
    const plan = planFoundationSegments(text, { segmentCharacters: 2_000 })

    expect(plan.segments.some((segment) => segment.heading === '1. Early life')).toBe(true)
    expect(plan.segments.some((segment) => segment.heading === '2. Work')).toBe(true)
    expect(
      plan.segments.every((segment) => !['School', 'Projects'].includes(segment.heading ?? '')),
    ).toBe(true)

    const work = plan.segments.find((segment) =>
      text.slice(segment.start, segment.end).includes('## 2. Work'),
    )
    expect(work).toBeDefined()
    if (work) {
      expect(text.slice(work.start, work.end)).not.toContain('## 1. Early life')
    }
  })

  it('rejects a narrative that would need too many readings', () => {
    const text = 'A long life with many ordinary days. '.repeat(4_000)
    expect(() =>
      planFoundationSegments(text, { segmentCharacters: 1_500, maxSegments: 8 }),
    ).toThrowError(/above the current limit/)
  })
})

describe('foundation extraction merging', () => {
  it('prefixes temporary identities, removes exact repeats and keeps contradictions', () => {
    const claim = (value: string): ExtractionResult['claims'][number] => ({
      subject: { kind: 'me' },
      property: 'core.description',
      value: { kind: 'text', value },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'I am this.', relation: 'supports' }],
    })
    const merged = mergeFoundationExtractions([
      {
        ordinal: 1,
        extraction: extraction({
          entities: [{ tempId: 'mira', label: 'Mira', types: ['core.person'] }],
          claims: [claim('A sister')],
        }),
      },
      {
        ordinal: 2,
        extraction: extraction({
          entities: [{ tempId: 'mira', label: 'Mira', types: ['core.person'] }],
          claims: [claim('A sister'), claim('A friend')],
        }),
      },
    ])
    expect(merged.extraction.entities.map((entity) => entity.tempId)).toEqual([
      's1_mira',
      's2_mira',
    ])
    expect(merged.duplicateClaims).toBe(1)
    expect(merged.extraction.claims.map((item) => (item.value as { value: string }).value)).toEqual(
      ['A sister', 'A friend'],
    )
  })

  it('re-points references when the same existing identity appears in several sections', () => {
    const existingId = '00000000-0000-4000-8000-000000000001'
    const claim = (value: string): ExtractionResult['claims'][number] => ({
      subject: { kind: 'temp', id: 'same' },
      property: 'core.description',
      value: { kind: 'text', value },
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'The same person appears.', relation: 'supports' }],
    })
    const merged = mergeFoundationExtractions([
      {
        ordinal: 1,
        extraction: extraction({
          entities: [{ tempId: 'same', label: 'Same', types: ['core.person'], existingId }],
          claims: [claim('First note')],
        }),
      },
      {
        ordinal: 2,
        extraction: extraction({
          entities: [{ tempId: 'same', label: 'Same', types: ['core.person'], existingId }],
          claims: [claim('Second note')],
        }),
      },
    ])
    expect(merged.duplicateEntities).toBe(1)
    expect(merged.extraction.entities).toHaveLength(1)
    expect(
      merged.extraction.claims.every(
        (item) => item.subject.kind === 'temp' && item.subject.id === 's1_same',
      ),
    ).toBe(true)
  })

  it('batches large extractions without losing claims or their entities', () => {
    const claims: ExtractionResult['claims'] = []
    const entities: ExtractionResult['entities'] = []
    for (let index = 0; index < 620; index += 1) {
      const id = `person${index}`
      entities.push({ tempId: id, label: `Person ${index}`, types: ['core.person'] })
      claims.push({
        subject: { kind: 'temp', id },
        property: 'core.description',
        value: { kind: 'text', value: `Description ${index}` },
        basis: 'stated',
        modality: 'actual',
        polarity: 'positive',
        evidence: [{ quote: `Person ${index} appears.`, relation: 'supports' }],
      })
    }
    const batches = batchFoundationExtraction(extraction({ entities, claims }))
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.reduce((total, batch) => total + batch.claims.length, 0)).toBe(620)
    for (const batch of batches) {
      for (const claim of batch.claims) {
        const id = claim.subject.kind === 'temp' ? claim.subject.id : null
        expect(batch.entities.some((entity) => entity.tempId === id)).toBe(true)
      }
    }
  })
})
