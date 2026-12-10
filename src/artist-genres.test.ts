import { afterEach, describe, expect, it, vi } from 'vitest'
import { artistGenreResult, currentGenreArtist, lookupArtistGenre } from './artist-genres'

const artist = '6Y64EaNqpqcZYTgs4c76gF'
const otherArtist = '5M52tdBnJaKSvOpJGz8mfZ'
const mbid = 'f98620d4-c763-4efb-b1be-c26e15fa98e9'
const track = { type: 'track', uri: 'spotify:track:Example123', artists: [
  { name: 'jxdn', uri: 'spotify:artist:' + artist }, { name: 'Guest', id: otherArtist },
] }

afterEach(() => vi.unstubAllGlobals())

describe('static artist genres', () => {
  it('uses the exact ID or URI of the first artist and leaves episodes and incomplete tracks alone', () => {
    expect(currentGenreArtist(track)).toBe(artist)
    expect(currentGenreArtist({ ...track, artists: [{ name: 'jxdn', id: artist }] })).toBe(artist)
    expect(currentGenreArtist({ ...track, artists: [{ name: 'Unlinked artist' }, { name: 'Guest', id: otherArtist }] })).toBeUndefined()
    expect(currentGenreArtist({ ...track, type: 'episode' })).toBeUndefined()
    expect(currentGenreArtist({ ...track, is_local: true })).toBeUndefined()
    expect(currentGenreArtist(null)).toBeUndefined()
  })

  it('identifies an unambiguous genre explicitly as approximate with an artist attribution link', () => {
    expect(artistGenreResult({ [artist]: [mbid, 'pop punk'] }, artist)).toMatchObject({
      status: 'approximate', primaryGenre: 'pop punk', source: 'artist', musicBrainzId: mbid,
    })
    expect(artistGenreResult({ [artist]: [mbid, 'pop punk'] }, artist.toLowerCase())).toBeUndefined()
    expect(artistGenreResult({ [artist]: ['invalid', 'pop punk'] }, artist)).toBeUndefined()
  })

  it('shows a broad category for a majority and hides conflicting top genres', () => {
    expect(artistGenreResult({ [artist]: [mbid, null, 'emo', 'emo pop', 'emo rap', 'pop punk'] }, artist))
      .toMatchObject({ status: 'approximate', primaryGenre: 'rock' })
    expect(artistGenreResult({ [artist]: [mbid, null, 'rock', 'pop'] }, artist)).toBeUndefined()
    expect(artistGenreResult({ [artist]: [mbid, null, 'pop', 'unknown genre', 'rock'] }, artist)).toBeUndefined()
  })

  it('loads one same-site file per shard, sharing in-flight lookups and keeping IDs out of the URL', async () => {
    const fetcher = vi.fn(async () => Response.json({ [artist]: [mbid, 'rock'] }))
    vi.stubGlobal('fetch', fetcher)
    const result = await Promise.all([lookupArtistGenre(artist), lookupArtistGenre(artist)])
    expect(result.map(item => item?.primaryGenre)).toEqual(['rock', 'rock'])
    expect(fetcher).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringMatching(/^\.?\/artist-genres\/[0-3][a-f0-9]\.json$/),
      expect.objectContaining({ credentials: 'omit' }),
    )
  })

  it('can retry loading a shard after a temporary failure', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(Response.json({}))
    vi.stubGlobal('fetch', fetcher)
    await expect(lookupArtistGenre(otherArtist)).rejects.toThrow('offline')
    await expect(lookupArtistGenre(otherArtist)).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
