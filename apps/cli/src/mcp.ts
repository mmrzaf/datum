import {
  graphRequestSchema,
  searchRequestSchema,
  semanticQuerySchema,
  timelineRequestSchema,
} from '@datum/contracts'
import type { DatumClient } from '@datum/sdk'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import pkg from '../package.json' with { type: 'json' }

function text(value: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

/**
 * Read-only MCP adapter over the same HTTP capabilities as every other client.
 * It intentionally has no capture, proposal, ontology or deletion tools.
 */
export async function runMcpServer(api: DatumClient): Promise<void> {
  const server = new McpServer(
    { name: 'datum', version: pkg.version },
    {
      instructions:
        'Datum is a private personal information system. These tools are read-only. Use search to find candidates, inspect to read one object, query for exact semantic questions, graph for connections and timeline for history. Report limits and warnings from the result instead of guessing.',
    },
  )

  server.registerTool(
    'datum_search',
    {
      title: 'Search Datum',
      description:
        'Search entities, original captures and ontology definitions. Returns identifiers, snippets and warnings.',
      inputSchema: searchRequestSchema,
    },
    async (input) => text(await api.search(input)),
  )

  server.registerTool(
    'datum_query',
    {
      title: 'Run a semantic query',
      description:
        'Execute the versioned Datum semantic query AST. Returns rows, metadata, objects, contributing evidence, lineage and warnings.',
      inputSchema: { query: semanticQuerySchema },
    },
    async ({ query }) => text(await api.query(query)),
  )

  server.registerTool(
    'datum_inspect',
    {
      title: 'Inspect an object',
      description:
        'Read one entity, relation, source or definition with its claims, connections, history and evidence.',
      inputSchema: { id: z.uuid() },
    },
    async ({ id }) => text(await api.object(id)),
  )

  server.registerTool(
    'datum_graph',
    {
      title: 'Explore connections',
      description:
        'Traverse role-aware relations from one or more objects. The response states truncation and scope limits.',
      inputSchema: graphRequestSchema,
    },
    async (input) => text(await api.graph(input)),
  )

  server.registerTool(
    'datum_timeline',
    {
      title: 'Read a timeline',
      description:
        'Read occurrence, validity, recorded or target time for a selection. Preserves unknown and approximate dates.',
      inputSchema: timelineRequestSchema,
    },
    async (input) => text(await api.timeline(input)),
  )

  server.registerTool(
    'datum_dossier',
    {
      title: 'Read the owner dossier',
      description:
        'Read the owner’s bounded whole-knowledge context: identity, people, organizations, projects, relations, accepted facts, recent sources and completed Foundation narratives. Use it for broad questions before many narrow queries. It is a bounded extract, not the complete database.',
      inputSchema: {},
    },
    async () => text(await api.ownerDossier()),
  )

  server.registerTool(
    'datum_status',
    {
      title: 'Datum status',
      description:
        'Database health, model availability and dataset counts. No content is returned.',
      inputSchema: {},
    },
    async () => text(await api.status()),
  )

  const transport = new StdioServerTransport()
  await server.connect(transport)
}
