import { describe, expect, it } from 'vitest'
import { normalizeGenre } from './genre-match'
import type { GenreResult } from './genre-service'
import { genreAccent } from './genre-ui'

function artistGenre(primaryGenre: string): GenreResult {
  return {
    status: 'approximate', primaryGenre, genres: [primaryGenre], family: normalizeGenre(primaryGenre),
    source: 'artist', matchMethod: null, confidence: 'low', fetchedAt: 0,
  }
}

describe('genre accents', () => {
  it.each([
    ['hip hop', '#9274c9'], ['classic rock', '#c76c6c'], ['heavy metal', '#a65d70'],
    ['pop', '#b483b8'], ['drum and bass', '#62ada9'], ['drift phonk', '#995fad'],
    ['bebop', '#be9b60'], ['neo soul', '#bf886d'], ['indie rock', '#8499bb'],
    ['dark ambient', '#777fa8'], ['baroque', '#b8ac93'],
  ])('uses the prescribed color for %s when enabled', (genre, color) => {
    const result = artistGenre(genre)
    expect(genreAccent(result, true)).toBe(color)
    expect(genreAccent({ ...result, status: 'found', source: 'recording' }, true)).toBe(color)
    expect(genreAccent(result, false)).toBeUndefined()
  })

  it('keeps the original colors for an unmapped genre or missing metadata', () => {
    expect(genreAccent(artistGenre('unmapped genre'), true)).toBeUndefined()
    expect(genreAccent(undefined, true)).toBeUndefined()
  })
})
