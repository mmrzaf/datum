import { describe, expect, it } from 'vitest'
import { withoutFactNumbers } from '../../packages/intelligence/src/understand/hypotheses'

describe('a judged explanation as the owner reads it', () => {
  it('drops the fact numbers the judge was asked to cite', () => {
    expect(
      withoutFactNumbers('Lotte and Tomas were both at the birthday dinner (F1, F2), so likely.'),
    ).toBe('Lotte and Tomas were both at the birthday dinner, so likely.')
    expect(withoutFactNumbers('They climbed together (F7–F12).')).toBe('They climbed together.')
    expect(withoutFactNumbers('They met at the meetup (F1 and F3).')).toBe(
      'They met at the meetup.',
    )
  })
})
