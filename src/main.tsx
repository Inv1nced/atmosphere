import { Activity, createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type TouchEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { beginLogin, SpotifyError, SpotifySession } from './auth'
import { artistId, canSaveTrack, followingTracks, playable, searchPageSize, SpotifyApi, type Album, type Artist, type ArtistCredit, type Page, type Playlist, type PlaylistEntry, type PlaySelection, type Track } from './api'
import { AtmospherePlayer, canCommand, errorMessage, positionAt } from './player'
import { useCoverAccent } from './cover-accent'
import { GenreBadge, genreAccent, genreLookupAvailable, useCurrentGenre, useGenrePreference } from './genre-ui'
import type { GenreResult } from './genre-service'
import { libraryAccessMessage, useLikedLibrary } from './liked-library'
import { Equalizer, Icon, Intro, PixelSweep, type IconName } from './pixel'
import coverSwitchSound from './cover-switch.mp3'
import '@fontsource/press-start-2p/latin-400.css'
import '@fontsource/press-start-2p/cyrillic-400.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/cyrillic-400.css'
import '@fontsource-variable/pixelify-sans'
import './styles.css'
import './pixel.css'
import './liked-gallery.css'
import './mobile.css'

function spotifyLink(uri: string, url?: string) {
  try {
    if (url && new URL(url).origin === 'https://open.spotify.com') return url
  } catch {
    // Use the canonical link when Spotify omits the public URL.
  }
  const match = /^spotify:(track|playlist|episode|artist|album):([A-Za-z0-9]+)$/.exec(uri)
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : undefined
}

function trimBlackFooter(context: CanvasRenderingContext2D, width: number, height: number) {
  const pixels = context.getImageData(0, 0, width, height)
  const { data } = pixels
  const blackLevel = 16
  const maxTrim = Math.floor(height * .2)
  let trimmed = 0

  while (trimmed <= maxTrim && trimmed < height) {
    const start = (height - trimmed - 1) * width * 4
    let x = start
    for (; x < start + width * 4; x += 4) {
      if (data[x] > blackLevel || data[x + 1] > blackLevel || data[x + 2] > blackLevel || data[x + 3] < 250) break
    }
    if (x < start + width * 4) break
    trimmed++
  }

  if (trimmed < 2 || trimmed > maxTrim) return
  context.canvas.height = height - trimmed
  context.putImageData(pixels, 0, 0)
}

function PixelCover({ src, size, eager, portrait = false }: { src: string; size: number; eager: boolean; portrait?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)
  const [retryWithoutCors, setRetryWithoutCors] = useState(false)
  const [failed, setFailed] = useState(false)
  const trimFooter = portrait && !retryWithoutCors

  function rasterize(image: HTMLImageElement) {
    const art = canvas.current
    if (!art || !image.naturalWidth || !image.naturalHeight) return
    const scale = size / Math.max(image.naturalWidth, image.naturalHeight)
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    if (portrait) {
      art.width = width
      art.height = height
    }
    const context = art.getContext('2d')
    if (!context) return
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, Math.floor((art.width - width) / 2), Math.floor((art.height - height) / 2), width, height)
    if (trimFooter) trimBlackFooter(context, width, height)
    setReady(true)
  }

  if (failed) return <span className="cover pixel-cover cover-empty" aria-hidden="true"><Icon name="note" /></span>

  return <span className="cover pixel-cover" data-ready={ready}>
    <img key={String(trimFooter)} crossOrigin={trimFooter ? 'anonymous' : undefined}
      src={src} alt="" width={size} height={size} loading={eager ? 'eager' : 'lazy'}
      onLoad={event => rasterize(event.currentTarget)} referrerPolicy="no-referrer"
      onError={portrait ? () => { if (trimFooter) setRetryWithoutCors(true); else setFailed(true) } : undefined} />
    <canvas ref={canvas} width={size} height={size} aria-hidden="true" />
  </span>
}

function Cover({ src, eager = false, size = 48, portrait = false }: { src?: string; eager?: boolean; size?: number; portrait?: boolean }) {
  if (!src) return <span className="cover pixel-cover cover-empty" aria-hidden="true"><Icon name="note" /></span>
  return <PixelCover key={src + ':' + size} src={src} size={size} eager={eager} portrait={portrait} />
}

function IconButton({ icon, label, onClick, disabled, active, className = '', children }: {
  icon: IconName; label: string; onClick: () => void; disabled?: boolean
  active?: boolean; className?: string; children?: ReactNode
}) {
  return <button type="button" className={'icon-button ' + className} onClick={onClick}
    title={label} aria-label={label} aria-pressed={active} disabled={disabled}>
    <Icon name={icon} />{children}
  </button>
}

function usePage<T>(path: string, api: SpotifyApi, denied?: string) {
  const [current, setCurrent] = useState(path)
  const [stack, setStack] = useState<string[]>([])
  const [page, setPage] = useState<Page<T> | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void api.request<Page<T>>(current, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) {
        setPage(data)
        setError('')
      }
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) {
        setError(failure instanceof SpotifyError && failure.status === 403 && denied
          ? denied : errorMessage(failure, 'Не удалось загрузить список.'))
      }
    })
    return () => controller.abort()
  }, [api, attempt, current, denied])

  function navigate(url: string) {
    setCurrent(url)
    setPage(null)
    setError('')
  }

  return {
    page, error, waiting: !page && !error,
    retry: () => { setError(''); setAttempt(value => value + 1) },
    next: page?.next ? () => { setStack([...stack, current]); navigate(page.next!) } : undefined,
    previous: stack.length ? () => { navigate(stack[stack.length - 1]); setStack(stack.slice(0, -1)) } : undefined,
  }
}

function PageState({ data, empty, children }: {
  data: ReturnType<typeof usePage<unknown>>; empty: string; children: ReactNode
}) {
  if (data.waiting) return <p role="status">Загрузка…</p>
  if (data.error) return <div className="notice" role="status"><p>{data.error}</p><button onClick={data.retry}>Повторить</button></div>
  return <>
    {data.page?.items.length ? children : <p>{empty}</p>}
    {(data.previous || data.next) && <div className="pagination">
      <button disabled={!data.previous} onClick={data.previous}>Назад</button>
      <button disabled={!data.next} onClick={data.next}>Дальше</button>
    </div>}
  </>
}

function PlaylistGrid({ api, select }: { api: SpotifyApi; select: (playlist: Playlist) => void }) {
  const data = usePage<Playlist>('me/playlists?limit=20', api)
  return <PageState data={data} empty="Spotify не вернул плейлисты.">
    <ul className="playlist-grid">{data.page?.items.filter(Boolean).map(playlist => <li key={playlist.id}>
      <button onClick={() => select(playlist)}>
        <Cover src={playlist.images?.[0]?.url} size={64} />
        <strong>{playlist.name}</strong>
      </button>
    </li>)}</ul>
  </PageState>
}

type TrackHandlers = {
  canPlay: boolean; play: (selection: PlaySelection, track?: Track) => void
  currentUri?: string; linkedUri?: string; playing: boolean
}

const OpenArtist = createContext<(artist: ArtistCredit & { id: string }) => void>(() => {})

function ArtistNames({ artists, fallback }: { artists?: ArtistCredit[]; fallback?: string }) {
  const open = useContext(OpenArtist)
  if (!artists?.length) return <span className="artist-names">{fallback}</span>
  return <span className="artist-names">{artists.map((artist, index) => {
    const id = artistId(artist)
    return <span key={index}>{index > 0 && ', '}{id
      ? <button className="artist-name" type="button" onClick={() => open({ ...artist, id })}>{artist.name}</button>
      : artist.name}</span>
  })}</span>
}

