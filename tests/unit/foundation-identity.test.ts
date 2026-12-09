import type { ExtractionResult } from '@datum/contracts'
import { mergeDuplicateIdentities } from '@datum/intelligence'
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

function employment(employee: string, employer: string): ExtractionResult['relations'][number] {
  return {
    type: 'core.employment',
    roles: {
      employee: { kind: 'temp', id: employee },
      employer: { kind: 'temp', id: employer },
    },
    properties: [],
    basis: 'stated',
    modality: 'actual',
    polarity: 'positive',
    evidence: [{ quote: 'They worked together.', relation: 'supports' }],
  }
}

function description(subject: string, value: string): ExtractionResult['claims'][number] {
  return {
    subject: { kind: 'temp', id: subject },
    property: 'core.description',
    value: { kind: 'text', value },
    basis: 'stated',
    modality: 'actual',
    polarity: 'positive',
    evidence: [{ quote: 'A description.', relation: 'supports' }],
  }
}

describe('foundation identity consolidation', () => {
  it('merges the same established person across sections and remaps their relations', () => {
    const extraction = empty()
    const existingId = '00000000-0000-4000-8000-000000000001'
    extraction.entities.push(
      {
        tempId: 's4_hassan',
        label: 'Dr. Hassan Baniasadi',
        types: ['core.person'],
        description: 'Co-founder of Northwind.',
      },
      {
        tempId: 's6_hassan',
        label: 'Dr. Hassan Baniasadi',
        types: ['core.person'],
        aliases: ['Hassan Baniasadi'],
      },
      {
        tempId: 's8_hassan',
        label: 'Dr. Hassan Baniasadi',
        types: [],
        existingId,
      },
      { tempId: 'northwind', label: 'Northwind', types: ['core.organization'] },
    )
    extraction.relations.push(
      employment('s4_hassan', 'northwind'),
      employment('s6_hassan', 'northwind'),
    )
    extraction.claims.push(
      description('s4_hassan', 'Co-founder of Northwind.'),
      description('s6_hassan', 'Co-founder of Northwind.'),
    )

    const result = mergeDuplicateIdentities(extraction)

    expect(result.duplicateEntities).toBe(2)
    expect(result.duplicateClaims).toBe(1)
    expect(result.duplicateRelations).toBe(1)
    expect(result.extraction.entities).toHaveLength(2)
    const person = result.extraction.entities.find((entity) => entity.existingId === existingId)
    expect(person).toMatchObject({
      label: 'Dr. Hassan Baniasadi',
      existingId,
      types: ['core.person'],
      aliases: ['Hassan Baniasadi'],
    })
    expect(
      result.extraction.relations.every(
        (relation) =>
          relation.roles.employee &&
          'kind' in relation.roles.employee &&
          relation.roles.employee.kind === 'temp' &&
          relation.roles.employee.id === 's8_hassan',
      ),
    ).toBe(true)
  })

  it('keeps same-name entities apart when their types disagree', () => {
    const extraction = empty()
    extraction.entities.push(
      { tempId: 's9_orion', label: 'Orion', types: ['core.project'] },
      { tempId: 's10_orion', label: 'Orion', types: ['core.organization'] },
    )

    const result = mergeDuplicateIdentities(extraction)

    expect(result.duplicateEntities).toBe(0)
    expect(result.extraction.entities).toHaveLength(2)
  })

  it('keeps same-name people apart when their identifying associations conflict', () => {
    const extraction = empty()
    extraction.entities.push(
      { tempId: 's1_daniel', label: 'Daniel', types: ['core.person'] },
      { tempId: 's2_daniel', label: 'Daniel', types: ['core.person'] },
      { tempId: 'bosch', label: 'Bosch', types: ['core.organization'] },
      { tempId: 'siemens', label: 'Siemens', types: ['core.organization'] },
    )
    extraction.relations.push(employment('s1_daniel', 'bosch'), employment('s2_daniel', 'siemens'))

    const result = mergeDuplicateIdentities(extraction)

    expect(result.duplicateEntities).toBe(0)
    expect(result.extraction.entities).toHaveLength(4)
  })

  it('merges a family role written with and without the owner possessive', () => {
    const extraction = empty()
    extraction.entities.push(
      { tempId: 's2_mother', label: "Owner's mother", types: ['core.person'] },
      { tempId: 's6_mother', label: 'Mother', types: ['core.person'] },
    )

    const result = mergeDuplicateIdentities(extraction)

    expect(result.duplicateEntities).toBe(1)
    expect(result.extraction.entities).toHaveLength(1)
    expect(result.extraction.entities[0]).toMatchObject({
      label: "Owner's mother",
      aliases: ['Mother'],
    })
  })

  it('uses an alias to attach a new mention to the established label and type', () => {
    const extraction = empty()
    const existingId = '00000000-0000-4000-8000-000000000002'
    extraction.entities.push(
      {
        tempId: 's11_foundation',
        label: 'Datum Foundation document',
        types: ['core.work'],
        aliases: ['Foundation (single-file edition)'],
      },
      {
        tempId: 's12_foundation',
        label: 'Foundation (single-file edition)',
        types: [],
        existingId,
      },
    )

    const result = mergeDuplicateIdentities(extraction, {
      existingByKey: new Map([['foundation (single-file edition)', existingId]]),
      existingLabels: new Map([[existingId, 'Foundation (single-file edition)']]),
      existingTypes: new Map([[existingId, ['core.work']]]),
    })

    expect(result.duplicateEntities).toBe(1)
    expect(result.extraction.entities).toHaveLength(1)
    expect(result.extraction.entities[0]).toMatchObject({
      label: 'Foundation (single-file edition)',
      existingId,
      aliases: ['Datum Foundation document'],
    })
  })

  it('does not attach a name to an established identity of an incompatible type', () => {
    const extraction = empty()
    const existingId = '00000000-0000-4000-8000-000000000003'
    extraction.entities.push({
      tempId: 'datum_concept',
      label: 'Datum',
      types: ['core.concept'],
    })

    const result = mergeDuplicateIdentities(extraction, {
      existingByKey: new Map([['datum', existingId]]),
      existingTypes: new Map([[existingId, ['core.project']]]),
    })

    expect(result.extraction.entities[0]?.existingId).toBeUndefined()
  })
})
