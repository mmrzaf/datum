import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../..')

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file && existsSync(join(root, file)))
    .filter((file) => !file.endsWith('pnpm-lock.yaml'))
    .filter((file) => !/\.(png|jpe?g|gif|ico|woff2?|pdf)$/i.test(file))
}

function read(file: string): string {
  return readFileSync(join(root, file), 'utf8')
}

/**
 * The repository is generic software. These checks keep the owner's identity,
 * machine and secrets out of tracked files. The owner-specific terms are
 * supplied at run time from a file that is never tracked, so this test does
 * not itself contain them.
 */
describe('repository privacy', () => {
  const files = trackedFiles()

  it('tracks no environment files other than the example', () => {
    const tracked = files.filter((file) => /(^|\/)\.env(\.|$)/.test(file))
    expect(tracked.filter((file) => file !== '.env.example')).toEqual([])
  })

  it('tracks no local data, backups or build output', () => {
    const tracked = files.filter((file) =>
      /(^|\/)(data|backups|tmp|dist|test-results|playwright-report)\//.test(file),
    )
    expect(tracked).toEqual([])
  })

  it('contains no machine-specific absolute paths', () => {
    const pattern = /\/(home|Users)\/[a-z][\w.-]*\//i
    const hits = files.filter((file) => pattern.test(read(file)))
    expect(hits).toEqual([])
  })

  it('contains no private keys or bearer tokens', () => {
    const pattern =
      /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bghp_[A-Za-z0-9]{20,}|\bsk-[A-Za-z0-9]{20,}/
    const hits = files.filter((file) => pattern.test(read(file)))
    expect(hits).toEqual([])
  })

  it('contains none of the terms listed in the private terms file', () => {
    const termsFile =
      process.env.DATUM_PRIVATE_TERMS_FILE ?? join(homedir(), '.config/datum/private-terms.txt')
    if (!existsSync(termsFile)) return
    const terms = readFileSync(termsFile, 'utf8')
      .split('\n')
      .map((line) => line.trim().toLowerCase())
      .filter((line) => line && !line.startsWith('#'))
    const hits: string[] = []
    for (const file of files) {
      const text = `${file}\n${read(file)}`.toLowerCase()
      for (const term of terms) if (text.includes(term)) hits.push(`${file}: ${term}`)
    }
    expect(hits).toEqual([])
  })
})
