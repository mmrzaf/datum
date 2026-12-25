import { describe, expect, it } from 'vitest'
import { tidyMarkers } from '../../packages/intelligence/src/conversation/markers'

const id = '0b6f2c4e-8a1d-4c3b-9e7f-5d2a1b0c9e8f'

describe('source markers in an answer', () => {
  it('keeps the plain marker and turns the variants models write into it or into a name', () => {
    expect(tidyMarkers(`Wren runs the club [[${id}]].`)).toBe(`Wren runs the club [[${id}]].`)
    expect(tidyMarkers(`Ask [[${id}|Wren Oakes]] first.`)).toBe(`Ask Wren Oakes [[${id}]] first.`)
    expect(tidyMarkers('Ask [[Wren Oakes]] first.')).toBe('Ask Wren Oakes first.')
    expect(tidyMarkers('A list: [a] and [[b]].')).toBe('A list: [a] and b.')
  })
})
