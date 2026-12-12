import { useCallback, useEffect, useState } from 'react'
import { apiUrl, type Page, type SavedTrack, type SpotifyApi, type Track } from './api'
import { SpotifyError } from './auth'
import { errorMessage } from './player'

const firstPage = 'me/tracks?limit=50'
export const libraryAccessMessage = 'Spotify не дал доступ к медиатеке. Выйди из Atmosphere, войди снова и разреши доступ к сохранённым трекам.'

type Library = {
  revision: number
  tracks: Track[]
  total?: number
  next: string | null
  request: string | null
  error: string
}

function initialLibrary(revision: number): Library {
  return { revision, tracks: [], next: null, request: firstPage, error: '' }
}

export function useLikedLibrary(api: SpotifyApi, revision: number, paused: boolean) {
  const [library, setLibrary] = useState(() => initialLibrary(revision))
  if (library.revision !== revision) setLibrary(initialLibrary(revision))
  const { request, error } = library

  useEffect(() => {
    if (!request || error || paused) return
    const controller = new AbortController()
    void api.request<Page<SavedTrack>>(request, { signal: controller.signal }).then(page => {
      // Canonicalize Spotify's URL before storing it so a repeated page cannot trigger a request loop.
      const currentUrl = apiUrl(request)
      const next = page.next ? apiUrl(page.next) : null
      const advances = next && Number(next.searchParams.get('offset')) > Number(currentUrl.searchParams.get('offset'))
      if (controller.signal.aborted) return
      setLibrary(previous => {
        if (previous.request !== request || previous.revision !== revision) return previous
        const known = new Set(previous.tracks.map(track => track.uri))
        const added = []
        for (const entry of page.items) {
          const track = entry?.track
          if (!track?.uri || known.has(track.uri)) continue
          known.add(track.uri)
          added.push(track)
        }
        return { ...previous, tracks: [...previous.tracks, ...added], total: page.total ?? previous.total,
          next: advances ? next.href : null, request: null }
      })
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return
      const message = failure instanceof SpotifyError && failure.status === 403
        ? libraryAccessMessage
        : errorMessage(failure, 'Не удалось загрузить любимые треки.')
      setLibrary(previous => previous.request === request && previous.revision === revision
        ? { ...previous, error: message } : previous)
    })
    return () => controller.abort()
  }, [api, error, paused, request, revision])

  const loadMore = useCallback(() => {
    setLibrary(previous => previous.next && !previous.request
      ? { ...previous, request: previous.next } : previous)
  }, [])

  function removeLoaded(uri: string) {
    setLibrary(previous => {
      if (!previous.tracks.some(track => track.uri === uri)) return previous
      // Removing an item before the next page shifts its Spotify offset back by one.
      const next = previous.next && apiUrl(previous.next)
      if (next) next.searchParams.set('offset', String(Math.max(0, Number(next.searchParams.get('offset')) - 1)))
      return {
        ...previous,
        tracks: previous.tracks.filter(track => track.uri !== uri),
        total: previous.total === undefined ? undefined : Math.max(0, previous.total - 1),
        next: next ? next.href : null,
        request: previous.request && next ? next.href : null,
      }
    })
  }

  return {
    tracks: library.tracks, total: library.total, hasMore: Boolean(library.next),
    loading: Boolean(request && !error), error, loadMore, removeLoaded,
    retry: () => setLibrary(previous => ({ ...previous, error: '' })),
  }
}