function TrackRow({ track, handlers, playlist, following, blocked = false, actions, position, coverSize = 64 }: {
  track: Track; handlers: TrackHandlers; playlist?: PlaySelection['playlist']; following?: string[] | (() => string[])
  blocked?: boolean; actions?: ReactNode; position?: number; coverSize?: number
}) {
  const link = spotifyLink(track.uri, track.external_urls?.spotify)
  const available = !blocked && playable(track)
  const current = track.uri === handlers.currentUri || track.uri === handlers.linkedUri
  return <li className="track-row" data-current={current}>
    <div className="row-play">
      <button className="row-play-target" disabled={!handlers.canPlay || !available} aria-label={`Включить: ${track.name}`}
        title={available ? undefined : 'Трек недоступен для запуска'}
        onClick={() => handlers.play({ uri: track.uri, playlist, following: typeof following === 'function' ? following() : following }, track)} />
      <span className="row-indicator" aria-hidden="true">
        {position !== undefined && <span className="liked-row-number">{position.toLocaleString('ru-RU')}</span>}
        <Icon name={current && handlers.playing ? 'player' : 'play'} />
      </span>
      <Cover src={track.album?.images?.[0]?.url} size={coverSize} />
      <span className="metadata">
        <strong>{track.name}</strong>
        <ArtistNames artists={track.artists} fallback={available ? undefined : 'Недоступно для запуска'} />
      </span>
    </div>
    {position !== undefined && <span className="liked-row-album" title={track.album?.name}>{track.album?.name || '—'}</span>}
    <div className="track-actions">
      {actions}
      {typeof track.duration_ms === 'number' && <span className="track-duration">{timecode(track.duration_ms)}</span>}
      {link && <a className="icon-button track-link" href={link} target="_blank" rel="noreferrer"
        title="Открыть в Spotify" aria-label={`Открыть в Spotify: ${track.name}`}><Icon name="more" /></a>}
    </div>
  </li>
}

function PlaylistTracks({ api, playlist, handlers }: { api: SpotifyApi; playlist: Playlist; handlers: TrackHandlers }) {
  const data = usePage<PlaylistEntry>(
    `playlists/${encodeURIComponent(playlist.id)}/items?limit=20`,
    api,
    'Spotify ограничивает просмотр плейлистов. Можно открыть содержимое своего плейлиста или того, где у аккаунта есть доступ соавтора.',
  )
  const link = spotifyLink(playlist.uri, playlist.external_urls?.spotify)
  return <>
    <div className="section-title"><h2>{playlist.name}</h2>{link && <a href={link} target="_blank" rel="noreferrer">Открыть в Spotify ↗</a>}</div>
    <PageState data={data} empty="В плейлисте пока нет композиций.">
      <ul className="list">
        {data.page?.items.map((entry, index) => {
          const track = entry?.item ?? entry?.track
          const position = (data.page?.offset ?? 0) + index
          return track?.type === 'track'
            ? <TrackRow key={position} track={track} handlers={handlers} playlist={{ uri: playlist.uri, position }} blocked={entry?.is_local} />
            : <li className="unavailable" key={position}>{track?.name || 'Композиция недоступна'} <small>• запуск недоступен</small></li>
        })}
      </ul>
    </PageState>
  </>
}

const gallerySoundKey = 'atmosphere.gallery-sound'
const galleryRadius = 2
const likedQueueLimit = 99

