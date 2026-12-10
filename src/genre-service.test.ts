import { afterEach, describe, expect, it, vi } from 'vitest'
import { GenreService, describeGenreTrack } from './genre-service'
import { matchRecording, normalizeGenre, type GenreTrack, type Recording } from './genre-match'

const recId = '20d4133c-502c-4198-a1f4-fd7cb52d2c68'
const altId = '75acfab0-059c-4dd0-a02f-864173377d17'
const artistId = 'b7d39c86-badb-4800-b711-f1a2d5a90785'
const guestId = 'b7d39c86-badb-4800-b711-f1a2d5a90786'
const groupId = '305f720c-3002-4c75-b059-fd6a64cd77e4'
const releaseId = '36adb127-1586-4570-9523-7d7e3a8b7474'
const track: GenreTrack = { title: 'Part (1): "Blue"+', artists: ['Múse'], duration: 183000, album: 'The Album', isrc: '' }
const recording: Recording = { id: recId, title: track.title, length: 183010,
  'artist-credit': [{ name: 'Mu\u0301se', artist: { name: 'Múse', id: artistId } }] }
const votes = [{ name: 'rock', count: 2 }, { name: 'jazz', count: 2 }, { name: 'trap', count: 1 },
  { name: 'pop', count: 1 }, { name: 'phonk', count: 0 }, { name: 'invalid', count: -1 }]
const endpoint = new URL('https://proxy.example.test/musicbrainz')
const cacheKey = 'atmosphere.genres.v1'

function storage() {
  const values = new Map<string, string>()
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } } as Storage
}

