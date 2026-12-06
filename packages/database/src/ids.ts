import { createHash } from 'node:crypto'

const DATUM_NAMESPACE = 'a3f1c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

function namespaceBytes(namespace: string): Buffer {
  return Buffer.from(namespace.replace(/-/g, ''), 'hex')
}

/** RFC 4122 version 5 UUID. Used for stable seed identities. */
export function uuidv5(name: string, namespace: string = DATUM_NAMESPACE): string {
  const hash = createHash('sha1').update(namespaceBytes(namespace)).update(name, 'utf8').digest()
  const bytes = Buffer.from(hash.subarray(0, 16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
