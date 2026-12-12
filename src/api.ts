import { retryUntil, SpotifyError, type SpotifySession } from './auth'

const host = 'https://api.spotify.com'
const trackUri = /^spotify:track:[A-Za-z0-9]+$/
export const searchPageSize = 10
export type Image = { url: string }
export type ArtistCredit = { id?: string | null; uri?: string; name: string }
export type Artist = ArtistCredit & { id: string; uri: string; images?: Image[]; external_urls?: { spotify?: string } }
export type Album = {
  id: string; uri: string; name: string; images?: Image[]
  release_date?: string; external_urls?: { spotify?: string }
}

export function artistId(artist: ArtistCredit) {
  if (typeof artist.id === 'string' && /^[A-Za-z0-9]+$/.test(artist.id)) return artist.id
  return /^spotify:artist:([A-Za-z0-9]+)$/.exec(artist.uri ?? '')?.[1]
}

export type Track = {
  id: string | null; uri: string; name: string; type: string
  artists?: ArtistCredit[]
  album?: { name?: string; images?: Image[] }
  external_urls?: { spotify?: string }
  is_playable?: boolean
  is_local?: boolean
  duration_ms?: number
}
export type Playlist = {
  id: string; uri: string; name: string
  images?: Image[] | null
  external_urls?: { spotify?: string }
}
export type Page<T> = { items: T[]; next: string | null; offset: number; total?: number }
export type SavedTrack = { track: Track | null }
export type PlaylistEntry = { item?: Track | null; track?: Track | null; is_local?: boolean } | null

export function apiUrl(path: string) {
  const url = new URL(path, host + '/v1/')
  if (url.origin !== host || !url.pathname.startsWith('/v1/') || url.username || url.password) {
    throw new SpotifyError('Spotify вернул недопустимый адрес страницы.')
  }
  return url
}

export function canSaveTrack(track: Track) {
  return !track.is_local && trackUri.test(track.uri)
}

export function playable(track: Track | null | undefined): track is Track {
  return Boolean(track && !track.is_local && track.is_playable !== false && trackUri.test(track.uri))
}

export type PlaySelection = {
  uri: string
  playlist?: { uri: string; position: number }
  following?: string[]
  positionMs?: number
}

export function followingTracks(tracks: (Track | null)[], index: number, limit = tracks.length) {
  const following: string[] = []
  for (let offset = 1; offset < tracks.length && following.length < limit; offset++) {
    const track = tracks[(index + offset) % tracks.length]
    if (playable(track)) following.push(track.uri)
  }
  return following
}

export function playbackRequest(deviceId: string, selection: PlaySelection): [string, RequestInit] {
  if (!deviceId || !trackUri.test(selection.uri)) {
    throw new SpotifyError('Трек или устройство Atmosphere недоступны.')
  }
  const context = selection.playlist
    ? { context_uri: selection.playlist.uri, offset: { position: selection.playlist.position } }
    : { uris: [...new Set([selection.uri, ...(selection.following ?? []).filter(uri => trackUri.test(uri))])] }
  const position = selection.positionMs
  return [
    `me/player/play?${new URLSearchParams({ device_id: deviceId })}`,
    {
      method: 'PUT',
      body: JSON.stringify(typeof position === 'number' && Number.isFinite(position) && position >= 0
        ? { ...context, position_ms: Math.floor(position) } : context),
    },
  ]
}

export class SpotifyApi {
  private limitedUntil = 0

  constructor(
    private readonly session: SpotifySession,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async request<T>(path: string, init: RequestInit = {}, responseType: 'json' | 'empty' = 'json'): Promise<T> {
    const url = apiUrl(path)
    const signal = init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(12_000)])
      : AbortSignal.timeout(12_000)

    const send = async (token: string) => {
      if (Date.now() < this.limitedUntil) throw this.rateLimit()
      signal.throwIfAborted()
      const headers = new Headers(init.headers)
      headers.set('Authorization', 'Bearer ' + token)
      if (init.body) headers.set('Content-Type', 'application/json')
      try {
        return await this.fetcher(url, { ...init, headers, signal })
      } catch {
        if (init.signal?.aborted) throw new DOMException('Request canceled', 'AbortError')
        throw new SpotifyError('Нет связи со Spotify. Проверь сеть и повтори попытку.')
      }
    }

    if (Date.now() < this.limitedUntil) throw this.rateLimit()
    const token = await this.session.token()
    let response = await send(token)
    if (response.status === 401) {
      init.signal?.throwIfAborted()
      const renewed = await this.session.token(token)
      response = await send(renewed)
    }

    switch (response.status) {
      case 204: return undefined as T
      case 401:
        this.session.expire()
        throw new SpotifyError('Сессия Spotify завершилась. Войди снова.', 401)
      case 403:
        throw new SpotifyError('Spotify отказал в доступе. Проверь Premium, разрешения приложения и доступ аккаунта в Dashboard.', 403)
      case 404:
        throw new SpotifyError('Spotify не нашёл устройство или ресурс. Переподключи плеер и повтори попытку.', 404)
      case 429:
        this.limitedUntil = Math.max(this.limitedUntil, retryUntil(response.headers.get('Retry-After')))
        throw this.rateLimit()
    }
    if (!response.ok) throw new SpotifyError(`Ошибка Spotify API (${response.status}). Повтори попытку позже.`, response.status)
    if (responseType === 'empty') return undefined as T
    return response.json() as Promise<T>
  }

  private rateLimit() {
    const seconds = Math.max(1, Math.ceil((this.limitedUntil - Date.now()) / 1000))
    return new SpotifyError(`Лимит запросов Spotify. Повтори попытку через ${seconds} с.`, 429, this.limitedUntil)
  }

  search(query: string, signal: AbortSignal, offset = 0) {
    const params = new URLSearchParams({ q: query, type: 'track', limit: String(searchPageSize), offset: String(offset) })
    return this.request<{ tracks: Page<Track> }>(`search?${params}`, { signal })
  }

  savedStatus(uris: string[], signal: AbortSignal) {
    const params = new URLSearchParams({ uris: uris.join(',') })
    return this.request<boolean[]>(`me/library/contains?${params}`, { signal })
  }

  saveTrack(uri: string) {
    if (!trackUri.test(uri)) throw new SpotifyError('Нет корректного адреса трека Spotify.')
    const params = new URLSearchParams({ uris: uri })
    return this.request<void>(`me/library?${params}`, { method: 'PUT' }, 'empty')
  }

  removeTrack(uri: string) {
    if (!trackUri.test(uri)) throw new SpotifyError('Нет корректного адреса трека Spotify.')
    return this.request<void>(`me/library?${new URLSearchParams({ uris: uri })}`, { method: 'DELETE' }, 'empty')
  }

  playbackMode(deviceId: string, mode: 'shuffle' | 'repeat', state: string, signal: AbortSignal) {
    const params = new URLSearchParams({ device_id: deviceId, state })
    return this.request<void>(`me/player/${mode}?${params}`, { method: 'PUT', signal }, 'empty')
  }

  start(deviceId: string, selection: PlaySelection, signal: AbortSignal) {
    const [path, init] = playbackRequest(deviceId, selection)
    return this.request<void>(path, { ...init, signal })
  }

  async device(deviceId: string, signal: AbortSignal) {
    const data = await this.request<{ devices: { id: string; is_restricted: boolean; is_active: boolean }[] }>('me/player/devices', { signal })
    return data.devices.find(device => device.id === deviceId && !device.is_restricted)
  }

  transfer(deviceId: string, signal: AbortSignal) {
    return this.request<void>('me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [deviceId], play: false }), signal })
  }
}