function setup(respond: (url: URL, init?: RequestInit) => Response | Promise<Response>, opts: {
  storage?: Storage; timeout?: number
} = {}) {
  const fetcher = vi.fn<typeof fetch>(async (url, init) => respond(new URL(String(url)), init))
  const service = new GenreService(endpoint, { fetcher, interval: 0, ...opts })
  return { fetcher, service }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('MusicBrainz genre resolution', () => {
  it('uses ISRC when present, ranks only listed positive genres and sends no credentials', async () => {
    const { fetcher, service } = setup((url, init) => {
      expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
      expect(init?.headers).toBeUndefined()
      if (url.searchParams.get('path') === 'isrc/USABC2012345') {
        expect(url.searchParams.get('inc')).toBe('artist-credits')
        return Response.json({ recordings: [recording] })
      }
      expect(url.searchParams.get('path')).toBe('recording/' + recId)
      expect(url.searchParams.get('inc')).toBe('genres+artist-credits+releases+release-groups')
      return Response.json({ ...recording, genres: votes, tags: [{ name: 'pop', count: 999 }] })
    })
    await expect(service.resolveGenre({ ...track, isrc: 'USABC2012345' })).resolves.toMatchObject({
      status: 'found', primaryGenre: 'jazz', genres: ['jazz', 'rock', 'pop'],
      source: 'recording', confidence: 'high', matchMethod: 'isrc', family: 'jazz',
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('uses escaped catalog search when ISRC is absent or not matched', async () => {
    for (const isrc of ['', 'USABC2012345']) {
      const { fetcher, service } = setup(url => {
        const path = url.searchParams.get('path')
        if (path?.startsWith('isrc/')) return Response.json({ recordings: [] })
        if (path === 'recording') {
          expect(url.searchParams.get('query')).toBe(String.raw`recording:"Part \(1\)\: \"Blue\"\+" AND artist:"Múse"`)
          return Response.json({ recordings: [recording] })
        }
        expect(path).toBe('recording/' + recId)
        return Response.json({ ...recording, genres: votes })
      })
      await expect(service.resolveGenre({ ...track, isrc })).resolves.toMatchObject({ status: 'found', matchMethod: 'metadata' })
      expect(fetcher).toHaveBeenCalledTimes(isrc ? 3 : 2)
    }
  })

  it('does not confuse same titles, remixes, another artist or ambiguous recordings', () => {
    const live = { ...recording, id: altId, disambiguation: 'live at Wembley' }
    const otherArtist = { ...recording, id: altId, 'artist-credit': [{ name: 'Mose' }] }
    const remix = { ...recording, id: altId, title: track.title + ' (Remix)' }
    const tooLong = { ...recording, id: altId, length: 188011 }
    for (const wrong of [live, otherArtist, remix, tooLong]) {
      expect(matchRecording(track, [wrong], 'isrc')).toBeUndefined()
      expect(matchRecording(track, [wrong, recording], 'metadata')).toBe(recording)
    }
    expect(matchRecording(track, [recording, { ...recording, id: altId }], 'metadata')).toBeUndefined()
    expect(normalizeGenre('drift phonk')).toBe('phonk')
    expect(normalizeGenre('contraption')).toBe('other')
  })

  it('returns an explicitly approximate album genre, including a release lookup if needed', async () => {
    const { service, fetcher } = setup(url => {
      switch (url.searchParams.get('path')) {
        case 'recording': return Response.json({ recordings: [recording] })
        case 'recording/' + recId: return Response.json({ ...recording, releases: [{ id: releaseId, title: track.album }] })
        case 'release/' + releaseId: return Response.json({ 'release-group': { id: groupId } })
        case 'release-group/' + groupId: return Response.json({ genres: [{ name: 'indie rock', count: 4 }] })
        default: throw new Error('Unexpected request')
      }
    })
    await expect(service.resolveGenre(track)).resolves.toMatchObject({
      status: 'approximate', family: 'indie', source: 'release-group', confidence: 'medium', musicBrainzId: groupId,
    })
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('uses the main artist MBID when the album cannot be identified and ignores tags', async () => {
    const { service } = setup(url => {
      switch (url.searchParams.get('path')) {
        case 'recording': return Response.json({ recordings: [recording] })
        case 'recording/' + recId: return Response.json({ ...recording,
          'artist-credit': [...recording['artist-credit']!, { name: 'Guest', artist: { id: guestId } }],
          releases: [{ id: releaseId, title: 'Unrelated compilation' }], tags: votes })
        case 'artist/' + artistId: return Response.json({ genres: [{ name: 'electronic', count: 1 }] })
        default: throw new Error('Unexpected request')
      }
    })
    await expect(service.resolveGenre(track)).resolves.toMatchObject({
      status: 'approximate', family: 'electronic', source: 'artist', confidence: 'low', musicBrainzId: artistId,
    })
  })

  it('rejects ads, episodes, local and incomplete tracks before requesting metadata', async () => {
    const { service, fetcher } = setup(() => Response.json({}))
    const base = { type: 'track', uri: 'spotify:track:Example123', name: track.title, artists: [{ name: 'Múse' }] }
    for (const state of [null, { ...base, type: 'episode' }, { ...base, type: 'ad' },
      { ...base, is_local: true }, { ...base, artists: [] }, { ...base, uri: 'spotify:local:example' }]) {
      expect(describeGenreTrack(state)).toBeNull()
      await expect(service.resolveGenre(describeGenreTrack(state))).resolves.toMatchObject({ status: 'not-applicable' })
    }
    expect(describeGenreTrack({ ...base, external_ids: { isrc: 'us-abc-20-12345' } }, 183000))
      .toMatchObject({ isrc: 'USABC2012345', duration: 183000 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([429, 503])('honors Retry-After on HTTP %i with one retry', async code => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const starts: number[] = []
    const { service } = setup(() => {
      starts.push(Date.now())
      return new Response(null, { status: code, headers: { 'Retry-After': '2' } })
    })
    const done = service.resolveGenre(track)
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(2100)
    await expect(done).resolves.toMatchObject({ status: 'error' })
    expect(starts).toHaveLength(2)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(2000)
  })

  it('uses a single rate-limited queue for different tracks', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const starts: number[] = []
    const service = new GenreService(endpoint, { fetcher: async () => {
      starts.push(Date.now())
      return Response.json({ recordings: [] })
    } })
    const first = service.resolveGenre(track)
    const second = service.resolveGenre({ ...track, title: 'Second track' })
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(1_200)
    await Promise.all([first, second])
    expect(starts).toHaveLength(2)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1_100)
  })

  it('stays within six requests when all fallback steps are available', async () => {
    const { service, fetcher } = setup(url => {
      switch (url.searchParams.get('path')) {
        case 'isrc/USABC2012345': return Response.json({ recordings: [] })
        case 'recording': return Response.json({ recordings: [recording] })
        case 'recording/' + recId: return Response.json({ ...recording, releases: [{ id: releaseId, title: track.album }] })
        case 'release/' + releaseId: return Response.json({ 'release-group': { id: groupId } })
        case 'release-group/' + groupId: return Response.json({ genres: [] })
        case 'artist/' + artistId: return Response.json({ genres: [] })
        default: throw new Error('Unexpected request')
      }
    })
    await expect(service.resolveGenre({ ...track, isrc: 'USABC2012345' })).resolves.toMatchObject({ status: 'unknown' })
    expect(fetcher).toHaveBeenCalledTimes(6)
  })

  it('distinguishes malformed JSON, CORS or offline and timeout from a missing genre', async () => {
    const scenarios = [
      () => new Response('{not json', { status: 200 }),
      () => Response.json({ wrongField: [] }),
      () => { throw new TypeError('Failed to fetch') },
      (_url: URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }),
    ]
    for (const simulate of scenarios) {
      const { service, fetcher } = setup(simulate, { timeout: 15 })
      const keepAlive = setTimeout(() => {}, 55)
      try {
        await expect(service.resolveGenre(track)).resolves.toMatchObject({ status: 'error' })
      } finally { clearTimeout(keepAlive) }
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  })

  it('deduplicates work, cancels abandoned requests and only publishes the current lookup', async () => {
    const pending = new Map<string, () => void>()
    const { fetcher, service } = setup(async (url, init) => {
      const query = url.searchParams.get('query')!
      if (query.includes('Fast C')) return Response.json({ recordings: [] })
      return new Promise((resolve, reject) => {
        pending.set(query, () => resolve(Response.json({ recordings: [] })))
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    })
    const a = new AbortController()
    const otherConsumer = service.resolveGenre(track)
    const first = service.resolveGenre(track, a.signal)
    await vi.waitFor(() => expect(pending.size).toBe(1))
    a.abort()
    await expect(first).resolves.toMatchObject({ status: 'not-applicable' })
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false)
    const b = new AbortController()
    const second = service.resolveGenre({ ...track, title: 'Fast B' }, b.signal)
    b.abort()
    const last = service.resolveGenre({ ...track, title: 'Fast C' })
    pending.values().next().value?.()
    await expect(otherConsumer).resolves.toMatchObject({ status: 'unknown' })
    await expect(second).resolves.toMatchObject({ status: 'not-applicable' })
    await expect(last).resolves.toMatchObject({ status: 'unknown' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('persists positive and negative outcomes with separate TTLs and bounds cache size', async () => {
    const store = storage()
    const now = Date.now()
    const date = vi.spyOn(Date, 'now').mockReturnValue(now)
    const present = { ...track, isrc: 'USABC2012345' }
    const respond = (url: URL) => Response.json({ recordings: url.searchParams.has('inc')
      ? [{ ...recording, genres: votes }] : [] })
    const { service, fetcher } = setup(respond, { storage: store })
    await service.resolveGenre(present)
    await service.resolveGenre(track)
    expect(fetcher).toHaveBeenCalledTimes(2)
    const cached = JSON.parse(store.getItem(cacheKey)!)
    expect(Object.keys(cached)).toHaveLength(2)
    expect(store.getItem(cacheKey)).not.toContain(track.title)
    const positive = Object.values(cached).find(value => (value as { status: string }).status === 'found') as object
    const filler = Object.fromEntries(Array.from({ length: 300 }, (_, i) =>
      [i.toString(16).padStart(64, '0'), { ...positive, fetchedAt: now - 1 }]))
    store.setItem(cacheKey, JSON.stringify({ ...filler, ...cached }))
    const fresh = setup(respond, { storage: store })
    await fresh.service.resolveGenre(present)
    await fresh.service.resolveGenre(track)
    expect(fresh.fetcher).not.toHaveBeenCalled()
    date.mockReturnValue(now + 86_400_001)
    await fresh.service.resolveGenre(track)
    expect(Object.keys(JSON.parse(store.getItem(cacheKey)!))).toHaveLength(300)
    await fresh.service.resolveGenre(present)
    expect(fresh.fetcher).toHaveBeenCalledTimes(1)
    date.mockReturnValue(now + 30 * 86_400_000 + 1)
    await fresh.service.resolveGenre(present)
    expect(fresh.fetcher).toHaveBeenCalledTimes(2)
  })

  it('uses memory when storage JSON is damaged or quota is exhausted', async () => {
    const broken = { getItem: () => '{damaged', setItem: () => { throw new DOMException('Full', 'QuotaExceededError') } } as unknown as Storage
    const { service, fetcher } = setup(() => Response.json({ recordings: [] }), { storage: broken })
    await expect(service.resolveGenre(track)).resolves.toMatchObject({ status: 'unknown' })
    await expect(service.resolveGenre(track)).resolves.toMatchObject({ status: 'unknown' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
