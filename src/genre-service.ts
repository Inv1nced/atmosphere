import {
  mainArtistId, matchingReleases, matchRecording, mbidPattern, normalizeGenre, normalizeIsrc, normalizeText, rankedGenres,
  type GenreFamily, type GenreTrack, type Recording,
} from './genre-match'

export type GenreResult = {
  status: 'found' | 'approximate' | 'unknown' | 'error' | 'not-applicable'
  primaryGenre: string | null
  genres: string[]
  family: GenreFamily
  source: 'recording' | 'release-group' | 'artist' | 'none'
  matchMethod: 'isrc' | 'metadata' | null
  confidence: 'high' | 'medium' | 'low' | 'none'
  musicBrainzId?: string
  fetchedAt: number
}

type CurrentTrack = {
  uri?: string
  name?: string
  type?: string
  is_local?: boolean
  duration_ms?: number
  artists?: { name?: string }[]
  album?: { name?: string }
  external_ids?: { isrc?: string }
}

const cacheKey = 'atmosphere.genres.v1'
const day = 86_400_000
const cacheLimit = 300
const requestLimit = 6
const cacheTtl = (result: GenreResult) => result.status === 'unknown' ? day : 30 * day
type Cache = Record<string, GenreResult>

function emptyResult(status: 'unknown' | 'error' | 'not-applicable'): GenreResult {
  return { status, primaryGenre: null, genres: [], family: 'unknown', source: 'none',
    matchMethod: null, confidence: 'none', fetchedAt: Date.now() }
}

function validCacheResult(result: GenreResult, now: number) {
  if (!result || !Number.isFinite(result.fetchedAt) || result.fetchedAt > now
    || now - result.fetchedAt >= cacheTtl(result) || !Array.isArray(result.genres)) return false
  if (result.status === 'unknown') return result.primaryGenre === null && result.source === 'none'
  return (result.status === 'found' && result.source === 'recording'
    || result.status === 'approximate' && ['release-group', 'artist'].includes(result.source))
    && mbidPattern.test(result.musicBrainzId ?? '') && result.genres.length <= 3
    && result.genres.every(genre => typeof genre === 'string' && genre.length > 0 && genre.length <= 100)
    && result.primaryGenre === result.genres[0] && result.family === normalizeGenre(result.primaryGenre)
}

export function describeGenreTrack(track?: CurrentTrack | null, duration?: number): GenreTrack | null {
  if (track?.type !== 'track' || track.is_local || !/^spotify:track:[A-Za-z0-9]+$/.test(track.uri ?? '')) return null
  const text = (value: unknown) => typeof value === 'string' && value.length <= 180 ? value.trim() : ''
  const title = text(track.name)
  const artists = Array.isArray(track.artists) ? track.artists.map(artist => text(artist?.name)).filter(Boolean) : []
  if (!normalizeText(title) || !artists.length || !normalizeText(artists[0]) || artists.length > 20) return null
  const length = track.duration_ms || duration
  return { title, artists, album: text(track.album?.name), isrc: normalizeIsrc(track.external_ids?.isrc),
    duration: typeof length === 'number' && Number.isFinite(length) && length > 0 ? Math.round(length) : undefined }
}

