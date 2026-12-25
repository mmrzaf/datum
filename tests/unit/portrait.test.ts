import type { PortraitLine } from '@datum/contracts'
import { describe, expect, it } from 'vitest'
import { readPortrait } from '../../packages/intelligence/src/portrait/refresh'

const AT = '2031-04-02T10:00:00.000Z'
const line = (id: string, text: string): PortraitLine => ({
  id,
  theme: 'mind',
  text,
  updatedAt: AT,
  evidence: [],
})
const notes = [
  { sourceRevisionId: 'note', at: new Date(AT), text: 'The move is done. I miss the old garden.' },
]
const current = [line('moving', 'You dread the move.'), line('choir', 'You doubt the choir.')]

describe('readPortrait', () => {
  it('ends only the line that is over, and keeps one that was merely not repeated', () => {
    const read = readPortrait(
      JSON.stringify({
        lines: [
          {
            theme: 'now',
            text: 'You miss the old garden.',
            evidence: [{ note: 1, quote: 'I miss the old garden' }],
          },
        ],
        over: [1],
      }),
      { notes, current, rejected: [] },
    )
    expect(read.lines.map((item) => [item.id, item.text])).toEqual([
      [null, 'You miss the old garden.'],
      ['choir', 'You doubt the choir.'],
    ])
  })

  it('leaves the portrait as it was when a line has no words of the owner to stand on', () => {
    const read = readPortrait(
      JSON.stringify({
        lines: [{ line: 2, theme: 'mind', text: 'You left the choir.', evidence: [] }],
      }),
      { notes, current, rejected: [] },
    )
    expect(read.dropped).toBe(1)
    expect(read.lines.map((item) => item.text)).toEqual([
      'You dread the move.',
      'You doubt the choir.',
    ])
  })
})
