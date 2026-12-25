import {
  buildOwnerDossier,
  getObjectDetail,
  resolveEntityCandidates,
  runSemanticQuery,
  type ServiceContext,
} from '@datum/application'
import {
  type QueryResult,
  semanticQueryJsonSchema,
  semanticQuerySchema,
  todayIsoDate,
} from '@datum/contracts'
import { loadCatalog } from '@datum/database'
import { foldLabel } from '@datum/kernel'
import { z } from 'zod'
import { hybridSearch, semanticCandidateProvider } from '../embeddings'
import type { AiProvider, ToolDefinition } from '../provider'
import { dueLines } from './briefing'
import { compactJson, summaryFor } from './compact'
import { type GraphToolResult, pathTool, traverseTool } from './graph'

export const QUERY_TOOL_SCHEMA = (() => {
  const schema = semanticQueryJsonSchema()
  return {
    ...schema,
    description:
      'A versioned semantic query. Patterns bind entities and relations; a role matches the owner ({"kind":"me"}), an object or a variable, and a variable named only in a role is whoever takes part; every pattern must be linked to the others; where filters properties; select projects objects, labels, types, roles, property values and the period a connection held; aggregates compute exact counts and numeric summaries; scope selects valid time, knowledge cutoff, assertion status, modality and polarity.',
    examples: [
      {
        version: 1,
        patterns: [
          { kind: 'entity', bind: 'person', types: ['core.person'], includeSubtypes: true },
          {
            kind: 'relation',
            bind: 'job',
            type: 'core.employment',
            roles: { employee: { kind: 'var', name: 'person' } },
          },
        ],
        select: [
          { kind: 'object', term: { kind: 'var', name: 'person' }, as: 'person' },
          { kind: 'label', term: { kind: 'var', name: 'person' }, as: 'name' },
          {
            kind: 'role',
            relation: { kind: 'var', name: 'job' },
            role: 'employer',
            as: 'employer',
          },
        ],
        orderBy: [{ by: 'name', direction: 'asc' }],
        limit: 50,
      },
      {
        version: 1,
        patterns: [
          {
            kind: 'relation',
            bind: 'job',
            type: 'core.employment',
            roles: { employee: { kind: 'me' }, employer: { kind: 'var', name: 'employer' } },
          },
        ],
        select: [
          { kind: 'label', term: { kind: 'var', name: 'employer' }, as: 'employer' },
          { kind: 'period', relation: { kind: 'var', name: 'job' }, as: 'period' },
        ],
        scope: { validFrom: '1900-01-01' },
      },
      {
        version: 1,
        patterns: [
          {
            kind: 'relation',
            bind: 'debt',
            type: 'core.obligation',
            roles: { debtor: { kind: 'me' }, creditor: { kind: 'var', name: 'creditor' } },
          },
        ],
        select: [
          { kind: 'object', term: { kind: 'var', name: 'debt' }, as: 'debt' },
          { kind: 'label', term: { kind: 'var', name: 'creditor' }, as: 'owed_to' },
          {
            kind: 'property',
            subject: { kind: 'var', name: 'debt' },
            property: 'core.amount',
            aggregate: 'collect',
            as: 'amounts',
          },
        ],
        limit: 100,
      },
    ],
  }
})()

