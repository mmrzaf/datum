import { asksAbout, closestPassage, specificsOf } from '@datum/intelligence'
import { describe, expect, it } from 'vitest'

describe('what a paraphrase may not add', () => {
  it('finds the names and numbers in a description, not its ordinary words', () => {
    expect(specificsOf('Send the plans to Ondine by the 14th, about €250.')).toEqual([
      'Ondine',
      '14th',
      '250',
    ])
    expect(specificsOf('Repair the roof of the shed')).toEqual([])
    expect(specificsOf("Look at Ondine's drawings")).toEqual(['Ondine'])
  })
})

describe('the part of a long note that bears on what was said', () => {
  it('shows the stretch that shares its words, not the beginning', () => {
    const filler = 'Nothing much happened and the rain kept on. '.repeat(60)
    const passage = closestPassage(`${filler}The telescope needs a new mirror. ${filler}`, [
      'telescope',
      'mirror',
    ])
    expect(passage).toContain('The telescope needs a new mirror.')
    expect(passage.length).toBeLessThan(filler.length)
    expect(closestPassage('Short.', ['telescope'])).toBe('Short.')
  })
})

describe('whether a reply asks the open question', () => {
  const open = { question: 'Which harbour did you meet at?', candidates: ['Ostend', 'Bruges'] }

  it('counts it only when the reply asks about it, not when it asks something else', () => {
    expect(asksAbout('Lovely. Was that the harbour in Ostend?', open)).toBe(true)
    expect(asksAbout('The harbour sounds lovely. How are you feeling?', open)).toBe(false)
    expect(asksAbout('You met at the harbour.', open)).toBe(false)
  })
})