function LikedGallery({ tracks, handlers, total, hasMore, loadMore, renderActions }: {
  tracks: Track[]; handlers: TrackHandlers; total?: number; hasMore: boolean; loadMore: () => void
  renderActions: (track: Track) => ReactNode
}) {
  const [selection, select] = useState<{ uri: string; index: number }>()
  const [sound, setSound] = useState(() => {
    try { return localStorage.getItem(gallerySoundKey) !== 'off' } catch { return true }
  })
  const stage = useRef<HTMLDivElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const wheel = useRef({ sum: 0, last: 0, switched: -Infinity })
  const synced = tracks.findIndex(track => track.uri === handlers.currentUri || track.uri === handlers.linkedUri)
  const match = synced >= 0 && handlers.canPlay ? synced : tracks.findIndex(track => track.uri === selection?.uri)
  const count = tracks.length
  const last = count - 1
  const index = match >= 0 ? match : Math.min(selection?.index ?? 0, last)
  const track = tracks[index]
  const { play, canPlay: ready } = handlers

  useEffect(() => {
    if (hasMore && index >= last - galleryRadius - 1) loadMore()
  }, [hasMore, index, last, loadMore])

  const choose = useCallback((next: number) => {
    if (hasMore && next >= count) return
    if (count < 2) return
    const direction = next < index ? -1 : 1
    let target = (next + count) % count
    while (target !== index && !playable(tracks[target])) {
      if (hasMore && direction > 0 && target === last) {
        loadMore()
        return
      }
      target = (target + direction + count) % count
    }
    if (target === index) return
    const nextTrack = tracks[target]
    if (!playable(nextTrack)) return
    if (ready) play({ uri: nextTrack.uri, following: followingTracks(tracks, target, likedQueueLimit) }, nextTrack)
    select({ uri: nextTrack.uri, index: target })
    if (sound && audio.current) {
      audio.current.volume = 0.72
      audio.current.currentTime = 0
      void audio.current.play().catch(() => { /* Sound is optional if the browser blocks it. */ })
    }
  }, [count, hasMore, index, last, loadMore, play, ready, sound, tracks])

  useEffect(() => {
    const element = stage.current
    if (!element) return
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) return
      const state = wheel.current
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
      const now = performance.now()
      const direction = Math.sign(delta)
      const next = index + direction
      if (now - state.last > 160 || Math.sign(state.sum) !== direction) state.sum = 0
      state.last = now
      if (!direction || count < 2) return
      event.preventDefault()
      state.sum += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 80 : 1)
      if (Math.abs(state.sum) < 28 || now - state.switched < 165) return
      state.sum = 0
      state.switched = now
      choose(next)
    }
    element.addEventListener('wheel', scroll, { passive: false })
    return () => element.removeEventListener('wheel', scroll)
  }, [choose, count, index])

  if (index < 0) return null
  const left = Math.min(galleryRadius, Math.floor((count - 1) / 2))
  const right = Math.min(galleryRadius, hasMore ? last - index : Math.ceil((count - 1) / 2))
  const canPlay = handlers.canPlay && playable(track)
  const link = spotifyLink(track.uri, track.external_urls?.spotify)

  return <section className="liked-gallery" aria-label="Галерея обложек"
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!direction) return
      if (event.target instanceof Element && event.target.closest('.liked-tile')) {
        const nextTile = stage.current?.querySelector<HTMLButtonElement>(`[data-slot="${direction}"]`)
        nextTile?.focus({ preventScroll: true })
      }
      event.preventDefault()
      choose(index + direction)
    }}>
    <audio ref={audio} src={coverSwitchSound} preload="auto" aria-hidden="true" />
    <div ref={stage} className="liked-stage" data-gallery-gesture
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return
        dragged.current = false
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
      }}
      onPointerMove={event => {
        const start = drag.current
        if (!start || start.id !== event.pointerId || start.moved) return
        const dx = Math.abs(event.clientX - start.x)
        const dy = Math.abs(event.clientY - start.y)
        if (dx < 12 || dx < dy * 1.3) return
        start.moved = true
        dragged.current = true
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerUp={event => {
        const start = drag.current
        if (!start || start.id !== event.pointerId) return
        drag.current = null
        const dx = event.clientX - start.x
        const dy = event.clientY - start.y
        if (Math.abs(dx) >= 38 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          dragged.current = true
          choose(index + (dx < 0 ? 1 : -1))
        }
      }}
      onPointerLeave={() => { if (!drag.current?.moved) drag.current = null }}
      onPointerCancel={() => { drag.current = null }}
      onClickCapture={event => {
        if (dragged.current && event.detail > 0) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}>
      {Array.from({ length: left + right + 1 }, (_, position) => {
        const distance = position - left
        const itemIndex = (index + distance + count) % count
        const item = tracks[itemIndex]
        const active = distance === 0
        const title = active ? `Включить: ${item.name}` : `Выбрать: ${item.name}`
        return <button key={item.uri + ':' + itemIndex} className="liked-tile" type="button" draggable={false}
          data-slot={distance} aria-label={title} aria-current={active ? 'true' : undefined}
          aria-disabled={active && !canPlay ? true : undefined}
          title={active && !canPlay ? 'Трек пока недоступен для запуска' : title}
          onDragStart={event => event.preventDefault()}
          onClick={() => {
            if (!active) choose(itemIndex)
            else if (canPlay) {
              handlers.play({ uri: item.uri, following: followingTracks(tracks, index, likedQueueLimit) }, item)
            }
          }}>
          <Cover src={item.album?.images?.[0]?.url} eager size={96} />
          {active && <span className="liked-tile-signal"><Icon name={handlers.playing && (item.uri === handlers.currentUri || item.uri === handlers.linkedUri) ? 'player' : 'play'} /></span>}
        </button>
      })}
    </div>
    <div className="liked-gallery-deck">
      <IconButton icon="back" label="Предыдущая обложка" disabled={count < 2} onClick={() => choose(index - 1)} />
      <div className="liked-gallery-caption" aria-live="polite" aria-atomic="true">
        <h3 title={track.name}>{track.name}</h3>
        <p><ArtistNames artists={track.artists} fallback="Исполнитель неизвестен" /></p>
        <p className="liked-gallery-position">{(index + 1).toLocaleString('ru-RU')} / {(total ?? tracks.length).toLocaleString('ru-RU')}</p>
      </div>
      <IconButton icon="forward" label="Следующая обложка" disabled={count < 2 || (hasMore && index === last)} onClick={() => choose(index + 1)} />
    </div>
    <div className="liked-gallery-actions">
      <IconButton icon="volume" label="Звук переключения обложек" active={sound}
        onClick={() => {
          const next = !sound
          setSound(next)
          try { localStorage.setItem(gallerySoundKey, next ? 'on' : 'off') } catch { /* Use the session setting. */ }
        }} />
      {renderActions(track)}
      {link && <a className="icon-button track-link" href={link} target="_blank" rel="noreferrer"
        title="Открыть в Spotify" aria-label={`Открыть в Spotify: ${track.name}`}><Icon name="more" /></a>}
    </div>
  </section>
}

function LikedTracks({ api, handlers, revision }: {
  api: SpotifyApi; handlers: TrackHandlers; revision: number
}) {
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [list, setList] = useState(false)
  const pane = useRef<HTMLDivElement>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  const scrollPosition = useRef(0)
  const { tracks, total, loading, error, hasMore, loadMore, removeLoaded, retry } = useLikedLibrary(api, revision, pending !== null)

  useEffect(() => {
    const target = sentinel.current
    const root = pane.current
    if (!list || !hasMore || loading || error || !target || !root) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore()
    }, { root, rootMargin: '0px 0px 220px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [list, hasMore, loading, error, loadMore])

  useEffect(() => {
    if (!tracks.length && hasMore && !loading && !error) loadMore()
  }, [tracks.length, hasMore, loading, error, loadMore])

  // Warm the next page once, without walking the entire library.
  useEffect(() => {
    if (tracks.length === 50 && hasMore && !loading && !error) loadMore()
  }, [tracks.length, hasMore, loading, error, loadMore])

  function toggleList() {
    const element = pane.current
    if (element && list) scrollPosition.current = element.scrollTop
    setList(!list)
    requestAnimationFrame(() => { if (element) element.scrollTop = list ? 0 : scrollPosition.current })
  }

  async function remove(track: Track) {
    setPending(track.uri)
    setNotice('')
    try {
      await api.removeTrack(track.uri)
      removeLoaded(track.uri)
    } catch (failure) {
      setNotice(errorMessage(failure, 'Не удалось убрать трек из любимых.'))
    } finally {
      setPending(null)
    }
  }

  const removeAction = (track: Track) => canSaveTrack(track) && <IconButton icon="heart"
    className="heart-button" label={`Убрать из любимых: ${track.name}`} active disabled={pending !== null}
    onClick={() => { void remove(track) }} />

  return <>
    <ScreenTitle name="Любимые треки" icon="heart" detail={total === undefined ? undefined : trackCount(total)}
      action={tracks.length > 0 && <button className="liked-view-switch" type="button" aria-pressed={list} onClick={toggleList}>
        <Icon name="playlists" /> Список
      </button>} />
    <div ref={pane} className="pixel-pane liked-pane">
      {notice && <p role="alert" className="notice">{notice}</p>}
      {tracks.length > 0 && <>
        <Activity mode={list ? 'hidden' : 'visible'}>
          <LikedGallery tracks={tracks} handlers={handlers} total={total} hasMore={hasMore} loadMore={loadMore}
            renderActions={removeAction} />
        </Activity>
        {list && <>
          <div className="liked-list-header" aria-hidden="true">
            <span>#</span><span>Трек</span><span>Альбом</span><span>Время</span>
          </div>
          <ul className="list liked-list" aria-label="Любимые треки">
            {tracks.map((track, index) => <TrackRow key={track.uri} track={track} position={index + 1} handlers={handlers}
              following={() => followingTracks(tracks, index, likedQueueLimit)} actions={removeAction(track)} />)}
          </ul>
          <div ref={sentinel} aria-hidden="true" />
        </>}
      </>}
      {loading && <p className="liked-load-status" role="status">{tracks.length ? 'Подгружаем треки…' : 'Загружаем любимые треки…'}</p>}
      {error && <div className="notice liked-load-status" role="status"><p>{error}</p><button onClick={retry}>Повторить</button></div>}
      {!tracks.length && !loading && !error && !hasMore && <p>Здесь появятся треки, которые ты сохранишь из поиска или в Spotify.</p>}
    </div>
  </>
}

function trackCount(total: number) {
  const forms = { one: 'трек', few: 'трека', many: 'треков', other: 'трека', zero: 'треков', two: 'трека' }
  return `${total.toLocaleString('ru-RU')} ${forms[new Intl.PluralRules('ru-RU').select(total)]}`
}

function ScreenTitle({ name, icon, detail, id, action }: { name: string; icon: IconName; detail?: string; id?: string; action?: ReactNode }) {
  return <header className="pixel-heading" data-library={icon === 'heart'}>
    <h2 id={id}><Icon name={icon} />{name}</h2>
    {(detail || action) && <div className="screen-detail">{detail && <span>{detail}</span>}{action}</div>}
  </header>
}

function SearchTracks({ tracks, api, handlers, onSaved }: {
  tracks: Track[]; api: SpotifyApi; handlers: TrackHandlers; onSaved: () => void
}) {
  const [saved, setSaved] = useState<Set<string>>(new Set())
  const [pending, setPending] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState('')
  const [missingAccess, setMissingAccess] = useState(false)

  useEffect(() => {
    const uris = [...new Set(tracks.filter(canSaveTrack).map(track => track.uri))]
    if (!uris.length) return
    const controller = new AbortController()
    void api.savedStatus(uris, controller.signal).then(status => {
      if (!controller.signal.aborted) {
        setSaved(previous => {
          const next = new Set(previous)
          uris.forEach((uri, index) => { if (status[index]) next.add(uri); else next.delete(uri) })
          return next
        })
      }
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted && failure instanceof SpotifyError && failure.status === 403) {
        setMissingAccess(true)
      }
    })
    return () => controller.abort()
  }, [api, tracks])

  async function save(track: Track) {
    const { uri, name } = track
    setNotice('')
    setPending(previous => new Set(previous).add(uri))
    try {
      await api.saveTrack(uri)
      setSaved(previous => new Set(previous).add(uri))
      setNotice(`Трек «${name}» добавлен в любимые.`)
      onSaved()
    } catch (failure) {
      setNotice(failure instanceof SpotifyError && failure.status === 403
        ? libraryAccessMessage : errorMessage(failure, 'Не удалось сохранить трек. Попробуй ещё раз.'))
    } finally {
      setPending(previous => {
        const next = new Set(previous)
        next.delete(uri)
        return next
      })
    }
  }

  return <>
    {missingAccess && <p className="notice" role="status">{libraryAccessMessage}</p>}
    <p className="save-notice" role="status">{notice}</p>
    <ul className="list">{tracks.map((track, index) => {
      const isSaved = saved.has(track.uri)
      const saving = pending.has(track.uri)
      const label = isSaved ? 'В любимых' : saving ? 'Сохраняется' : 'Добавить в любимые'
      return <TrackRow key={track.uri + index} track={track} handlers={handlers} following={followingTracks(tracks, index)} actions={canSaveTrack(track)
        ? <button className="icon-button heart-button" aria-pressed={isSaved} disabled={isSaved || saving || missingAccess} title={label}
            aria-label={`${label}: ${track.name}`} onClick={() => { void save(track) }}>{saving ? '…' : <Icon name="heart" />}</button>
        : undefined} />
    })}</ul>
  </>
}

function Search({ api, handlers, onSaved }: {
  api: SpotifyApi; handlers: TrackHandlers; onSaved: () => void
}) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ query: string; page: Page<Track> | null; error: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [offset, setOffset] = useState(0)
  const term = query.trim()
  const matching = result?.query === term ? result : null

  useEffect(() => {
    if (!term) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void api.search(term, controller.signal, offset).then(result => {
        if (!controller.signal.aborted) setResult({ query: term, page: { ...result.tracks, items: result.tracks.items.filter(Boolean) }, error: '' })
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ query: term, page: null, error: errorMessage(error, 'Не удалось выполнить поиск.') })
      })
    }, 350)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [api, attempt, offset, term])

  function navigate(nextOffset: number) {
    setResult(null)
    setOffset(nextOffset)
  }

  return <>
    <ScreenTitle id="search-title" name="Поиск по Spotify" icon="search" />
    <section className="pixel-pane clipped" aria-labelledby="search-title">
    <label className="sr-only" htmlFor="search">Название трека или исполнитель</label>
    <input id="search" name="query" type="search" autoComplete="off" maxLength={200} spellCheck={false} value={query} placeholder="Название трека или исполнитель…"
      onChange={event => {
        if (event.currentTarget.value.trim() !== term) navigate(0)
        setQuery(event.currentTarget.value)
      }} />
    {!term ? <p className="hint">Введи название трека или имя исполнителя.</p>
      : !matching ? <p role="status">Ищем в Spotify…</p>
      : matching.error ? <div className="notice" role="status"><p>{matching.error}</p><button onClick={() => { setResult(null); setAttempt(value => value + 1) }}>Повторить</button></div>
      : matching.page && <>
        {matching.page.items.length
          ? <SearchTracks key={term + ':' + offset} tracks={matching.page.items} api={api} handlers={handlers} onSaved={onSaved} />
          : <p role="status">Совпадений нет.</p>}
        {(offset > 0 || matching.page.next) && <div className="pagination">
          <button disabled={offset === 0} onClick={() => navigate(Math.max(0, offset - searchPageSize))}>Назад</button>
          <button disabled={!matching.page.next} onClick={() => navigate(offset + searchPageSize)}>Дальше</button>
        </div>}
      </>}
  </section>
  </>
}

