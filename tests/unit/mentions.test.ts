import { describe, expect, it } from 'vitest'
import { findMentions } from '../../packages/intelligence/src/conversation/mentions'

const person = (id: string, label: string, retrieved = true) => ({ id, label, retrieved })

describe('mentions in an answer', () => {
  it('links names with their accents, once each, at the first mention', () => {
    const text = 'Tomás Silva sent it. Later Tomás Silva called.'
    const found = findMentions(text, [person('t', 'Tomás Silva')])
    expect(found).toEqual([{ id: 't', start: 0, end: 11 }])
  })

  it('prefers the longest name where two overlap', () => {
    const text = 'Ask Northwind Studio Lisbon about it.'
    const found = findMentions(text, [person('s', 'Northwind Studio'), person('n', 'Northwind')])
    expect(found.map((item) => item.id)).toEqual(['s'])
  })

  it('does not link inside longer words', () => {
    expect(findMentions('The Kilnsmith visited.', [person('k', 'Kiln')])).toEqual([])
  })

  it('leaves a name alone when two different items share it and neither was looked up', () => {
    const text = 'Priya was there.'
    const found = findMentions(text, [person('a', 'Priya', false), person('b', 'Priya', false)])
    expect(found).toEqual([])
  })

  it('links a shared name to the one that was looked up', () => {
    const found = findMentions('Priya was there.', [
      person('a', 'Priya', true),
      person('b', 'Priya', false),
    ])
    expect(found.map((item) => item.id)).toEqual(['a'])
  })

  it('ignores very short labels', () => {
    expect(findMentions('Al went home.', [person('a', 'Al')])).toEqual([])
  })
})
