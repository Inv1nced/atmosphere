import { describe, expect, it, vi } from 'vitest'
import { challenge, retryUntil, SpotifyError, SpotifySession, validateCallback } from './auth'
import { apiUrl, playbackRequest, SpotifyApi } from './api'
import { canCommand, confirmsTrack, positionAt } from './player'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
    removeItem: key => { values.delete(key) },
    key: index => [...values.keys()][index] ?? null,
    clear: () => { values.clear() },
  }
}

function signedIn(expiresIn = 3600_000) {
  const storage = memoryStorage()
  storage.setItem('atmosphere.session', JSON.stringify({
    access: 'first', refresh: 'original', expiresAt: Date.now() + expiresIn,
  }))
  return storage
}

function tokenResponse(access = 'second', refresh?: string) {
  return Response.json({ access_token: access, expires_in: 3600, refresh_token: refresh })
}

describe('PKCE and token refresh', () => {
  it('uses the RFC 7636 S256 vector', async () => {
    await expect(challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).resolves.toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    )
  })

  it('rejects mismatched, missing, expired and denied callbacks', () => {
    const attempt = { state: 'expected', verifier: 'test-verifier', at: Date.now() }
    expect(() => validateCallback(new URLSearchParams('state=wrong&code=x'), attempt)).toThrow('Проверка безопасности')
    expect(() => validateCallback(new URLSearchParams('state=expected&code=x'), null)).toThrow('Проверка безопасности')
    expect(() => validateCallback(new URLSearchParams('state=expected&code=x'), { ...attempt, at: 0 })).toThrow('Проверка безопасности')
    expect(() => validateCallback(new URLSearchParams('state=expected&error=access_denied'), attempt)).toThrow('отменил доступ')
    expect(() => validateCallback(new URLSearchParams('state=expected'), attempt)).toThrow('не вернул код')
    expect(validateCallback(new URLSearchParams('state=expected&code=ok'), attempt)).toEqual({ code: 'ok', verifier: 'test-verifier' })
  })

  it('preserves the native browser fetch receiver for both endpoints', async () => {
    const browserFetch: typeof fetch = async function (this: unknown, input) {
      if (this !== globalThis) throw new TypeError('Illegal invocation')
      return String(input).includes('accounts.spotify.com') ? tokenResponse() : Response.json({ display_name: 'Test' })
    }
    vi.stubGlobal('fetch', browserFetch)
    try {
      const session = new SpotifySession(signedIn(0), () => {})
      const api = new SpotifyApi(session)
      await expect(api.request('me')).resolves.toEqual({ display_name: 'Test' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('coalesces expired SDK and API requests and retains omitted refresh token', async () => {
    const storage = signedIn(0)
    const fetchToken = vi.fn<typeof fetch>().mockImplementation(async () => tokenResponse())
    const session = new SpotifySession(storage, () => {}, fetchToken)
    await expect(Promise.all([session.token(), session.token(), session.token()])).resolves.toEqual(['second', 'second', 'second'])
    expect(fetchToken).toHaveBeenCalledTimes(1)
    const [url, options] = fetchToken.mock.calls[0]
    expect(url).toBe('https://accounts.spotify.com/api/token')
    expect(options?.body).toMatchObject(new URLSearchParams({
      client_id: 'aadd7230a48042c5b085b63e2659c28f', grant_type: 'refresh_token', refresh_token: 'original',
    }))
    expect(JSON.parse(storage.getItem('atmosphere.session')!)).toMatchObject({ refresh: 'original', access: 'second' })
  })

  it('saves a rotated refresh token and clears a revoked session', async () => {
    const storage = signedIn(0)
    const fetchToken = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => tokenResponse('second', 'rotated'))
      .mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
    const expired = vi.fn()
    const session = new SpotifySession(storage, expired, fetchToken)
    await session.token()
    expect(JSON.parse(storage.getItem('atmosphere.session')!).refresh).toBe('rotated')
    await expect(session.token('second')).rejects.toMatchObject({ status: 401 })
    expect(expired).toHaveBeenCalledOnce()
    expect(storage.length).toBe(0)
  })

  it('migrates the local session and restores a rotated refresh token in a new tab', async () => {
    const durable = memoryStorage()
    const oldTab = signedIn(0)
    const fetchToken = vi.fn<typeof fetch>().mockResolvedValue(tokenResponse('second', 'rotated'))
    const original = new SpotifySession(oldTab, () => {}, fetchToken, durable)
    expect(oldTab.getItem('atmosphere.session')).toBeNull()
    const reopened = new SpotifySession(memoryStorage(), () => {}, fetchToken, durable)
    await expect(reopened.token()).resolves.toBe('second')
    await expect(original.token()).resolves.toBe('second')
    expect(fetchToken).toHaveBeenCalledOnce()
    expect(JSON.parse(durable.getItem(durable.key(0)!)!)).toMatchObject({ refresh: 'rotated' })
  })

  it('honors logout from another tab during an in-flight refresh', async () => {
    const durable = memoryStorage()
    const first = new SpotifySession(signedIn(0), () => {}, fetch, durable)
    let finish!: (response: Response) => void
    const fetchToken: typeof fetch = () => new Promise(resolve => { finish = resolve })
    const changed = vi.fn()
    const second = new SpotifySession(memoryStorage(), changed, fetchToken, durable)
    const request = second.token()
    first.clear()
    finish(tokenResponse())
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(changed).toHaveBeenCalledWith(true)
    expect(second.active).toBe(false)
    expect(new SpotifySession(memoryStorage(), () => {}, fetch, durable).active).toBe(false)
  })

  it('cannot restore tokens when refresh resolves after logout', async () => {
    let finish!: (response: Response) => void
    const fetchToken = vi.fn<typeof fetch>().mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const storage = signedIn(0)
    const session = new SpotifySession(storage, () => {}, fetchToken)
    const request = session.token()
    session.clear()
    finish(tokenResponse())
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(session.active).toBe(false)
    expect(storage.length).toBe(0)
  })
})

describe('Web API requests', () => {
  it('targets a bounded playlist context or a track on the browser device', () => {
    const uri = 'spotify:track:abc'
    const [path, init] = playbackRequest('device/id', { uri })
    expect(apiUrl(path).searchParams.get('device_id')).toBe('device/id')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual({ uris: [uri] })
    const [, queue] = playbackRequest('device', { uri, following: ['spotify:track:next', uri, 'invalid'] })
    expect(JSON.parse(queue.body as string)).toEqual({ uris: [uri, 'spotify:track:next'] })
    const [, playlist] = playbackRequest('device', { uri, playlist: { uri: 'spotify:playlist:foo', position: 21 } })
    expect(JSON.parse(playlist.body as string)).toEqual({ context_uri: 'spotify:playlist:foo', offset: { position: 21 } })
    expect(() => playbackRequest('', { uri })).toThrow(SpotifyError)
    expect(() => apiUrl('https://example.com/v1/leak')).toThrow(SpotifyError)
  })

  it('starts queue playback at the selected track and restores the saved position on demand', () => {
    const uri = 'spotify:track:current'
    const [, init] = playbackRequest('device', {
      uri,
      following: [uri, 'invalid', 'spotify:track:after'],
      positionMs: 23_000.9,
    })
    expect(JSON.parse(init.body as string)).toEqual({
      uris: [uri, 'spotify:track:after'], position_ms: 23_000,
    })
    const [, invalid] = playbackRequest('device', { uri, positionMs: -1 })
    expect(JSON.parse(invalid.body as string)).toEqual({ uris: [uri] })
  })

  it('sends an encoded search query, limits Personal searches to ten and retries a 401 once', async () => {
    const refresh = vi.fn<typeof fetch>().mockImplementation(async () => tokenResponse())
    const session = new SpotifySession(signedIn(), () => {}, refresh)
    const fetchApi = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ tracks: { items: [] } }))
    const api = new SpotifyApi(session, fetchApi)
    await expect(api.search('Рок & джаз', new AbortController().signal)).resolves.toEqual({ tracks: { items: [] } })
    expect(fetchApi).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenCalledOnce()
    const [url, init] = fetchApi.mock.calls[1]
    expect((url as URL).searchParams.get('q')).toBe('Рок & джаз')
    expect((url as URL).searchParams.get('limit')).toBe('10')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer second')
  })

  it('reads and saves tracks through the current library endpoints', async () => {
    const session = new SpotifySession(signedIn(), () => {})
    const fetchApi = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([true, false]))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
    const api = new SpotifyApi(session, fetchApi)
    const uris = ['spotify:track:abc', 'spotify:track:def']
    await expect(api.savedStatus(uris, new AbortController().signal)).resolves.toEqual([true, false])
    await expect(api.saveTrack(uris[1])).resolves.toBeUndefined()
    const [[containsUrl], [saveUrl, init]] = fetchApi.mock.calls
    expect((containsUrl as URL).pathname).toBe('/v1/me/library/contains')
    expect((containsUrl as URL).searchParams.get('uris')).toBe(uris.join(','))
    expect((saveUrl as URL).pathname).toBe('/v1/me/library')
    expect((saveUrl as URL).searchParams.get('uris')).toBe(uris[1])
    expect(init?.method).toBe('PUT')
  })

  it('requests the selected search page by offset', async () => {
    const session = new SpotifySession(signedIn(), () => {})
    const fetchApi = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ tracks: { items: [] } }))
    const api = new SpotifyApi(session, fetchApi)
    await api.search('Artist Track', new AbortController().signal, 10)
    const [url] = fetchApi.mock.calls[0]
    expect((url as URL).searchParams.get('offset')).toBe('10')
    expect((url as URL).searchParams.get('limit')).toBe('10')
  })

  it('asks for login when the second 401 is returned', async () => {
    const expired = vi.fn()
    const session = new SpotifySession(signedIn(), expired, async () => tokenResponse())
    const fetchApi = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 401 }))
    const api = new SpotifyApi(session, fetchApi)
    await expect(api.request('me')).rejects.toMatchObject({ status: 401 })
    expect(fetchApi).toHaveBeenCalledTimes(2)
    expect(expired).toHaveBeenCalledOnce()
  })

  it.each([403, 404])('surfaces Spotify HTTP %i with a usable message', async status => {
    const session = new SpotifySession(signedIn(), () => {})
    const api = new SpotifyApi(session, async () => new Response(null, { status }))
    await expect(api.request('me')).rejects.toMatchObject({ status })
  })

  it('backs off after 429 and supports both Retry-After formats', async () => {
    const session = new SpotifySession(signedIn(), () => {})
    const fetchApi = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '12' } }))
    const api = new SpotifyApi(session, fetchApi)
    await expect(api.request('me')).rejects.toMatchObject({ status: 429 })
    await expect(api.request('search')).rejects.toMatchObject({ status: 429 })
    expect(fetchApi).toHaveBeenCalledOnce()
    expect(retryUntil('12', 1_000)).toBe(13_000)
    expect(retryUntil('Thu, 01 Jan 1970 00:00:15 GMT', 1000)).toBe(15_000)
  })
})

describe('SDK state', () => {
  function state(patch: Partial<Spotify.PlaybackState> = {}) {
    return {
      position: 1000, duration: 3000, paused: false, loading: false, disallows: {},
      track_window: { current_track: { uri: 'spotify:track:abc' }, previous_tracks: [], next_tracks: [] },
      ...patch,
    } as Spotify.PlaybackState
  }

  it('interpolates only in playing state and clamps progress to duration', () => {
    expect(positionAt(state(), 100, 500)).toBe(1400)
    expect(positionAt(state(), 100, 5000)).toBe(3000)
    expect(positionAt(state({ paused: true }), 100, 500)).toBe(1000)
  })

  it('enables supported actions and requires active state for successful playback', () => {
    expect(canCommand(state(), 'next')).toBe(false)
    expect(canCommand(state({ disallows: { seeking: true } }), 'seek')).toBe(false)
    expect(canCommand(state({ paused: true }), 'resume')).toBe(true)
    expect(confirmsTrack(state({ loading: true }), 'spotify:track:abc')).toBe(false)
    expect(confirmsTrack(state(), 'spotify:track:abc')).toBe(true)
    expect(confirmsTrack(state(), 'spotify:track:different')).toBe(false)
  })
})
