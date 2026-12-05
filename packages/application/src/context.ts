import type { Database } from '@datum/database'
import type { Kysely } from 'kysely'

export interface ServiceContext {
  db: Kysely<Database>
  ownerEntityId: string
  actorId: string
  timezone: string
  locale: string
  baseCurrency: string
  autoIntegrate: boolean
  confidenceThreshold: number
  artifactRoot?: string
}

export interface ServiceWarning {
  code: string
  message: string
}

export interface AffectedObject {
  id: string
  kind: string
  label: string
}

export interface CommitSummary {
  changesetId: string
  committedSeq: string
  committedAt: Date
  affectedObjects: AffectedObject[]
  warnings: ServiceWarning[]
  idempotentReplay: boolean
}
