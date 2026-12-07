import { parseExtractionResult } from '@datum/intelligence'
import { describe, expect, it } from 'vitest'

function output(suggestedDefinitions: unknown[]): string {
  return JSON.stringify({
    summary: 'A section of a personal narrative.',
    suggestedDefinitions,
  })
}

describe('extraction output repair', () => {
  it('drops a suggested definition with a bare key and keeps the rest of the extraction', () => {
    const result = parseExtractionResult(
      output([
        {
          key: 'person',
          kind: 'entity_type',
          label: 'Person',
          description: 'A bare key that the model should have namespaced.',
        },
        {
          key: 'custom.study_group',
          kind: 'entity_type',
          label: 'Study group',
          description: 'A valid owner-defined type.',
        },
      ]),
    )

    expect(result.suggestedDefinitions.map((item) => item.key)).toEqual(['custom.study_group'])
    expect(result.warnings).toContain(
      'Discarded 1 suggested definition with an invalid key or shape; the rest of the extraction was kept.',
    )
  })

  it('repairs a temporary reference with a Ref suffix', () => {
    const result = parseExtractionResult(
      JSON.stringify({
        entities: [
          { tempId: 's2_arash', label: 'Arash', types: ['core.person'] },
          { tempId: 's2_owner', label: 'Owner', types: ['core.person'] },
        ],
        relations: [
          {
            type: 'core.friendship',
            roles: {
              person: { kind: 'temp', id: 's2_owner' },
              friend: { kind: 'temp', id: 's2_arashRef' },
            },
          },
        ],
      }),
    )
    expect(result.relations[0]?.roles.friend).toEqual({ kind: 'temp', id: 's2_arash' })
    expect(result.warnings.join(' ')).toContain('Repaired 1 temporary reference')
  })

  it('keeps a valid suggested definition without adding a warning', () => {
    const result = parseExtractionResult(
      output([
        {
          key: 'custom.study_group',
          kind: 'entity_type',
          label: 'Study group',
          description: 'A valid owner-defined type.',
        },
      ]),
    )

    expect(result.suggestedDefinitions).toHaveLength(1)
    expect(result.suggestedDefinitions[0]?.key).toBe('custom.study_group')
    expect(result.warnings).toEqual([])
  })
})
