import { z } from 'zod'

export const writingRequestSchema = z.object({
  prompt: z.string().trim().min(3).max(4_000),
  title: z.string().trim().max(200).optional(),
  save: z.boolean().default(false),
})

export type WritingRequest = z.infer<typeof writingRequestSchema>

export interface OwnerDossierCounts {
  entities: number
  relations: number
  claims: number
  sources: number
  foundations: number
}

/** One bounded, readable context document built from accepted canonical data. */
export interface OwnerDossier {
  generatedAt: string
  markdown: string
  counts: OwnerDossierCounts
}

/** An article generated from the owner context. It is not canonical knowledge. */
export interface WritingArticle {
  title: string
  markdown: string
  generatedAt: string
  sourceId?: string
  counts: OwnerDossierCounts
}
