import { normalizeUnit } from '@datum/contracts'

/**
 * A deliberately small unit registry. It protects comparisons without pretending
 * to be a complete scientific unit system. Unknown units are only comparable to
 * themselves. Compatible-but-different units are rejected at claim validation;
 * no silent magnitude conversion is performed.
 */
const UNIT_DIMENSIONS: Record<string, { dimension: string }> = {
  kg: { dimension: 'mass' },
  g: { dimension: 'mass' },
  mg: { dimension: 'mass' },
  t: { dimension: 'mass' },
  km: { dimension: 'length' },
  m: { dimension: 'length' },
  cm: { dimension: 'length' },
  mm: { dimension: 'length' },
  second: { dimension: 'time' },
  minute: { dimension: 'time' },
  hour: { dimension: 'time' },
  day: { dimension: 'time' },
  week: { dimension: 'time' },
  byte: { dimension: 'data' },
  kb: { dimension: 'data' },
  mb: { dimension: 'data' },
  gb: { dimension: 'data' },
  tb: { dimension: 'data' },
  item: { dimension: 'count' },
  unit: { dimension: 'count' },
  piece: { dimension: 'count' },
  person: { dimension: 'count' },
}

export function unitsCompatible(a: string, b: string): boolean {
  const left = UNIT_DIMENSIONS[normalizeUnit(a)]
  const right = UNIT_DIMENSIONS[normalizeUnit(b)]
  if (!left || !right) return normalizeUnit(a) === normalizeUnit(b)
  return left.dimension === right.dimension
}
