import type { ExtractionResult } from '@datum/contracts'
import { mergeAuditedRelations } from '@datum/intelligence'
import { describe, expect, it } from 'vitest'

function empty(): ExtractionResult {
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
  }
}

function twoPeople(): ExtractionResult {
  const extraction = empty()
  extraction.entities.push(
    { tempId: 'owner', label: 'Owner', types: ['core.person'] },
    { tempId: 'friend', label: 'Friend', types: ['core.person'] },
  )
  return extraction
}

const evidence = [{ quote: 'we were classmates', relation: 'supports' as const }]

describe('relation audit merge', () => {
  it('adds a missing typed relation and its suggested definition', () => {
    const extraction = twoPeople()
    const audit = empty()
    audit.relations.push({
      type: 'core.classmate',
      roles: {
        person: { kind: 'temp', id: 'owner' },
        classmate: { kind: 'temp', id: 'friend' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence,
    })
    audit.suggestedDefinitions.push({
      key: 'core.classmate',
      kind: 'relation_type',
      label: 'Classmate',
      description: 'Two people attended the same course.',
      roles: [
        { key: 'person', label: 'Person', accepts: ['core.person'] },
        { key: 'classmate', label: 'Classmate', accepts: ['core.person'] },
      ],
    })

    const merged = mergeAuditedRelations(extraction, audit, new Set(['core.person']))
    expect(merged.relations).toHaveLength(1)
    expect(merged.relations[0]?.type).toBe('core.classmate')
    expect(merged.suggestedDefinitions.map((item) => item.key)).toContain('core.classmate')
  })

  it('merges evidence and upgrades a weaker duplicate relation', () => {
    const extraction = twoPeople()
    extraction.relations.push({
      type: 'core.friendship',
      roles: {
        person: { kind: 'temp', id: 'owner' },
        friend: { kind: 'temp', id: 'friend' },
      },
      properties: [],
      basis: 'reported',
      modality: 'actual',
      polarity: 'positive',
      evidence: [{ quote: 'they were friends', relation: 'supports' }],
    })
    const audit = empty()
    audit.relations.push({
      type: 'core.friendship',
      roles: {
        person: { kind: 'temp', id: 'friend' },
        friend: { kind: 'temp', id: 'owner' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence,
    })

    const merged = mergeAuditedRelations(extraction, audit, new Set(['core.friendship']))
    expect(merged.relations).toHaveLength(1)
    expect(merged.relations[0]?.basis).toBe('stated')
    expect(merged.relations[0]?.evidence).toHaveLength(2)
  })

  it('replaces a generic link when the audit gives the same people a specific type', () => {
    const extraction = twoPeople()
    extraction.relations.push({
      type: 'core.related_to',
      roles: {
        subject: { kind: 'temp', id: 'owner' },
        object: { kind: 'temp', id: 'friend' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence,
    })
    const audit = empty()
    audit.relations.push({
      type: 'core.classmate',
      roles: {
        person: { kind: 'temp', id: 'owner' },
        classmate: { kind: 'temp', id: 'friend' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence,
    })
    audit.suggestedDefinitions.push({
      key: 'core.classmate',
      kind: 'relation_type',
      label: 'Classmate',
      description: 'Two people attended the same course.',
    })

    const merged = mergeAuditedRelations(extraction, audit, new Set(['core.related_to']))
    expect(merged.relations.map((relation) => relation.type)).toEqual(['core.classmate'])
  })

  it('drops an unknown relation type without a suggested definition', () => {
    const extraction = twoPeople()
    const audit = empty()
    audit.relations.push({
      type: 'custom.invented',
      roles: {
        person: { kind: 'temp', id: 'owner' },
        friend: { kind: 'temp', id: 'friend' },
      },
      properties: [],
      basis: 'stated',
      modality: 'actual',
      polarity: 'positive',
      evidence,
    })
    const merged = mergeAuditedRelations(extraction, audit, new Set(['core.person']))
    expect(merged.relations).toHaveLength(0)
    expect(merged.warnings.join(' ')).toContain('custom.invented')
  })
})