function Slider({ name, max, value, disabled, commit }: {
  name: string; max: number; value: number; disabled: boolean; commit: (value: number) => void
}) {
  const [draft, setDraft] = useState<number | null>(null)
  function finish() {
    if (draft !== null && !disabled) commit(draft)
    setDraft(null)
  }
  return <input type="range" min={0} max={Math.max(1, max)} value={draft ?? value} aria-label={name}
    style={{ '--range-position': ((draft ?? value) / Math.max(1, max) * 100) + '%' } as CSSProperties}
    disabled={disabled} onChange={event => setDraft(Number(event.currentTarget.value))}
    onPointerUp={finish} onKeyUp={finish} onBlur={finish} onPointerCancel={() => setDraft(null)} />
}

function timecode(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

type NowPlaying = { uri: string; name: string; artists: string; artistCredits?: ArtistCredit[]; cover?: string; duration: number; position: number }
type PlaybackSnapshot = ReturnType<AtmospherePlayer['getSnapshot']>

function readLastTrack(key?: string): NowPlaying | null {
  if (!key) return null
  try {
    const track = JSON.parse(localStorage.getItem(key) ?? 'null') as NowPlaying | null
    if (track && /^spotify:track:[A-Za-z0-9]+$/.test(track.uri) && typeof track.name === 'string'
      && typeof track.artists === 'string' && Number.isFinite(track.duration) && track.duration > 0
      && Number.isFinite(track.position) && track.position >= 0 && track.position < track.duration) return track
  } catch {
    // Storage can be disabled or cleared between sessions.
  }
  return null
}

function fromPlayback(state: Spotify.PlaybackState, sampledAt: number): NowPlaying | null {
  const track = state.track_window?.current_track
  if (!track?.name || !track.uri) return null
  return {
    uri: track.uri, name: track.name, artists: track.artists?.map(artist => artist.name).join(', ') || '',
    artistCredits: track.artists, cover: track.album?.images?.[0]?.url, duration: state.duration,
    position: Math.min(Math.max(0, state.duration - 1), Math.floor(positionAt(state, sampledAt, performance.now()))),
  }
}

function useLastTrack(engine: AtmospherePlayer, state: Spotify.PlaybackState | null, accountId: string) {
  const storageKey = accountId ? 'atmosphere.last-track.' + accountId : undefined
  const [fallback, setFallback] = useState<{ key?: string; track: NowPlaying } | null>(null)

  useEffect(() => {
    function remember() {
      const { state, sampledAt } = engine.getSnapshot()
      if (!state || state.loading) return
      const track = fromPlayback(state, sampledAt)
      if (!track || !/^spotify:track:[A-Za-z0-9]+$/.test(track.uri) || track.duration <= 0) return
      if (storageKey) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(track))
        } catch {
          // Playback remains available when the browser blocks storage.
        }
      }
      setFallback({ key: storageKey, track })
    }

    remember()
    window.addEventListener('pagehide', remember)
    return () => window.removeEventListener('pagehide', remember)
  }, [engine, state, storageKey])

  const stored = useMemo(() => readLastTrack(storageKey), [storageKey])
  return fallback?.key === storageKey && fallback ? fallback.track : stored
}

