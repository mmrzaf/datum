import { createHash, randomUUID } from 'node:crypto'
import { canonicalJson } from '@datum/contracts'

export function newId(): string {
  return randomUUID()
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function hashObject(value: unknown): string {
  return sha256(canonicalJson(value))
}

export function randomToken(bytes = 32): string {
  return createHash('sha256')
    .update(randomUUID())
    .update(randomUUID())
    .digest('base64url')
    .slice(0, Math.ceil((bytes * 4) / 3))
}