function wait(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

function retryDelay(value: string | null) {
  const minimum = 1_100 + Math.random() * 350
  if (!value) return minimum
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(delay) ? minimum : Math.max(minimum, delay)
}

function searchQuery(track: GenreTrack) {
  const escape = (text: string) => text.replace(/([+\-!(){}[\]^"~*?:\\/|&])/g, '\\$1')
  return `recording:"${escape(track.title)}" AND artist:"${escape(track.artists[0])}"`
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid MusicBrainz response')
  return value as Record<string, unknown>
}

function asRecording(value: unknown): Recording {
  const record = object(value)
  if (typeof record.id !== 'string' || !mbidPattern.test(record.id) || typeof record.title !== 'string'
    || (record['artist-credit'] !== undefined && !Array.isArray(record['artist-credit']))) {
    throw new Error('Invalid MusicBrainz recording')
  }
  return record as Recording
}

function recordings(payload: Record<string, unknown> | null) {
  if (!payload) return []
  if (!Array.isArray(payload.recordings)) throw new Error('Invalid MusicBrainz recordings')
  return payload.recordings.map(asRecording)
}

type Job = { controller: AbortController; result: Promise<GenreResult>; consumers: number }

export class GenreService {
  private cache: Cache = {}
  private cacheLoaded = false
  private readonly jobs = new Map<string, Job>()
  private queue = Promise.resolve()
  private nextStart = 0

  constructor(private readonly endpoint: URL, private readonly options: {
    fetcher?: typeof fetch
    storage?: Storage
    interval?: number
    timeout?: number
  } = {}) {}

  private storage() {
    try { return this.options.storage ?? globalThis.localStorage } catch { return undefined }
  }

  private readCache(): Cache {
    try {
      const now = Date.now()
      const data = object(JSON.parse(this.storage()?.getItem(cacheKey) ?? '{}'))
      return Object.fromEntries(Object.entries(data).filter(([key, result]) =>
        /^[a-f\d]{64}$/.test(key) && validCacheResult(result as GenreResult, now))) as Cache
    } catch { return {} }
  }

  private async cacheId(key: string) {
    if (!globalThis.crypto?.subtle) return key
    try {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    } catch { return key }
  }

  private async lookup(key: string, track: GenreTrack, signal: AbortSignal) {
    const id = await this.cacheId(key)
    signal.throwIfAborted()
    if (!this.cacheLoaded) {
      this.cache = this.readCache()
      this.cacheLoaded = true
    }
    const cached = this.cache[id]
    if (validCacheResult(cached, Date.now())) return cached
    const result = await this.search(track, AbortSignal.any([signal, AbortSignal.timeout(24_000)]))
    signal.throwIfAborted()
    // Merge newer entries saved by another tab. The on-disk keys contain no Spotify IDs or raw text.
    const all = { ...this.cache, ...this.readCache(), [id]: result }
    const now = Date.now()
    this.cache = Object.fromEntries(Object.entries(all).filter(([, entry]) => validCacheResult(entry, now))
      .sort(([, a], [, b]) => b.fetchedAt - a.fetchedAt).slice(0, cacheLimit))
    try {
      const entries = Object.entries(this.cache).filter(([cacheId]) => /^[a-f\d]{64}$/.test(cacheId))
      this.storage()?.setItem(cacheKey, JSON.stringify(Object.fromEntries(entries)))
    } catch { /* The in-memory cache still works. */ }
    return result
  }

  resolveGenre(track: GenreTrack | null, signal?: AbortSignal): Promise<GenreResult> {
    if (!track || signal?.aborted) return Promise.resolve(emptyResult('not-applicable'))
    const key = JSON.stringify([track.isrc, normalizeText(track.title), track.artists.map(normalizeText),
      normalizeText(track.album), track.duration ?? null])
    let job = this.jobs.get(key)
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController()
      const result = this.lookup(key, track, controller.signal).catch(() => emptyResult('error')).finally(() => {
        if (this.jobs.get(key)?.controller === controller) this.jobs.delete(key)
      })
      job = { controller, result, consumers: 0 }
      this.jobs.set(key, job)
    }
    const active = job
    active.consumers++
    return new Promise(resolve => {
      let done = false
      function finish(result: GenreResult) {
        if (done) return
        done = true
        signal?.removeEventListener('abort', cancel)
        active.consumers--
        resolve(result)
      }
      function cancel() {
        finish(emptyResult('not-applicable'))
        if (!active.consumers) active.controller.abort()
      }
      signal?.addEventListener('abort', cancel, { once: true })
      void active.result.then(finish)
    })
  }

  private request(path: string, params: Record<string, string>, signal: AbortSignal) {
    const url = new URL(this.endpoint)
    url.search = new URLSearchParams({ path, ...params }).toString()
    const task = this.queue.then(async () => {
      await wait(this.nextStart - Date.now(), signal)
      this.nextStart = Date.now() + (this.options.interval ?? 1_100)
      const fetcher = this.options.fetcher ?? globalThis.fetch.bind(globalThis)
      const response = await fetcher(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(this.options.timeout ?? 6_000)]) })
      if (response.status === 429 || response.status === 503) {
        const delay = retryDelay(response.headers.get('Retry-After'))
        this.nextStart = Math.max(this.nextStart, Date.now() + delay)
        await response.body?.cancel()
        return { retry: delay } as const
      }
      if (response.status === 404) return null
      if (!response.ok) throw new Error('MusicBrainz unavailable')
      return { data: object(await response.json()) } as const
    })
    this.queue = task.then(() => {}, () => {})
    return task
  }

  private async search(track: GenreTrack, signal: AbortSignal): Promise<GenreResult> {
    let calls = 0
    const get = async (path: string, params: Record<string, string> = {}) => {
      if (++calls > requestLimit) throw new Error('MusicBrainz request budget exhausted')
      const response = await this.request(path, params, signal)
      if (!response || 'data' in response) return response?.data ?? null
      if (response.retry > 5_000 || ++calls > requestLimit) throw new Error('MusicBrainz rate limited')
      const retried = await this.request(path, params, signal)
      if (retried && 'retry' in retried) throw new Error('MusicBrainz rate limited')
      return retried?.data ?? null
    }

    let method: 'isrc' | 'metadata' = 'isrc'
    let recording = track.isrc ? matchRecording(track,
      recordings(await get('isrc/' + track.isrc, { inc: 'artist-credits' })), method) : undefined
    if (!recording) {
      method = 'metadata'
      recording = matchRecording(track, recordings(await get('recording', { query: searchQuery(track), limit: '5' })), method)
    }
    if (!recording) return emptyResult('unknown')

    const result = (entity: { genres?: unknown }, source: GenreResult['source'], id: string): GenreResult | undefined => {
      const genres = rankedGenres(entity.genres)
      if (!genres.length) return undefined
      return { status: source === 'recording' ? 'found' : 'approximate', primaryGenre: genres[0], genres,
        family: normalizeGenre(genres[0]), source, matchMethod: method, musicBrainzId: id, fetchedAt: Date.now(),
        confidence: source === 'artist' ? 'low' : source === 'recording' && method === 'isrc' ? 'high' : 'medium' }
    }

    const direct = result(recording, 'recording', recording.id)
    if (direct) return direct
    const detail = await get('recording/' + recording.id, { inc: 'genres+artist-credits+releases+release-groups' })
    if (!detail) return emptyResult('unknown')
    const verified = asRecording(detail)
    if (recording.id !== verified.id || !matchRecording(track, [
      { ...verified, releases: verified.releases?.length ? verified.releases : recording.releases },
    ], method)) return emptyResult('unknown')
    const enriched = result(verified, 'recording', verified.id)
    if (enriched) return enriched

    const releases = matchingReleases(track, verified)
    const groups = new Set(releases.map(release => release['release-group']?.id).filter(id => id && mbidPattern.test(id)))
    const releaseIds = new Set(releases.map(release => release.id))
    const allHaveGroup = releases.every(release => groups.has(release['release-group']?.id))
    let group = groups.size === 1 && allHaveGroup ? [...groups][0] : undefined
    if (!group && releaseIds.size === 1 && calls < requestLimit) {
      const release = await get('release/' + releases[0].id, { inc: 'release-groups' })
      const id = (release?.['release-group'] as { id?: string } | undefined)?.id
      if (id && mbidPattern.test(id)) group = id
    }
    if (group && calls < requestLimit) {
      const album = await get('release-group/' + group, { inc: 'genres' })
      const fallback = album && result(album, 'release-group', group)
      if (fallback) return fallback
    }
    const artist = mainArtistId(track, verified)
    if (artist && calls < requestLimit) {
      const entity = await get('artist/' + artist, { inc: 'genres' })
      const fallback = entity && result(entity, 'artist', artist)
      if (fallback) return fallback
    }
    return emptyResult('unknown')
  }
}
