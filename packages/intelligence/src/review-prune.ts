import type { ServiceContext } from '@datum/application'
import {
  type ExtractionDiagnostic,
  type ExtractionResult,
  isBlockingDiagnostic,
} from '@datum/contracts'
import { reviewExtraction } from './extraction-review'

export interface PruneInvalidResult {
  extraction: ExtractionResult
  diagnostics: ExtractionDiagnostic[]
  removed: { entities: number; relations: number; claims: number; updates: number }
  removedItems: ExtractionDiagnostic[]
  remainingBlocking: ExtractionDiagnostic[]
}

const MAX_PASSES = 8
const MAX_REMOVED_NOTICES = 60

function itemIndex(item: string | undefined, prefix: string): number | null {
  if (!item?.startsWith(prefix)) return null
  const value = Number(item.slice(prefix.length))
  return Number.isInteger(value) ? value : null
}

/**
 * Remove items that cannot be made valid from an extraction, without inventing
 * replacements. Each removal is reported as a non-blocking diagnostic so the
 * owner can see what Datum dropped; the source itself is never changed.
 */
export async function pruneInvalidExtraction(
  context: ServiceContext,
  sourceText: string,
  input: ExtractionResult,
): Promise<PruneInvalidResult> {
  let extraction = input
  const removed = { entities: 0, relations: 0, claims: 0, updates: 0 }
  const removedItems: ExtractionDiagnostic[] = []
  const note = (message: string) => {
    if (removedItems.length >= MAX_REMOVED_NOTICES) return
    removedItems.push({ code: 'DROPPED_INVALID_ITEM', message })
  }

  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { review } = await reviewExtraction(context, sourceText, extraction)
    const blocking = review.diagnostics.filter((diagnostic) =>
      isBlockingDiagnostic(diagnostic.code),
    )
    if (!blocking.length) {
      return {
        extraction,
        diagnostics: [...review.diagnostics, ...removedItems],
        removed,
        removedItems,
        remainingBlocking: [],
      }
    }

    const entityIds = new Set<string>()
    const relationIndices = new Set<number>()
    const claimIndices = new Set<number>()
    const updateIndices = new Set<number>()
    for (const diagnostic of blocking) {
      const entityId = diagnostic.item?.startsWith('entity:')
        ? diagnostic.item.slice('entity:'.length)
        : null
      if (entityId) entityIds.add(entityId)
      const relationIndex = itemIndex(diagnostic.item, 'relation:')
      if (relationIndex !== null) relationIndices.add(relationIndex)
      const claimIndex = itemIndex(diagnostic.item, 'claim:')
      if (claimIndex !== null) claimIndices.add(claimIndex)
      const updateIndex = itemIndex(diagnostic.item, 'update:')
      if (updateIndex !== null) updateIndices.add(updateIndex)
    }

    const seen = new Set<string>()
    const entities = extraction.entities.filter((entity) => {
      if (seen.has(entity.tempId)) {
        removed.entities += 1
        note(`Removed duplicate entity "${entity.label}".`)
        return false
      }
      seen.add(entity.tempId)
      if (!entityIds.has(entity.tempId)) return true
      removed.entities += 1
      const diagnostic = blocking.find((item) => item.item === `entity:${entity.tempId}`)
      note(`Removed entity "${entity.label}": ${diagnostic?.message ?? 'invalid entity'}.`)
      return false
    })
    const relations = extraction.relations.filter((relation, index) => {
      if (!relationIndices.has(index)) return true
      removed.relations += 1
      const diagnostic = blocking.find((item) => item.item === `relation:${index}`)
      note(`Removed ${relation.type} relation: ${diagnostic?.message ?? 'invalid relation'}.`)
      return false
    })
    const claims = extraction.claims.filter((claim, index) => {
      if (!claimIndices.has(index)) return true
      removed.claims += 1
      const diagnostic = blocking.find((item) => item.item === `claim:${index}`)
      note(`Removed ${claim.property} claim: ${diagnostic?.message ?? 'invalid claim'}.`)
      return false
    })

    const updates = extraction.updates.filter((_update, index) => {
      if (!updateIndices.has(index)) return true
      removed.updates += 1
      const diagnostic = blocking.find((item) => item.item === `update:${index}`)
      note(`Removed a change to a connection: ${diagnostic?.message ?? 'invalid change'}.`)
      return false
    })

    const changed =
      entities.length !== extraction.entities.length ||
      relations.length !== extraction.relations.length ||
      claims.length !== extraction.claims.length ||
      updates.length !== extraction.updates.length
    if (!changed) {
      return {
        extraction,
        diagnostics: [...review.diagnostics, ...removedItems],
        removed,
        removedItems,
        remainingBlocking: blocking,
      }
    }
    extraction = { ...extraction, entities, relations, claims, updates }
  }

  const { review } = await reviewExtraction(context, sourceText, extraction)
  return {
    extraction,
    diagnostics: [...review.diagnostics, ...removedItems],
    removed,
    removedItems,
    remainingBlocking: review.diagnostics.filter((diagnostic) =>
      isBlockingDiagnostic(diagnostic.code),
    ),
  }
}