/** Reading only: what a reply can look up. */
export const LOOKUP_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'agenda',
      description:
        'Every open task, promise and amount of money due between two dates, said the way it stands: who promised, who pays whom, how much. Use it for anything about dates outside the briefing, or before adding anything up.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'YYYY-MM-DD; leave out for everything overdue too' },
          until: { type: 'string', description: 'YYYY-MM-DD' },
        },
        required: ['until'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ontology_search',
      description:
        'Discover entity types, relation types and properties by meaning, label or alias. Use this before writing a semantic query for an unfamiliar domain.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What you are looking for, in natural language' },
          limit: { type: 'integer', minimum: 1, maximum: 30 },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ontology_describe',
      description:
        'Return the exact roles, accepted types, properties and value kinds for definition keys.',
      parameters: {
        type: 'object',
        properties: {
          keys: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
        },
        required: ['keys'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_resolve',
      description:
        'Find identity candidates for a name. Returns candidates with IDs, labels, types and match scores. Ambiguous results stay ambiguous.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 20 },
        },
        required: ['name'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_search',
      description:
        'Hybrid lexical and semantic discovery across captures, entities and definitions. Use for open-ended discovery; use knowledge_query for exact filters and totals.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 40 },
          kinds: {
            type: 'array',
            items: { type: 'string', enum: ['entity', 'source', 'definition'] },
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_query',
      description:
        'Execute a versioned semantic query AST. Use for exact filters, joins, typed comparisons, temporal scope, counts and aggregates. A search requirement is resolved into real candidates and the result states its completeness. By default it reads what the owner holds and what is valid today: set scope.perspective to "everyone" for what other people told the owner, and scope.validFrom to a date long ago (without validTo) for everything that ever held, ended or not.',
      parameters: {
        type: 'object',
        properties: {
          query: QUERY_TOOL_SCHEMA,
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_dossier',
      description:
        'Read the owner’s bounded whole-knowledge dossier: identity, people, organizations, projects, relations, accepted facts, recent sources and completed Foundation narratives. Use it for broad questions about the owner or their world before issuing many narrow searches. The dossier is a context extract, not the complete database; state its limits when using it.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_inspect',
      description:
        'Inspect one object: its identity, claims, relations, evidence excerpts and history summary. Use only after you have a stable object ID.',
      parameters: {
        type: 'object',
        properties: {
          objectId: { type: 'string' },
        },
        required: ['objectId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_traverse',
      description:
        'Bounded role-aware graph traversal from an object. Returns an overview (the people, how often the owner writes about each and how each stands to the owner when a relation between them is stated; the most important items; the groups that hang together, named after a setting all their people share or else after the people; the settings two or more people share; what bridges them; what is tied to nothing but the owner) followed by the entities, relation hubs, edges, limits, incomplete roles and truncation. Groups and importance are structural, computed without the owner: a group sharing a setting is not evidence of friendship, collaboration or causality.',
      parameters: {
        type: 'object',
        properties: {
          objectId: { type: 'string' },
          depth: { type: 'integer', minimum: 1, maximum: 3 },
          relationTypes: { type: 'array', items: { type: 'string' } },
          past: {
            type: 'boolean',
            description:
              'Also connections that have ended. Without it only what holds today is shown; use it for anything about before, earlier or the history of something.',
          },
        },
        required: ['objectId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'knowledge_path',
      description:
        'How two items are connected: the shortest chain of relations between them, each step with its relation. Use it for "how do I know X", "what links A and B". Chains avoid going through the owner when another exists; if the only link is the owner the result says so, and that explains little.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Object ID' },
          to: { type: 'string', description: 'Object ID' },
          depth: { type: 'integer', minimum: 1, maximum: 4 },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
    },
  },
]

export function withContent(result: GraphToolResult): ToolOutcome {
  return {
    content: compactJson(result.payload),
    objectIds: result.objectIds,
    summary: result.summary,
  }
}

export interface ToolOutcome {
  content: string
  objectIds: string[]
  summary: string
  change?: string
  changeObjectId?: string
}

export function numberArg(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(Math.trunc(parsed), min), max)
}

export function compactQueryResult(result: QueryResult): string {
  return compactJson({
    data: result.data,
    metadata: result.metadata,
    objects: result.objects,
    warnings: result.warnings,
    evidence: result.evidence.map((item) => ({
      assertionId: item.assertionId,
      assertionRevisionId: item.assertionRevisionId,
      subjectId: item.subjectId,
      definitionKey: item.definitionKey,
      sourceId: item.sourceId,
      sourceTitle: item.sourceTitle,
      excerpt: item.excerpt,
      relation: item.relation,
    })),
  })
}

/** What went wrong in words the model can act on. */
function queryAdvice(error: unknown): string {
  if (error instanceof z.ZodError) return `The query is not valid:\n${z.prettifyError(error)}`
  const message = error instanceof Error ? error.message : String(error)
  return (error as { code?: string }).code === 'DEFINITION_NOT_FOUND'
    ? `${message}. Find the right key with ontology_search; when a connection began or ended is its "period", not a property.`
    : message
}

/** The owner can hold a hundred connections; most items far fewer. */
const INSPECT_RELATIONS = 80

export async function executeTool(
  context: ServiceContext,
  provider: AiProvider,
  name: string,
  rawArguments: string,
  now: Date = new Date(),
): Promise<ToolOutcome> {
  let args: Record<string, unknown>
  try {
    const parsed = JSON.parse(rawArguments || '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Arguments must be a JSON object')
    }
    args = parsed as Record<string, unknown>
  } catch (error) {
    const message = `Arguments were not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    return {
      content: JSON.stringify({ error: message }),
      objectIds: [],
      summary: message,
    }
  }
  const catalog = await loadCatalog(context.db)
  switch (name) {
    case 'agenda': {
      const day = /^\d{4}-\d{2}-\d{2}$/
      const until = String(args.until ?? '')
      const from = String(args.from ?? '')
      if (!day.test(until)) {
        const message = 'until must be a date like 2026-01-31'
        return { content: JSON.stringify({ error: message }), objectIds: [], summary: message }
      }
      const due = await dueLines(context, todayIsoDate(context.timezone, now), {
        until,
        ...(day.test(from) ? { from } : {}),
      })
      return {
        content: JSON.stringify({ due: due.dated, open_with_no_date: due.undated }),
        objectIds: due.objectIds,
        summary: `${due.dated.length} due`,
      }
    }
    case 'ontology_search': {
      const query = String(args.query ?? '').trim()
      if (!query) {
        return {
          content: JSON.stringify({ error: 'A search query is required' }),
          objectIds: [],
          summary: 'A search query is required',
        }
      }
      const limit = numberArg(args.limit, 8, 1, 30)
      const folded = foldLabel(query)
      const scored = catalog.entries
        .map((entry) => {
          const haystack = foldLabel(
            [entry.key, entry.label, entry.description, ...entry.aliases].join(' '),
          )
          let score = 0
          for (const token of folded.split(/\s+/)) {
            if (token.length >= 3 && haystack.includes(token)) score += token.length
          }
          if (foldLabel(entry.label).includes(folded) || folded.includes(foldLabel(entry.label))) {
            score += 50
          }
          return { entry, score }
        })
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
      const payload = scored.map(({ entry }) => ({
        key: entry.key,
        kind: entry.kind,
        label: entry.label,
        description: entry.description,
        aliases: entry.aliases,
      }))
      return {
        content: compactJson(payload),
        objectIds: scored.map((item) => item.entry.id),
        summary: `${payload.length} ontology definition(s)`,
      }
    }
    case 'ontology_describe': {
      const keys = Array.isArray(args.keys) ? args.keys.slice(0, 20).map(String) : []
      const entries = keys
        .map((key) => catalog.byKey.get(key))
        .filter((entry): entry is NonNullable<typeof entry> => !!entry)
      const described = entries.map((entry) => {
        const body = entry.body as Record<string, unknown>
        const roles =
          entry.kind === 'relation_type'
            ? Object.entries((body.roles as Record<string, unknown>) ?? {}).map(
                ([roleKey, role]) => {
                  const roleBody = role as {
                    label?: string
                    cardinality?: string
                    accepts?: string[]
                    acceptsKinds?: string[]
                    acceptsValueKinds?: string[]
                  }
                  return {
                    role: roleKey,
                    label: roleBody.label,
                    cardinality: roleBody.cardinality,
                    accepts:
                      roleBody.accepts ?? roleBody.acceptsKinds ?? roleBody.acceptsValueKinds,
                  }
                },
              )
            : []
        return {
          key: entry.key,
          id: entry.id,
          kind: entry.kind,
          label: entry.label,
          description: entry.description,
          status: entry.status,
          roles,
          body,
        }
      })
      return {
        content: compactJson(described),
        objectIds: entries.map((entry) => entry.id),
        summary: `${described.length} ontology definition(s) described`,
      }
    }
    case 'knowledge_resolve': {
      const nameValue = String(args.name ?? '').trim()
      if (!nameValue) {
        return {
          content: JSON.stringify({ error: 'A name is required' }),
          objectIds: [],
          summary: 'A name is required',
        }
      }
      const candidates = await resolveEntityCandidates(
        context.db,
        nameValue,
        numberArg(args.limit, 10, 1, 20),
      )
      return {
        content: compactJson(candidates),
        objectIds: candidates.map((candidate) => candidate.entityId),
        summary: `${candidates.length} identity candidate(s)`,
      }
    }
    case 'knowledge_search': {
      const searchQuery = String(args.query ?? '').trim()
      if (!searchQuery) {
        return {
          content: JSON.stringify({ error: 'A search query is required' }),
          objectIds: [],
          summary: 'A search query is required',
        }
      }
      const result = await hybridSearch(context, provider, {
        query: searchQuery,
        limit: numberArg(args.limit, 20, 1, 40),
        ...(Array.isArray(args.kinds)
          ? { kinds: args.kinds.map(String) as Array<'entity' | 'source' | 'definition'> }
          : {}),
      })
      const payload = {
        hits: result.hits.map((hit) => ({
          id: hit.id,
          kind: hit.kind,
          label: hit.label,
          typeKeys: hit.typeKeys,
          snippet: hit.snippet,
          semantic: hit.semantic,
        })),
        metadata: result.metadata,
        warnings: result.warnings,
      }
      return {
        content: compactJson(payload),
        objectIds: result.hits.map((hit) => hit.id),
        summary: summaryFor(payload),
      }
    }
    case 'knowledge_query': {
      try {
        const parsed = semanticQuerySchema.parse(args.query)
        const result = await runSemanticQuery({
          context,
          query: parsed,
          semantic: semanticCandidateProvider(context, provider),
        })
        return {
          content: compactQueryResult(result),
          objectIds: [
            ...Object.keys(result.objects),
            ...result.evidence.map((item) => item.assertionId),
          ],
          summary: `${result.metadata.returned} row(s), ${result.metadata.completeness} completeness`,
        }
      } catch (error) {
        const message = queryAdvice(error)
        return {
          content: JSON.stringify({ error: message }),
          objectIds: [],
          summary: message,
        }
      }
    }
    case 'knowledge_dossier': {
      const dossier = await buildOwnerDossier(context)
      return {
        content: dossier.markdown,
        objectIds: [],
        summary: `${dossier.counts.entities} things, ${dossier.counts.relations} connections, ${dossier.counts.claims} facts, ${dossier.counts.sources} sources`,
      }
    }
    case 'knowledge_inspect': {
      const objectId = z.uuid().safeParse(args.objectId)
      if (!objectId.success) {
        return {
          content: JSON.stringify({ error: 'A valid object ID is required' }),
          objectIds: [],
          summary: 'A valid object ID is required',
        }
      }
      const detail = await getObjectDetail(context, objectId.data)
      if (!detail) {
        return {
          content: JSON.stringify({ error: 'Object not found' }),
          objectIds: [],
          summary: 'Object not found',
        }
      }
      const payload = {
        object: detail.object,
        entity: detail.entity,
        relation: detail.relation
          ? {
              typeKey: detail.relation.typeKey,
              roles: detail.relation.roles.map((role) => ({
                role: role.roleLabel,
                display: role.display,
                objectId: role.object?.id,
              })),
            }
          : undefined,
        properties: detail.properties.slice(0, 40).map((claim) => ({
          property: claim.propertyLabel,
          value: claim.display,
          status: claim.status,
          basis: claim.basis,
          validity: claim.validity,
          ...(claim.assertedBy ? { saidBy: claim.assertedBy.label } : {}),
          evidenceCount: claim.evidenceCount,
        })),
        // Each connection with its period and, when it is not the owner's, whose word it is: two
        // stints at one place are two entries, and one that has ended carries its end.
        relations: detail.relations.slice(0, INSPECT_RELATIONS).map((relation) => ({
          id: relation.relationId,
          type: relation.typeLabel,
          roles: relation.roles.map((role) => ({ role: role.roleLabel, display: role.display })),
          validity: relation.validity,
          status: relation.status,
          modality: relation.modality,
          ...(relation.assertedBy ? { saidBy: relation.assertedBy } : {}),
        })),
        // Said outright when the list is cut, so a missing period is never read as none.
        ...(detail.relations.length > INSPECT_RELATIONS
          ? {
              relationsLeftOut: `${detail.relations.length - INSPECT_RELATIONS} more; use knowledge_query for a kind of connection`,
            }
          : {}),
        assertions: detail.assertions.slice(0, 30).map((assertion) => ({
          id: assertion.id,
          summary: assertion.summary,
          basis: assertion.basis,
          status: assertion.status,
          modality: assertion.modality,
          validity: assertion.validity,
          evidenceCount: assertion.evidenceCount,
        })),
        evidence: detail.evidence.slice(0, 15).map((item) => ({
          sourceId: item.sourceId,
          source: item.sourceTitle,
          excerpt: item.excerpt,
        })),
        history: detail.history.slice(0, 10).map((entry) => ({
          at: entry.at,
          summary: entry.summary,
        })),
      }
      return {
        content: compactJson(payload),
        objectIds: [detail.object.id],
        summary: `${detail.object.label}: ${detail.properties.length} propert${detail.properties.length === 1 ? 'y' : 'ies'}, ${detail.relations.length} relation(s)`,
      }
    }
    case 'knowledge_traverse':
      return withContent(await traverseTool(context, args))
    case 'knowledge_path':
      return withContent(await pathTool(context, args))
    default:
      return {
        content: JSON.stringify({ error: `Unknown tool ${name}` }),
        objectIds: [],
        summary: `Unknown tool ${name}`,
      }
  }
}