function Progress({ engine, state, sampledAt, enabled, track }: {
  engine: AtmospherePlayer; state: Spotify.PlaybackState | null; sampledAt: number; enabled: boolean; track: NowPlaying | null
}) {
  const [time, setTime] = useState(0)
  useEffect(() => {
    if (!state || state.paused || state.loading) return
    const interval = window.setInterval(() => setTime(performance.now()), 200)
    return () => window.clearInterval(interval)
  }, [state])
  const position = state ? positionAt(state, sampledAt, time) : track?.position ?? 0
  const duration = state?.duration ?? track?.duration ?? 0
  return <div className="progress">
    <span>{timecode(position)}</span>
    <Slider name="Позиция в треке" value={Math.round(position)} max={duration}
      disabled={!enabled || !canCommand(state, 'seek')} commit={value => { void engine.command('seek', value) }} />
    <span>{timecode(duration)}</span>
  </div>
}

function Transport({ engine, snapshot, track }: {
  engine: AtmospherePlayer; snapshot: PlaybackSnapshot; track: NowPlaying | null
}) {
  const { status, busy, state } = snapshot
  const enabled = status === 'ready' && !busy && !snapshot.pendingUri
  const toggle = state && !state.paused ? 'pause' : 'resume'
  const repeat = state?.repeat_mode ?? 0
  const label = toggle === 'pause' ? 'Пауза' : 'Продолжить'

  function togglePlayback() {
    if (state) void engine.command(toggle)
    else if (track) void engine.play({ uri: track.uri, positionMs: track.position })
  }

  return <div className="transport-buttons">
    <IconButton icon="shuffle" label="Перемешать" active={state?.shuffle ?? false}
      disabled={!enabled || !state || state.disallows?.toggling_shuffle} onClick={() => { void engine.playbackMode('shuffle') }} />
    <IconButton icon="previous" label="Предыдущий трек"
      disabled={status !== 'ready' || !canCommand(state, 'previous')} onClick={() => engine.skip('previous')} />
    <IconButton icon={toggle === 'pause' ? 'pause' : 'play'} label={snapshot.pendingUri ? 'Запускаем трек…' : label} className="main-transport"
      disabled={!enabled || (state ? !canCommand(state, toggle) : !track)} onClick={togglePlayback}>
      {snapshot.pendingUri && <span className="pending-dots" aria-hidden="true">•••</span>}
    </IconButton>
    <IconButton icon="next" label="Следующий трек"
      disabled={status !== 'ready' || !canCommand(state, 'next')} onClick={() => engine.skip('next')} />
    <IconButton icon="repeat" label={['Повтор выключен', 'Повтор очереди', 'Повтор трека'][repeat]} active={repeat !== 0}
      disabled={!enabled || !state || (repeat === 0 ? state.disallows?.toggling_repeat_context : repeat === 1 ? state.disallows?.toggling_repeat_track : false)}
      onClick={() => { void engine.playbackMode('repeat') }}>{repeat === 2 && <span className="repeat-one">1</span>}</IconButton>
  </div>
}

function Volume({ engine, snapshot }: { engine: AtmospherePlayer; snapshot: PlaybackSnapshot }) {
  const volume = Math.round(snapshot.volume * 100)
  return <div className="volume">
    <Icon name="volume" />
    <Slider name="Громкость" max={100} value={volume} disabled={snapshot.status !== 'ready' || snapshot.busy}
      commit={value => { void engine.setVolume(value / 100) }} />
    <output>{volume}%</output>
  </div>
}

function PlaybackNotice({ snapshot, engine }: { snapshot: PlaybackSnapshot; engine: AtmospherePlayer }) {
  if (!snapshot.error && snapshot.status === 'ready') return null
  return <div className="playback-notice" role="status">
    <span>{snapshot.error || 'Подключение к Spotify…'}</span>
    {snapshot.status === 'error' && <button onClick={() => { void engine.connect() }}>Переподключить</button>}
  </div>
}

function PlayerPanel({ engine, snapshot, track, genre, open }: {
  engine: AtmospherePlayer; snapshot: PlaybackSnapshot; track: NowPlaying | null; genre?: GenreResult; open: () => void
}) {
  const link = track && spotifyLink(track.uri)
  const playing = Boolean(!snapshot.pending && snapshot.state && !snapshot.state.paused && !snapshot.state.loading)
  return <footer className="mini-player clipped" aria-busy={!!snapshot.pendingUri} aria-label="Мини-плеер">
    <PlaybackNotice snapshot={snapshot} engine={engine} />
    <div className="mini-player-row">
      <div className="playing">
        <button className="art-button" onClick={open} aria-label="Открыть проигрыватель" title="Открыть проигрыватель"><Cover src={track?.cover} eager size={64} /></button>
        <div className="metadata">
          {link ? <a href={link} target="_blank" rel="noreferrer" title={track.name}>{track.name}</a> : <strong>Трек не выбран</strong>}
          {track && <ArtistNames artists={track.artistCredits} fallback={track.artists} />}
          <GenreBadge result={genre} />
        </div>
      </div>
      <Transport engine={engine} snapshot={snapshot} track={track} />
      <div className="mini-levels"><Equalizer active={playing} compact /><Volume engine={engine} snapshot={snapshot} /></div>
      <Progress key={track?.uri} engine={engine} state={snapshot.pending ? null : snapshot.state} sampledAt={snapshot.sampledAt} track={track} enabled={!snapshot.busy && snapshot.status === 'ready'} />
    </div>
  </footer>
}

const playerDiscs = Object.values(import.meta.glob<string>('./discs/*.webp', {
  eager: true, import: 'default', query: '?url&no-inline',
}))

function FullPlayer({ engine, snapshot, track, genre, disc, findMusic }: {
  engine: AtmospherePlayer; snapshot: PlaybackSnapshot; track: NowPlaying | null; genre?: GenreResult; disc: string; findMusic: () => void
}) {
  const link = track && spotifyLink(track.uri)
  const playing = Boolean(!snapshot.pending && snapshot.state && !snapshot.state.paused && !snapshot.state.loading)
  return <section className="full-player" aria-busy={!!snapshot.pendingUri} aria-label="Проигрыватель">
    <PlaybackNotice snapshot={snapshot} engine={engine} />
    <div className="full-art">
      <img className="vinyl" src={disc} alt="" data-active={playing} width={88} height={88} />
      <div className="full-cover"><Cover src={track?.cover} eager size={96} /></div>
    </div>
    <div className="full-metadata">
      <h2>{link ? <a href={link} target="_blank" rel="noreferrer">{track.name}</a> : 'Трек не выбран'}</h2>
      {track ? <p><ArtistNames artists={track.artistCredits} fallback={track.artists} /></p> : <button onClick={findMusic}>Открыть любимые треки</button>}
      <GenreBadge result={genre} />
    </div>
    <div className="full-timeline">
      <Equalizer active={playing} />
      <Progress key={track?.uri} engine={engine} state={snapshot.pending ? null : snapshot.state} sampledAt={snapshot.sampledAt} track={track} enabled={!snapshot.busy && snapshot.status === 'ready'} />
    </div>
    <Transport engine={engine} snapshot={snapshot} track={track} />
  </section>
}

function useArtistCatalog<T>(load: (signal: AbortSignal, next?: string) => Promise<Page<T>>) {
  const [request, setRequest] = useState<{ next?: string }>({})
  const [result, setResult] = useState<{ request: typeof request; error?: string }>()
  const [page, setPage] = useState<Page<T>>()

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal, request.next).then(nextPage => {
      if (controller.signal.aborted) return
      setPage(previous => request.next && previous
        ? { ...nextPage, items: [...previous.items, ...nextPage.items] }
        : nextPage)
      setResult({ request })
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setResult({ request, error: errorMessage(failure, 'Не удалось загрузить список.') })
    })
    return () => controller.abort()
  }, [load, request])

  const waiting = result?.request !== request
  const error = waiting ? undefined : result.error
  const next = page?.next
  return {
    items: page?.items ?? [], total: page?.total, waiting, error,
    more: next ? () => setRequest({ next }) : undefined,
    retry: () => setRequest({ ...request }),
  }
}

