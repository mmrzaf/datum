import path from 'node:path'
import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  APP_ORIGIN: z.url(),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATUM_TIMEZONE: z.string().default('UTC'),
  DATUM_LOCALE: z.string().default('en'),
  DATUM_CURRENCY: z.string().length(3).default('USD'),
  ARTIFACT_ROOT: z.string().default('./data/artifacts'),
  DATUM_AI_PROVIDER: z.enum(['none', 'openai']).default('none'),
  DATUM_AI_BASE_URL: z.url().default('http://127.0.0.1:11434/v1'),
  DATUM_AI_MODEL: z.string().default(''),
  DATUM_AI_API_KEY: z.string().default(''),
  DATUM_AI_HEADERS: z.string().default('{}'),
  DATUM_EMBEDDING_MODEL: z.string().default(''),
  DATUM_AI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(300_000),
  DATUM_EXTRACTION_TEMPERATURE: z.coerce.number().min(0).max(1).default(0.1),
  DATUM_CONVERSATION_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(8),
  DATUM_MAX_REQUEST_BYTES: z.coerce.number().int().min(1_024).default(8_388_608),
  DATUM_QUERY_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(15_000),
  DATUM_QUERY_MAX_ROWS: z.coerce.number().int().min(1).max(1_000).default(500),
  DATUM_GRAPH_MAX_NODES: z.coerce.number().int().min(1).max(500).default(150),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  TRUST_PROXY: z.string().optional(),
  AUTO_MIGRATE: z.enum(['true', 'false']).default('false'),
  APP_VERSION: z.string().default('1.5.0'),
})

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production'
  databaseUrl: string
  appOrigin: string
  host: string
  port: number
  timezone: string
  locale: string
  baseCurrency: string
  artifactRoot: string
  ai: {
    provider: 'none' | 'openai'
    baseUrl: string
    location: 'local' | 'network' | 'unknown'
    model: string
    apiKey: string
    headers: Record<string, string>
    embeddingModel: string
    timeoutMs: number
    extractionTemperature: number
    conversationMaxSteps: number
  }
  maxRequestBytes: number
  queryTimeoutMs: number
  queryMaxRows: number
  graphMaxNodes: number
  logLevel: string
  cookieSecure: boolean
  trustProxy: boolean | string
  autoMigrate: boolean
  version: string
  webDist: string
}

interface AiHeaderMap {
  [name: string]: string
}

export function parseAiHeaders(raw: string): AiHeaderMap {
  if (!raw.trim()) return {}
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error(
      'Invalid DATUM_AI_HEADERS: must be a JSON object of header names to string values',
    )
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(
      'Invalid DATUM_AI_HEADERS: must be a JSON object of header names to string values',
    )
  }
  const headers: AiHeaderMap = {}
  for (const [name, headerValue] of Object.entries(value)) {
    if (!name.trim() || typeof headerValue !== 'string') {
      throw new Error(
        'Invalid DATUM_AI_HEADERS: must be a JSON object of header names to string values',
      )
    }
    headers[name] = headerValue
  }
  return headers
}

/**
 * Classify the configured inference endpoint by where the request goes. Only a
 * loopback endpoint (or the Docker host alias for the same machine) supports a
 * claim that captured text stays on this device. A remote endpoint may be
 * personally operated, but Datum cannot infer that from its hostname.
 */
export function inferenceLocation(baseUrl: string): 'local' | 'network' | 'unknown' {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host === 'host.docker.internal'
    ) {
      return 'local'
    }
    return 'network'
  } catch {
    return 'unknown'
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('\n')
    throw new Error(`Invalid configuration:\n${details}`)
  }
  const value = parsed.data
  try {
    new Intl.DateTimeFormat('en', { timeZone: value.DATUM_TIMEZONE })
  } catch {
    throw new Error(`Invalid DATUM_TIMEZONE: ${value.DATUM_TIMEZONE}`)
  }
  const appOrigin = value.APP_ORIGIN.replace(/\/+$/, '')
  return {
    nodeEnv: value.NODE_ENV,
    databaseUrl: value.DATABASE_URL,
    appOrigin,
    host: value.HOST,
    port: value.PORT,
    timezone: value.DATUM_TIMEZONE,
    locale: value.DATUM_LOCALE,
    baseCurrency: value.DATUM_CURRENCY.toUpperCase(),
    artifactRoot: path.resolve(value.ARTIFACT_ROOT),
    ai: {
      provider: value.DATUM_AI_PROVIDER,
      baseUrl: value.DATUM_AI_BASE_URL.replace(/\/+$/, ''),
      location: inferenceLocation(value.DATUM_AI_BASE_URL),
      model: value.DATUM_AI_MODEL,
      apiKey: value.DATUM_AI_API_KEY,
      headers: parseAiHeaders(value.DATUM_AI_HEADERS),
      embeddingModel: value.DATUM_EMBEDDING_MODEL,
      timeoutMs: value.DATUM_AI_TIMEOUT_MS,
      extractionTemperature: value.DATUM_EXTRACTION_TEMPERATURE,
      conversationMaxSteps: value.DATUM_CONVERSATION_MAX_STEPS,
    },
    maxRequestBytes: value.DATUM_MAX_REQUEST_BYTES,
    queryTimeoutMs: value.DATUM_QUERY_TIMEOUT_MS,
    queryMaxRows: value.DATUM_QUERY_MAX_ROWS,
    graphMaxNodes: value.DATUM_GRAPH_MAX_NODES,
    logLevel: value.LOG_LEVEL,
    cookieSecure: value.COOKIE_SECURE
      ? value.COOKIE_SECURE === 'true'
      : appOrigin.startsWith('https://'),
    trustProxy:
      !value.TRUST_PROXY || value.TRUST_PROXY === 'false'
        ? false
        : value.TRUST_PROXY === 'true'
          ? '127.0.0.1'
          : value.TRUST_PROXY,
    autoMigrate: value.AUTO_MIGRATE === 'true',
    version: value.APP_VERSION,
    webDist: process.env.WEB_DIST
      ? path.resolve(process.env.WEB_DIST)
      : path.resolve(process.cwd(), 'apps/web/dist'),
  }
}
