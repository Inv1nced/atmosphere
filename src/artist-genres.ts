import { artistId, type ArtistCredit } from './api'
import { mbidPattern, normalizeGenre, type GenreFamily } from './genre-match'
import type { GenreResult } from './genre-service'

type PlaybackTrack = { type?: string; uri?: string; is_local?: boolean; artists?: ArtistCredit[] }
type GenreEntry = [mbid: string, primary: string | null, ...otherGenres: string[]]
type ArtistIndex = Record<string, GenreEntry>

const spotifyIdPattern = /^[A-Za-z0-9]{22}$/
const indices = new Map<string, Promise<ArtistIndex>>()

export function currentGenreArtist(track?: PlaybackTrack | null) {
  if (track?.type !== 'track' || track.is_local || !/^spotify:track:[A-Za-z0-9]+$/.test(track.uri ?? '')) return undefined
  const mainArtist = track.artists?.[0]
  const id = mainArtist && artistId(mainArtist)
  return id && spotifyIdPattern.test(id) ? id : undefined
}

function majorityFamily(genres: string[]): GenreFamily | undefined {
  const counts = new Map<GenreFamily, number>()
  for (const genre of genres) {
    const family = normalizeGenre(genre)
    if (family === 'other' || family === 'unknown') continue
    const count = (counts.get(family) ?? 0) + 1
    if (count > genres.length / 2) return family
    counts.set(family, count)
  }
}

export function artistGenreResult(index: ArtistIndex, id: string): GenreResult | undefined {
  const entry = Object.hasOwn(index, id) ? index[id] : undefined
  if (!Array.isArray(entry) || entry.length < 2) return undefined
  const [musicBrainzId, primary, ...others] = entry
  const tied = primary === null
  const genres = tied ? others : [primary, ...others]
  if (typeof musicBrainzId !== 'string' || !mbidPattern.test(musicBrainzId)
    || genres.length < (tied ? 2 : 1) || genres.length > (tied ? 16 : 3)
    || genres.some(genre => typeof genre !== 'string' || !genre.trim() || genre.length > 100)) return undefined

  const family = tied ? majorityFamily(genres) : normalizeGenre(primary)
  if (!family) return undefined
  const primaryGenre = primary ?? (family === 'soul-rnb' ? 'soul / r&b' : family)
  return {
    status: 'approximate', primaryGenre, genres, family,
    source: 'artist', matchMethod: null, confidence: 'low', musicBrainzId, fetchedAt: Date.now(),
  }
}

function indexShard(id: string) {
  // The generator uses the same fixed 64-way partition, independent of the current song.
  return (id.split('').reduce((sum, character) => sum + character.charCodeAt(0), 0) % 64).toString(16).padStart(2, '0')
}

export async function lookupArtistGenre(id: string) {
  if (!spotifyIdPattern.test(id)) return undefined
  const shard = indexShard(id)
  let request = indices.get(shard)
  if (!request) {
    request = globalThis.fetch(import.meta.env.BASE_URL + 'artist-genres/' + shard + '.json', {
      credentials: 'omit', signal: AbortSignal.timeout(6_000),
    }).then(async response => {
      if (!response.ok) throw new Error('Artist index is unavailable')
      const data: unknown = await response.json()
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid artist index')
      return data as ArtistIndex
    }).catch((failure: unknown) => {
      indices.delete(shard)
      throw failure
    })
    indices.set(shard, request)
  }
  return artistGenreResult(await request, id)
}
