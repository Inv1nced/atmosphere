import { useEffect, useState } from 'react'
import { GenreService, describeGenreTrack, type GenreResult } from './genre-service'
import type { GenreTrack } from './genre-match'
import { currentGenreArtist, lookupArtistGenre } from './artist-genres'

function configuredService() {
  try {
    const endpoint = new URL(import.meta.env.VITE_MUSICBRAINZ_PROXY_URL ?? '')
    const local = import.meta.env.DEV && endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1'
    if ((endpoint.protocol === 'https:' || local) && !endpoint.username && !endpoint.password
      && !endpoint.hash && !endpoint.search) return new GenreService(endpoint)
  } catch { /* Genre lookup is optional. */ }
}

const service = configuredService()
export const genreLookupAvailable = Boolean(service)

const colors = {
  'hip-hop': '#9274c9',
  rock: '#c76c6c',
  metal: '#a65d70',
  pop: '#b483b8',
  electronic: '#62ada9',
  phonk: '#995fad',
  jazz: '#be9b60',
  'soul-rnb': '#bf886d',
  indie: '#8499bb',
  ambient: '#777fa8',
  classical: '#b8ac93',
  other: undefined,
  unknown: undefined,
}

export function genreAccent(result: GenreResult | undefined, enabled: boolean) {
  return enabled && result && (result.status === 'found' || result.status === 'approximate')
    ? colors[result.family] : undefined
}

export function useGenrePreference(key: 'local' | 'lookup' | 'accent') {
  const defaultValue = key === 'local'
  const name = 'atmosphere.genre-' + key
  const [enabled, setEnabled] = useState(() => {
    try { return readPreference(localStorage.getItem(name), defaultValue) } catch { return defaultValue }
  })
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === name || event.key === null) setEnabled(readPreference(event.newValue, defaultValue))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [name, defaultValue])
  const update = (value: boolean) => {
    setEnabled(value)
    try { localStorage.setItem(name, value ? 'on' : 'off') } catch { /* Current tab still works. */ }
  }
  return [enabled, update] as const
}

function readPreference(value: string | null, defaultValue: boolean) {
  return value === null ? defaultValue : value === 'on'
}

export function useCurrentGenre(state: Spotify.PlaybackState | null, local: boolean, remote: boolean) {
  const artist = local ? currentGenreArtist(state?.track_window?.current_track) : undefined
  const [artistGenre, setArtistGenre] = useState<{ artist: string; result: GenreResult | undefined }>()
  const [reconnect, setReconnect] = useState(0)

  useEffect(() => {
    const online = () => setReconnect(previous => previous + 1)
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [])

  useEffect(() => {
    if (!artist) return
    let current = true
    void lookupArtistGenre(artist).then(result => {
      if (current) setArtistGenre({ artist, result })
    }).catch(() => { /* An unavailable index should never interrupt playback. */ })
    return () => { current = false }
  }, [artist, reconnect])

  const match = useMusicBrainzGenre(state, remote, reconnect)
  if (match?.primaryGenre) return match
  return artist && artistGenre?.artist === artist ? artistGenre.result : undefined
}

function useMusicBrainzGenre(state: Spotify.PlaybackState | null, enabled: boolean, reconnect: number) {
  const track = enabled && service ? describeGenreTrack(state?.track_window?.current_track, state?.duration) : null
  const identity = track ? JSON.stringify([state?.track_window.current_track.uri, track]) : ''
  const [resolved, setResolved] = useState<{ identity: string; result: GenreResult }>()
  useEffect(() => {
    if (!identity || !service) return
    const [, metadata] = JSON.parse(identity) as [string, GenreTrack]
    const controller = new AbortController()
    void service.resolveGenre(metadata, controller.signal).then(result => {
      if (!controller.signal.aborted) setResolved({ identity, result })
    })
    return () => controller.abort()
  }, [identity, reconnect])

  return identity && resolved?.identity === identity ? resolved.result : undefined
}

function sourceLabel(source: GenreResult['source']) {
  if (source === 'release-group') return 'Жанр альбома'
  if (source === 'artist') return 'Жанр исполнителя'
  return 'Жанр записи'
}

export function GenreBadge({ result }: { result?: GenreResult }) {
  const label = result && sourceLabel(result.source)
  return <div className="genre-slot" aria-live="polite">
    {result?.primaryGenre && <a className="genre-badge"
      href={`https://musicbrainz.org/${result.source}/${result.musicBrainzId}`}
      target="_blank" rel="noreferrer" translate="no"
      title={`${label} · ${result.genres.join(', ')} · MusicBrainz`}
      aria-label={`${label}: ${result.primaryGenre} · MusicBrainz (в новой вкладке)`}>
      {result.status === 'approximate' && '≈ '}{result.primaryGenre}
    </a>}
  </div>
}
