import { describe, expect, it } from 'vitest'
import { loadConfig, parseAiHeaders } from '../../apps/server/src/config.js'

describe('AI configuration', () => {
  it('parses an empty header map', () => {
    expect(parseAiHeaders('')).toEqual({})
    expect(parseAiHeaders('  ')).toEqual({})
    expect(parseAiHeaders('{}')).toEqual({})
  })

  it('parses custom request headers', () => {
    expect(parseAiHeaders('{"x-opencode-session":"datum","x-gateway-tenant":"me"}')).toEqual({
      'x-opencode-session': 'datum',
      'x-gateway-tenant': 'me',
    })
  })

  it('rejects headers that are not a string map', () => {
    expect(() => parseAiHeaders('not json')).toThrow('Invalid DATUM_AI_HEADERS')
    expect(() => parseAiHeaders('["x"]')).toThrow('Invalid DATUM_AI_HEADERS')
    expect(() => parseAiHeaders('null')).toThrow('Invalid DATUM_AI_HEADERS')
    expect(() => parseAiHeaders('{"x-count":2}')).toThrow('Invalid DATUM_AI_HEADERS')
  })

  it('loads headers into the application config', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://datum:password@127.0.0.1:5432/datum',
      APP_ORIGIN: 'http://127.0.0.1:3000',
      DATUM_AI_PROVIDER: 'openai',
      DATUM_AI_BASE_URL: 'https://opencode.ai/inference/go/openai/v1',
      DATUM_AI_MODEL: 'deepseek-v4.1-flash',
      DATUM_AI_API_KEY: 'test-key',
      DATUM_AI_HEADERS: '{"x-opencode-session":"datum"}',
    })
    expect(config.ai).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      model: 'deepseek-v4.1-flash',
      apiKey: 'test-key',
      headers: { 'x-opencode-session': 'datum' },
    })
  })
})
