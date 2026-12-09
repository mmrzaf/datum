import type * as React from 'react'
import type { Category } from './graph-model'

/** Kinds differ by shape as well as colour, so they stay apart without relying on colour alone. */
export function Shape({
  category,
  r,
  fill,
  stroke,
  strokeWidth,
}: {
  category: Category
  r: number
  fill: string
  stroke: string
  strokeWidth: number
}): React.ReactElement {
  const common = { fill, stroke, strokeWidth, vectorEffect: 'non-scaling-stroke' as const }
  if (category === 'places') {
    return (
      <rect x={-r * 0.9} y={-r * 0.9} width={r * 1.8} height={r * 1.8} rx={r * 0.28} {...common} />
    )
  }
  if (category === 'projects') {
    const points = Array.from({ length: 6 }, (_, i) => {
      const angle = (Math.PI / 3) * i - Math.PI / 2
      return `${Math.cos(angle) * r * 1.1},${Math.sin(angle) * r * 1.1}`
    }).join(' ')
    return <polygon points={points} strokeLinejoin="round" {...common} />
  }
  if (category === 'events') {
    const h = r * 1.15
    return (
      <polygon
        points={`0,${-h} ${h * 0.95},${h * 0.7} ${-h * 0.95},${h * 0.7}`}
        strokeLinejoin="round"
        {...common}
      />
    )
  }
  return <circle r={r} {...common} />
}
