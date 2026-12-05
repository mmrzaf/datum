import { extractionResultSchema } from '@datum/contracts'
import type { DatabaseHandle } from '@datum/database'
import { reviewExtraction } from '@datum/intelligence'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { EXTRACTION_CORPUS } from '../fixtures/extraction-corpus'
import { resetWorld, resetWorldInPlace, type TestWorld } from '../helpers/testdb'

let handle: DatabaseHandle
let world: TestWorld

beforeAll(async () => {
  world = await resetWorld()
  handle = world.handle
})
beforeEach(async () => {
  world = await resetWorldInPlace(handle)
})
afterAll(async () => {
  await handle.close()
})

describe('versioned extraction evaluation corpus', () => {
  for (const item of EXTRACTION_CORPUS) {
    it(item.name, async () => {
      const extraction = extractionResultSchema.parse(item.extraction)
      const { review } = await reviewExtraction(world.context, item.source, extraction)
      expect(review.requiresReview).toBe(item.expectRequiresReview)
      for (const code of item.expectDiagnostics ?? []) {
        expect(review.diagnostics.map((diagnostic) => diagnostic.code)).toContain(code)
      }
      for (const pattern of item.expectReasons ?? []) {
        expect(review.reasons.join(' ')).toMatch(pattern)
      }
    })
  }
})