function ArtistCatalogList({ data, empty, more, children }: {
  data: ReturnType<typeof useArtistCatalog<unknown>>; empty: string; more: string; children?: ReactNode
}) {
  return <>
    {children}
    <div className="artist-list-status" aria-live="polite">
      {data.waiting ? <p>Загрузка…</p> : data.error ? <p>{data.error}</p> : !children && <p>{empty}</p>}
    </div>
    {data.error && <button className="artist-more" onClick={data.retry}>Повторить</button>}
    {data.more && !data.error && <button className="artist-more" aria-disabled={data.waiting}
      onClick={() => { if (!data.waiting) data.more?.() }}>{more}</button>}
  </>
}

const artistQueueLimit = 49

function CatalogTracks({ tracks, handlers }: { tracks: Track[]; handlers: TrackHandlers }) {
  return <ul className="list artist-tracks">{tracks.map((track, index) =>
    <TrackRow key={track.uri + ':' + index} track={track} handlers={handlers} coverSize={24}
      following={() => followingTracks(tracks, index).slice(0, artistQueueLimit)} />
  )}</ul>
}

function ArtistFacts({ id, data, release }: {
  id: string; data: ReturnType<typeof useArtistCatalog<Album>>; release?: Album
}) {
  const isJxdn = id === '6Y64EaNqpqcZYTgs4c76gF' || id === '6LP3XoLzeYXRGWjTfqEhqZ'
  const total = data.total ?? (!data.waiting && !data.error && !data.more ? data.items.length : undefined)
  const showRelease = release && (!isJxdn || release.name.toLowerCase() !== 'tell me about tomorrow')
  const year = release?.release_date?.slice(0, 4)

  return <section className="artist-facts" aria-labelledby="artist-facts-title">
    <span className="artist-frame-pixel" aria-hidden="true" />
    <span className="artist-frame-pixel" aria-hidden="true" />
    <h3 id="artist-facts-title">Об исполнителе</h3>
    {isJxdn && <p>Джейден Хосслер записывает поп-панк под именем jxdn. Дебютный альбом <span translate="no">Tell Me About Tomorrow</span> (2021) спродюсировал Трэвис Баркер.</p>}
    {(total !== undefined || showRelease) && <dl className="artist-facts-list">
      {total !== undefined && <div><dt>Релизов в каталоге</dt><dd>{total.toLocaleString('ru-RU')}</dd></div>}
      {showRelease && <div><dt>Из дискографии</dt><dd><span translate="no">{release.name}</span>{year && ` · ${year}`}</dd></div>}
    </dl>}
    {!isJxdn && total === undefined && !release && <p role="status">{data.waiting ? 'Загружаем данные…' : 'Сведения об исполнителе недоступны.'}</p>}
  </section>
}

function ArtistReleases({ data, releases, api, handlers }: {
  data: ReturnType<typeof useArtistCatalog<Album>>; releases: Album[]; api: SpotifyApi; handlers: TrackHandlers
}) {
  const [albumId, setAlbumId] = useState<string>()

  return <section className="artist-releases" aria-labelledby="artist-releases">
    <h3 className="artist-section-title" id="artist-releases">Альбомы и синглы</h3>
    <ArtistCatalogList data={data} empty="Spotify не вернул альбомы и синглы." more="Загрузить ещё релизы">
      {releases.length ? <ul className="artist-albums">{releases.map(release => {
        const expanded = albumId === release.id
        const panelId = `artist-album-${release.id}`
        return <li key={release.id}>
          <button type="button" aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
            onClick={() => setAlbumId(expanded ? undefined : release.id)}>
            <Cover src={release.images?.[0]?.url} size={26} />
            <strong>{release.name}</strong>
            <small>{release.release_date?.slice(0, 4)}</small>
            <span className="artist-album-chevron"><Icon name="forward" /></span>
          </button>
          {expanded && <div className="artist-album-tracks" id={panelId}>
            <a href={spotifyLink(release.uri, release.external_urls?.spotify)} target="_blank" rel="noreferrer">Релиз в Spotify ↗</a>
            <AlbumTracks album={release} api={api} handlers={handlers} />
          </div>}
        </li>
      })}</ul> : null}
    </ArtistCatalogList>
  </section>
}

function AlbumTracks({ album, api, handlers }: { album: Album; api: SpotifyApi; handlers: TrackHandlers }) {
  const load = useCallback((signal: AbortSignal, next?: string) =>
    api.request<Page<Track>>(next ?? `albums/${album.id}/tracks?limit=20`, { signal }), [album.id, api])
  const data = useArtistCatalog(load)
  const tracks = data.items.filter(Boolean).map(track => ({ ...track, album }))
  return <ArtistCatalogList data={data} empty="Spotify не вернул треки этого релиза." more="Загрузить ещё треки релиза">
    {tracks.length ? <CatalogTracks tracks={tracks} handlers={handlers} /> : null}
  </ArtistCatalogList>
}

function ArtistProfile({ artist, api, handlers }: {
  artist: ArtistCredit & { id: string }; api: SpotifyApi; handlers: TrackHandlers
}) {
  const [profile, setProfile] = useState<Artist | null>(null)
  const [profileError, setProfileError] = useState('')
  const [profileAttempt, retryProfile] = useState(0)
  const { id, name } = artist

  useEffect(() => {
    const controller = new AbortController()
    void api.request<Artist>(`artists/${id}`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setProfile(result)
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setProfileError(errorMessage(failure, 'Не удалось загрузить профиль.'))
    })
    return () => controller.abort()
  }, [api, id, profileAttempt])

  const load = useCallback(async (signal: AbortSignal, next?: string) => {
    const result = next
      ? await api.request<{ tracks: Page<Track> }>(next, { signal })
      : await api.search(`artist:"${name.replaceAll('"', '')}"`, signal)
    return { ...result.tracks, items: result.tracks.items.filter(track =>
      track?.artists?.some(credit => artistId(credit) === id)) }
  }, [api, id, name])
  const data = useArtistCatalog(load)
  const tracks = Array.from(new Map(data.items.map(track => [track.uri, track])).values())
  const loadReleases = useCallback((signal: AbortSignal, next?: string) =>
    api.request<Page<Album>>(next ?? `artists/${id}/albums?include_groups=album,single&limit=10`, { signal }), [api, id])
  const releaseData = useArtistCatalog(loadReleases)
  const releases = Array.from(new Map(releaseData.items.filter(Boolean).map(release => [release.id, release])).values())
  const featuredRelease = releases.find(release => release.name && release.release_date)
  const firstPlayable = tracks.findIndex(playable)
  const artistName = profile?.name ?? name
  const portrait = profile?.images?.[0]?.url

  return <section className="pixel-pane artist-pane" aria-labelledby="artist-title" data-gallery-gesture>
    <div className="artist-layout">
      <div className="artist-portrait">
        <div className="artist-photo" role={portrait ? 'img' : undefined} aria-label={portrait ? `Фото ${artistName}` : undefined}>
          <Cover src={portrait} size={112} eager portrait />
        </div>
      </div>
      <div className="artist-summary">
        <header className="artist-intro">
          <h2 id="artist-title" translate="no">{artistName}</h2>
          <button className="artist-play clipped" disabled={!handlers.canPlay || firstPlayable < 0}
            onClick={() => handlers.play({ uri: tracks[firstPlayable].uri, following: followingTracks(tracks, firstPlayable).slice(0, artistQueueLimit) })}>
            <Icon name="play" /> Слушать
          </button>
          {profileError && <div className="notice" role="status"><p>{profileError}</p>
            <button onClick={() => { setProfileError(''); retryProfile(value => value + 1) }}>Повторить</button>
          </div>}
        </header>
        <ArtistFacts id={id} data={releaseData} release={featuredRelease} />
      </div>
      <section className="artist-catalog" aria-labelledby="artist-tracks">
        <h3 className="artist-section-title" id="artist-tracks">Треки</h3>
        <ArtistCatalogList data={data} empty="Совпадений в каталоге нет. Треки можно открыть в альбомах." more="Загрузить ещё треки">
          {tracks.length ? <CatalogTracks tracks={tracks} handlers={handlers} /> : null}
        </ArtistCatalogList>
      </section>
      <ArtistReleases data={releaseData} releases={releases} api={api} handlers={handlers} />
    </div>
  </section>
}

