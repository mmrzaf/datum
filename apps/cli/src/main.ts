#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import type { FoundationRequest } from '@datum/contracts'
import { DatumApiError, DatumClient } from '@datum/sdk'
import { runMcpServer } from './mcp'

const HELP = `Datum CLI

Usage:
  datum capture <text> [--no-interpret]
  datum capture --file <path>
  datum foundation <file> [--roster <path>] [--title <title>]
  datum search <query>
  datum query <json-or-file>
  datum inspect <object-id>
  datum status
  datum say <message>           Talk to Datum; what you tell it is kept
  datum export <file.zip>
  datum mcp                     Start a read-only MCP server on stdio

Environment:
  DATUM_URL    Base URL (default http://127.0.0.1:3000)
  DATUM_TOKEN  API token with read and/or propose capability
`

function client(): DatumClient {
  const token = process.env.DATUM_TOKEN
  if (!token) {
    console.error('DATUM_TOKEN is not set. Create a token in Datum → Settings → API tokens.')
    process.exit(1)
  }
  return new DatumClient({
    baseUrl: process.env.DATUM_URL ?? 'http://127.0.0.1:3000',
    token,
  })
}

/** A reply without the markers the web app turns into sources. */
function plain(text: string): string {
  return text.replace(/\s*\[\[[0-9a-f-]{36}\]\]/gi, '')
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      roster: { type: 'string' },
      title: { type: 'string' },
      'no-interpret': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || positionals.length === 0) {
    console.log(HELP)
    return
  }
  const [command, ...rest] = positionals
  const api = client()
  switch (command) {
    case 'capture': {
      const text = values.file ? await readFile(values.file, 'utf8') : rest.join(' ')
      if (!text.trim()) throw new Error('Capture text is empty')
      const result = await api.capture(
        {
          text,
          sourceKind: 'capture',
          interpret: !values['no-interpret'],
        },
        crypto.randomUUID(),
      )
      console.log(JSON.stringify(result, null, 2))
      return
    }
    case 'foundation': {
      const file = rest[0] ?? values.file
      if (!file) throw new Error('A Foundation narrative file is required')
      const text = await readFile(file, 'utf8')
      if (!text.trim()) throw new Error('The Foundation narrative is empty')
      const roster = values.roster
        ? (JSON.parse(await readFile(values.roster, 'utf8')) as FoundationRequest['roster'])
        : undefined
      const result = await api.startFoundation(
        {
          text,
          ...(values.title ? { title: values.title } : {}),
          ...(roster ? { roster } : {}),
        },
        crypto.randomUUID(),
      )
      console.log(JSON.stringify(result, null, 2))
      return
    }
    case 'mcp': {
      await runMcpServer(api)
      return
    }
    case 'search': {
      const result = await api.search({
        query: rest.join(' '),
        mode: 'hybrid',
        limit: 20,
      })
      for (const hit of result.hits) {
        console.log(`${hit.kind}\t${hit.id}\t${hit.label}`)
        if (hit.snippet) console.log(`\t${hit.snippet.replace(/<[^>]+>/g, '')}`)
      }
      if (result.warnings.length) {
        for (const warning of result.warnings) console.error(`warning: ${warning.message}`)
      }
      return
    }
    case 'query': {
      const input = rest.join(' ')
      const raw = input.startsWith('{') ? input : await readFile(input, 'utf8')
      const result = await api.query(JSON.parse(raw))
      console.log(JSON.stringify(result, null, 2))
      return
    }
    case 'inspect': {
      const id = rest[0]
      if (!id) throw new Error('Object ID is required')
      const detail = await api.object(id)
      console.log(JSON.stringify(detail, null, 2))
      return
    }
    case 'status': {
      console.log(JSON.stringify(await api.status(), null, 2))
      return
    }
    case 'say': {
      const text = rest.join(' ')
      if (!text) throw new Error('Say something')
      await api.say(
        { text },
        {
          onEvent(event) {
            if (event.type === 'looking') console.error(`${event.label}…`)
            else if (event.type === 'reply') {
              if (event.message?.text) console.log(plain(event.message.text))
              if (event.message?.error) console.error(event.message.error)
              if (!event.message) console.error('Saved. No model is set up to answer.')
            }
          },
        },
      )
      return
    }
    case 'export': {
      const file = rest[0] ?? `datum-export-${new Date().toISOString().slice(0, 10)}.zip`
      const blob = await api.exportData()
      await writeFile(file, new Uint8Array(await blob.arrayBuffer()))
      console.log(`Wrote ${file}`)
      return
    }
    default:
      console.error(`Unknown command: ${command}\n`)
      console.log(HELP)
      process.exitCode = 1
  }
}

main().catch((error) => {
  if (error instanceof DatumApiError) {
    console.error(`${error.code}: ${error.message}`)
  } else {
    console.error(error instanceof Error ? error.message : String(error))
  }
  process.exit(1)
})
