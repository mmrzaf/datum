import type { ParsedSemanticQuery, QueryResult, QueryWarning } from '@datum/contracts'
import { executeQuerySnapshot, searchKnowledge, withReadSnapshot } from '@datum/query'
import type { ServiceContext } from './context'

/**
 * Optional semantic candidate discovery supplied by the intelligence package.
 * Returning null means no embedding provider is configured; callers fall back
 * to lexical candidates and disclose that instead of silently matching less.
 */
export interface SemanticCandidateProvider {
  /**
   * Compute the query embedding before any database snapshot is opened. The
   * provider may make a network request; it must not be called inside a
   * transaction.
   */
  prepare: (query: string) => Promise<number[] | null>
  /**
   * Resolve candidates against the caller's snapshot. The context database is
   * the transaction that will also execute the query.
   */
  candidates: (
    context: ServiceContext,
    query: string,
    vector: number[],
    limit: number,
  ) => Promise<{ ids: string[]; partial: boolean } | null>
}

export interface RunSemanticQueryOptions {
  context: ServiceContext
  query: ParsedSemanticQuery
  semantic?: SemanticCandidateProvider
  statementTimeoutMs?: number
  maxRows?: number
}

const MAX_CANDIDATES = 500
const LEXICAL_MAX = 100

/**
 * The single execution path for semantic queries. HTTP, saved views, SDK/CLI
 * clients and the conversation all call this function, so a search requirement always
 * becomes a real candidate filter and every surface reports the same scope,
 * warnings and completeness.
 */
export async function runSemanticQuery(options: RunSemanticQueryOptions): Promise<QueryResult> {
  const { context, query } = options
  let preparedVector: number[] | null = null
  let prepareWarning: QueryWarning | undefined
  if (query.search && query.search.mode !== 'lexical' && options.semantic) {
    try {
      preparedVector = await options.semantic.prepare(query.search.query)
    } catch (error) {
      prepareWarning = {
        code: 'SEMANTIC_UNAVAILABLE',
        message: `Semantic candidate discovery failed; lexical candidates were used instead: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }
    }
  }

  return withReadSnapshot(
    context.db,
    { ...(options.statementTimeoutMs ? { statementTimeoutMs: options.statementTimeoutMs } : {}) },
    async (tx) => {
      const snapshotContext: ServiceContext = { ...context, db: tx }
      let searchEntityIds: string[] | undefined
      let searchPartial = false
      let searchWarning: QueryWarning | undefined = prepareWarning

      if (query.search) {
        const requested = Math.min(query.search.limit ?? Math.max(LEXICAL_MAX, 100), MAX_CANDIDATES)
        const lexicalLimit = Math.min(requested, LEXICAL_MAX)
        const lexical = await searchKnowledge(tx, {
          query: query.search.query,
          mode: 'lexical',
          kinds: ['entity'],
          limit: lexicalLimit,
        })
        const ids = new Set(
          lexical.hits.filter((hit) => hit.kind === 'entity').map((hit) => hit.id),
        )
        if (requested > lexicalLimit || lexical.metadata.truncated) searchPartial = true
        if (query.search.mode !== 'lexical') {
          let semantic: { ids: string[]; partial: boolean } | null = null
          if (options.semantic && preparedVector) {
            try {
              semantic = await options.semantic.candidates(
                snapshotContext,
                query.search.query,
                preparedVector,
                requested,
              )
            } catch (error) {
              searchWarning ??= {
                code: 'SEMANTIC_UNAVAILABLE',
                message: `Semantic candidate discovery failed; lexical candidates were used instead: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              }
              searchPartial = true
            }
          }
          if (semantic) {
            if (query.search.mode === 'semantic') ids.clear()
            for (const id of semantic.ids) ids.add(id)
            if (semantic.partial) searchPartial = true
          } else {
            searchWarning ??= {
              code: 'SEMANTIC_UNAVAILABLE',
              message:
                'Semantic candidate discovery is unavailable; lexical candidates were used instead, so semantic matches may be missing.',
            }
            searchPartial = true
          }
        }
        searchEntityIds = [...ids].slice(0, MAX_CANDIDATES)
        if (searchEntityIds.length >= MAX_CANDIDATES || ids.size > MAX_CANDIDATES) {
          searchPartial = true
        }
      }

      return executeQuerySnapshot(tx, {
        context: {
          db: tx,
          ownerEntityId: context.ownerEntityId,
          timezone: context.timezone,
          locale: context.locale,
          baseCurrency: context.baseCurrency,
        },
        query,
        ...(searchEntityIds ? { searchEntityIds } : {}),
        searchPartial,
        ...(searchWarning ? { searchWarning } : {}),
        ...(options.statementTimeoutMs ? { statementTimeoutMs: options.statementTimeoutMs } : {}),
        ...(options.maxRows ? { maxRows: options.maxRows } : {}),
      })
    },
  )
}