const screens = [
  { id: 'liked', title: 'Любимые треки', icon: 'heart' },
  { id: 'player', title: 'Проигрыватель', icon: 'player' },
  { id: 'playlists', title: 'Плейлисты', icon: 'playlists' },
  { id: 'search', title: 'Поиск по Spotify', icon: 'search' },
  { id: 'artists', title: 'Исполнители', icon: 'artist' },
] as const
type Screen = (typeof screens)[number]['id']

function Workspace({ session, api, accountError, profile, accountId, logout, showIntro }: {
  session: SpotifySession; api: SpotifyApi; accountError: string; profile: string; accountId: string;
  logout: () => void; showIntro: boolean
}) {
  const [engine] = useState(() => new AtmospherePlayer(api, session))
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const lastTrack = useLastTrack(engine, snapshot.state, accountId)
  const live = snapshot.state
  const [artistGenres, setArtistGenres] = useGenrePreference('local')
  const [genreLookup, setGenreLookup] = useGenrePreference('lookup')
  const [genreColors, setGenreColors] = useGenrePreference('accent')
  const pending = snapshot.pending
  const genre = useCurrentGenre(pending ? null : live, artistGenres, genreLookup)
  const genreColor = genreAccent(genre, genreColors)
  const track: NowPlaying | null = pending ? {
    uri: pending.uri, name: pending.name, artistCredits: pending.artists,
    artists: pending.artists?.map(artist => artist.name).join(', ') || 'Исполнитель неизвестен',
    cover: pending.album?.images?.[0]?.url, duration: pending.duration_ms ?? 0, position: 0,
  } : live ? fromPlayback(live, snapshot.sampledAt) : lastTrack
  const [intro, setIntro] = useState(showIntro)
  const endIntro = useCallback(() => setIntro(false), [])
  const [screen, setScreen] = useState<Screen>('liked')
  const [previousScreen, setPreviousScreen] = useState<Screen>('liked')
  const [disc, setDisc] = useState('')
  const remainingDiscs = useRef(playerDiscs)
  const [epoch, setEpoch] = useState(0)
  const [selected, select] = useState<Playlist | null>(null)
  const [artist, setArtist] = useState<(ArtistCredit & { id: string }) | null>(null)
  const [artistOrigin, setArtistOrigin] = useState<Screen>('liked')
  const artistHeading = useRef<HTMLDivElement>(null)
  const artistFocusRequested = useRef(false)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const refreshLibrary = () => setLibraryRevision(value => value + 1)
  const settings = useRef<HTMLDialogElement>(null)
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const full = screen === 'player'
  const accent = useCoverAccent(full ? track?.cover : undefined)
  const index = screens.findIndex(item => item.id === screen)

  const navigate = useCallback((next: Screen) => {
    if (screen === next) return
    if (next === 'player') {
      setPreviousScreen(screen)
      const available = remainingDiscs.current.length ? remainingDiscs.current : playerDiscs
      const candidates = available.filter(asset => asset !== disc)
      const nextDisc = candidates[Math.floor(Math.random() * candidates.length)]
      remainingDiscs.current = available.filter(asset => asset !== nextDisc)
      setDisc(nextDisc)
    }
    setScreen(next)
    setEpoch(value => value + 1)
  }, [screen, disc])

  function openArtist(credit: ArtistCredit & { id: string }) {
    if (screen !== 'artists') setArtistOrigin(screen)
    artistFocusRequested.current = true
    setArtist(credit)
    navigate('artists')
  }

  useEffect(() => {
    if (screen === 'artists' && artistFocusRequested.current) {
      artistFocusRequested.current = false
      artistHeading.current?.focus()
    }
  }, [screen, artist])

  useEffect(() => {
    if (!full) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') navigate(previousScreen)
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [full, navigate, previousScreen])

  useEffect(() => {
    const online = () => { void engine.connect() }
    document.addEventListener('visibilitychange', engine.refresh)
    window.addEventListener('pageshow', engine.refresh)
    window.addEventListener('online', online)
    window.addEventListener('offline', engine.offline)
    online()
    return () => {
      document.removeEventListener('visibilitychange', engine.refresh)
      window.removeEventListener('pageshow', engine.refresh)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', engine.offline)
      engine.stop()
    }
  }, [engine])

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    const point = event.touches[0]
    touchStart.current = event.touches.length === 1 && !(event.target instanceof Element && event.target.closest('input, [data-gallery-gesture]'))
      ? { x: point.clientX, y: point.clientY } : null
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    const start = touchStart.current
    touchStart.current = null
    const point = event.changedTouches[0]
    if (!start || !point || event.touches.length) return
    const dx = point.clientX - start.x
    const dy = point.clientY - start.y
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return
    const next = screens[index + (dx < 0 ? 1 : -1)]
    if (next) navigate(next.id)
  }

  const handlers: TrackHandlers = {
    canPlay: engine.canSelect(),
    play: engine.play,
    currentUri: snapshot.pendingUri ?? track?.uri,
    linkedUri: snapshot.pendingUri ? undefined : live?.track_window.current_track.linked_from?.uri ?? undefined,
    playing: Boolean(!pending && live && !live.paused && !live.loading),
  }

  return <OpenArtist.Provider value={openArtist}><div className="pixel-app" data-full={full}
    style={{
      '--cover-color': full && accent ? accent : undefined,
      '--genre-accent': genreColor,
    } as CSSProperties}>
    <div className="pixel-shell" inert={intro}>
      <a className="skip" href="#main-content">К содержимому</a>
      <header className="pixel-top">
        <h1 className="pixel-brand">
          <img src={import.meta.env.BASE_URL + 'atmosphere-wordmark.webp'} alt="Atmosphere" width={2048} height={682} />
        </h1>
        {full ? <div className="full-header-controls">
          <Volume engine={engine} snapshot={snapshot} />
        </div> : <nav className="pixel-navigation" aria-label="Разделы">
            {screens.map(item => <IconButton key={item.id} icon={item.icon} label={item.title} active={screen === item.id}
              className="nav-tab" onClick={() => navigate(item.id)} />)}
          </nav>}
        <div className="pixel-utilities">
          <a className="pixel-spotify" href="https://open.spotify.com/" target="_blank" rel="noreferrer"><img src={import.meta.env.BASE_URL + 'spotify-white.svg'} alt="Spotify" width="69" /></a>
          {full ? <IconButton icon="close" label="Закрыть проигрыватель" onClick={() => navigate(previousScreen)} />
            : <IconButton icon="gear" label="Настройки" onClick={() => settings.current?.showModal()} />}
        </div>
      </header>
      <main className="pixel-workspace" id="main-content" tabIndex={-1}
        onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd} onTouchCancel={() => { touchStart.current = null }}>
        <Activity mode={screen === 'liked' ? 'visible' : 'hidden'}>
          <LikedTracks api={api} handlers={handlers} revision={libraryRevision} />
        </Activity>
        {full && <FullPlayer engine={engine} snapshot={snapshot} track={track} genre={genre} disc={disc} findMusic={() => navigate('liked')} />}
        {screen === 'playlists' && <>
          <ScreenTitle icon="playlists" name="Плейлисты" />
          <div className="pixel-pane clipped">
            {selected ? <>
              <button className="playlist-back" onClick={() => select(null)}>← Все плейлисты</button>
              <PlaylistTracks key={selected.id} api={api} playlist={selected} handlers={handlers} />
            </> : <PlaylistGrid api={api} select={select} />}
          </div>
        </>}
        <Activity mode={screen === 'search' ? 'visible' : 'hidden'}>
          <Search api={api} handlers={handlers} onSaved={refreshLibrary} />
        </Activity>
        {screen === 'artists' && <>
          <div ref={artistHeading} tabIndex={-1}>
            {artist
              ? <div className="artist-nav"><button onClick={() => navigate(artistOrigin)}>← Назад</button></div>
              : <ScreenTitle icon="artist" name="Исполнители" />}
          </div>
          {artist
            ? <ArtistProfile key={artist.id} artist={artist} api={api} handlers={handlers} />
            : <section className="pixel-pane artist-pane"><p>Нажми на имя исполнителя под треком, чтобы открыть его профиль.</p></section>}
        </>}
      </main>
      {!full && <PlayerPanel engine={engine} snapshot={snapshot} track={track} genre={genre} open={() => navigate('player')} />}
      <dialog className="pixel-settings" ref={settings} aria-labelledby="settings-title">
        <form method="dialog" className="settings-header"><h2 id="settings-title">Настройки</h2><button aria-label="Закрыть настройки"><Icon name="close" /></button></form>
        <p>{profile || 'Аккаунт Spotify'}</p>
        {accountError && <p className="notice" role="alert">{accountError}</p>}
        <div className="settings-actions">
          <button disabled={snapshot.busy || snapshot.status === 'connecting' || snapshot.status === 'offline'} onClick={() => { void engine.connect() }}>Переподключить</button>
          <button onClick={logout}>Выйти</button>
        </div>
        <a href="https://open.spotify.com/playlist/37i9dQZF1EYkqdzj48dyYq" target="_blank" rel="noreferrer">AI DJ в Spotify ↗</a>
        <fieldset className="genre-settings">
          <legend>Жанры треков</legend>
          <label><input type="checkbox" name="artist-genres" checked={artistGenres}
            onChange={event => setArtistGenres(event.currentTarget.checked)} />
            Показывать жанр исполнителя</label>
          {genreLookupAvailable && <>
            <label><input type="checkbox" name="genre-lookup" checked={genreLookup}
              aria-describedby="genre-privacy" onChange={event => setGenreLookup(event.currentTarget.checked)} />
              Искать жанр записи</label>
            <p id="genre-privacy">Для поиска записи в MusicBrainz отправляются название и исполнитель
              текущей песни или её публичный код ISRC.</p>
          </>}
          <label><input type="checkbox" name="genre-accent" checked={genreColors}
            disabled={!artistGenres && !(genreLookupAvailable && genreLookup)}
            onChange={event => setGenreColors(event.currentTarget.checked)} />Оформление по жанру</label>
          <a href="https://musicbrainz.org/doc/About/Data_License" target="_blank" rel="noreferrer">
            Данные MusicBrainz · CC BY-NC-SA 3.0
          </a>
        </fieldset>
        <Privacy />
        <details className="diagnostics"><summary>Диагностика</summary><ul>
          {snapshot.events.map(({ at, text }, eventIndex) => <li key={at + '-' + eventIndex}><time>{new Date(at).toLocaleTimeString('ru-RU')}</time> {text}</li>)}
        </ul></details>
      </dialog>
    </div>
    <PixelSweep epoch={epoch} />
    {intro && <Intro dismiss={endIntro} />}
  </div></OpenArtist.Provider>
}

function Privacy() {
  return <details className="privacy"><summary>Конфиденциальность</summary>
    <p>Atmosphere использует доступ к профилю, плейлистам, просмотру и изменению медиатеки и управлению плеером для работы плеера. Токены входа хранятся в этом браузере, чтобы вход сохранялся после закрытия вкладки. Последний трек и его позиция хранятся в этом браузере отдельно для каждого аккаунта. Запросы к аккаунту и защищённое воспроизведение обрабатывает Spotify.</p>
    <p>Кнопка «Выйти» удаляет сохранённый вход. Разрешение приложения можно отозвать в <a href="https://www.spotify.com/account/apps/" target="_blank" rel="noreferrer">настройках Spotify</a>.</p>
  </details>
}

function App() {
  const [status, setStatus] = useState<'loading' | 'signed-out' | 'signed-in'>('loading')
  const [error, setError] = useState('')
  const [profile, setProfile] = useState('')
  const [accountId, setAccountId] = useState('')
  const [showIntro] = useState(() => new URLSearchParams(location.search).has('code'))
  const [profileError, setProfileError] = useState('')
  const initialized = useRef(false)
  const [session] = useState(() => new SpotifySession(sessionStorage, changed => {
    setError(changed ? 'Вход изменился в другой вкладке. Обнови страницу или войди снова.' : 'Сессия истекла или доступ отозван. Войди снова.')
    setStatus('signed-out')
    setProfile('')
    setAccountId('')
    setProfileError('')
  }))
  const [api] = useState(() => new SpotifyApi(session))

  useEffect(() => {
    const sync = (event: StorageEvent) => session.sync(event)
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [session])

  useEffect(() => {
    if (initialized.current) return
    initialized.current = true
    void session.finishLogin().catch((error: unknown) => {
      setError(errorMessage(error, 'Вход не удался. Проверь настройки приложения и повтори попытку.'))
    }).finally(() => setStatus(session.active ? 'signed-in' : 'signed-out'))
  }, [session])

  useEffect(() => {
    if (status !== 'signed-in') return
    const controller = new AbortController()
    void api.request<{ id?: string; display_name?: string | null }>('me', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) {
        setProfile(data.display_name || 'Аккаунт Spotify')
        setAccountId(data.id || '')
      }
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setProfileError(errorMessage(failure, 'Не удалось загрузить профиль.'))
    })
    return () => controller.abort()
  }, [api, status])

  function logout() {
    session.clear()
    setError('')
    setProfile('')
    setAccountId('')
    setProfileError('')
    setStatus('signed-out')
  }

  if (status === 'signed-in') return <Workspace session={session} api={api} accountError={profileError}
    profile={profile} accountId={accountId} logout={logout} showIntro={showIntro} />

  return <div className="app">
    <a className="skip" href="#main-content">К содержимому</a>
    <header className="top"><h1 translate="no">Atmosphere</h1></header>
    <main className="signin" id="main-content" tabIndex={-1}>
        <h2>Вход в Spotify</h2>
        <p>Войди с аккаунтом Premium, чтобы искать и слушать музыку в Atmosphere.</p>
        {error && <p className="notice" role="alert">{error}</p>}
        <button className="primary" disabled={status === 'loading'} onClick={() => {
          setError('')
          setStatus('loading')
          void beginLogin().catch((failure: unknown) => {
            setError(errorMessage(failure, 'Не удалось начать вход. Проверь, что хранилище вкладки доступно.'))
            setStatus('signed-out')
          })
        }}>{status === 'loading' ? 'Подготовка входа…' : 'Войти через Spotify'}</button>
    </main>
    <div className="disclosure">
      <Privacy />
      <a className="spotify-brand" href="https://open.spotify.com/" target="_blank" rel="noreferrer"><img src={import.meta.env.BASE_URL + 'spotify-white.svg'} alt="Spotify" width="79" /></a>
    </div>
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
