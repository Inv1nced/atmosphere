import { Activity, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type TouchEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { beginLogin, SpotifyError, SpotifySession } from './auth'
import { canSaveTrack, followingTracks, playable, searchPageSize, SpotifyApi, type Page, type Playlist, type PlaylistEntry, type PlaySelection, type SavedTrack, type Track } from './api'
import { AtmospherePlayer, canCommand, errorMessage, positionAt } from './player'
import { Equalizer, Icon, Intro, PixelSweep, type IconName } from './pixel'
import '@fontsource/press-start-2p/latin-400.css'
import '@fontsource/press-start-2p/cyrillic-400.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/cyrillic-400.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import '@fontsource/ibm-plex-mono/cyrillic-600.css'
import './styles.css'
import './pixel.css'

function spotifyLink(uri: string, url?: string) {
  try {
    if (url && new URL(url).origin === 'https://open.spotify.com') return url
  } catch {
    // Use the canonical link when Spotify omits the public URL.
  }
  const match = /^spotify:(track|playlist|episode):([A-Za-z0-9]+)$/.exec(uri)
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : undefined
}

const coverSize = 128

function PixelCover({ src }: { src: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [ready, setReady] = useState(false)

  function render(image: HTMLImageElement) {
    const context = canvas.current?.getContext('2d')
    if (!context || !image.naturalWidth || !image.naturalHeight) return
    const scale = Math.min(coverSize / image.naturalWidth, coverSize / image.naturalHeight)
    const width = Math.round(image.naturalWidth * scale)
    const height = Math.round(image.naturalHeight * scale)
    context.drawImage(image, Math.floor((coverSize - width) / 2), Math.floor((coverSize - height) / 2), width, height)
    setReady(true)
  }

  return <div className="pixel-cover" data-ready={ready}>
    <img className="cover" src={src} alt="" width={coverSize} height={coverSize}
      onLoad={event => render(event.currentTarget)} referrerPolicy="no-referrer" />
    <canvas className="cover" ref={canvas} width={coverSize} height={coverSize} aria-hidden="true" />
  </div>
}

function Cover({ src, eager = false, pixelated = false }: { src?: string; eager?: boolean; pixelated?: boolean }) {
  if (!src) return <span className="cover cover-empty" aria-hidden="true"><Icon name="note" /></span>
  if (pixelated) return <PixelCover key={src} src={src} />
  return <img className="cover" src={src} alt="" width={coverSize} height={coverSize}
    loading={eager ? 'eager' : 'lazy'} referrerPolicy="no-referrer" />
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

function usePage<T>(path: string, api: SpotifyApi, denied?: string, revision = 0) {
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
  }, [api, attempt, current, denied, revision])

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
        <Cover src={playlist.images?.[0]?.url} />
        <strong>{playlist.name}</strong>
      </button>
    </li>)}</ul>
  </PageState>
}

type TrackHandlers = { canPlay: boolean; play: (selection: PlaySelection) => void; currentUri?: string; playing: boolean }

function TrackRow({ track, handlers, playlist, following, blocked = false, actions }: {
  track: Track; handlers: TrackHandlers; playlist?: PlaySelection['playlist']; following?: string[]; blocked?: boolean; actions?: ReactNode
}) {
  const link = spotifyLink(track.uri, track.external_urls?.spotify)
  const available = !blocked && playable(track)
  const current = track.uri === handlers.currentUri
  return <li className="track-row" data-current={current}>
    <button className="row-play" disabled={!handlers.canPlay || !available} aria-label={`Включить: ${track.name}`}
      title={available ? `Включить: ${track.name}` : 'Трек недоступен для запуска'}
      onClick={() => handlers.play({ uri: track.uri, playlist, following })}>
      <span className="row-indicator"><Icon name={current && handlers.playing ? 'player' : 'play'} /></span>
      <Cover src={track.album?.images?.[0]?.url} />
      <span className="metadata">
        <strong>{track.name}</strong>
        <span>{track.artists?.map(artist => artist.name).join(', ') || (available ? '' : 'Недоступно для запуска')}</span>
      </span>
    </button>
    <div className="track-actions">
      {actions}
      {typeof track.duration_ms === 'number' && <span className="track-duration">{timecode(track.duration_ms)}</span>}
      {link && <a className="icon-button" href={link} target="_blank" rel="noreferrer"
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

const libraryAccessMessage = 'Spotify не дал доступ к медиатеке. Выйди из Atmosphere, войди снова и разреши доступ к сохранённым трекам.'

function LikedTracks({ api, handlers, revision, onSaved }: {
  api: SpotifyApi; handlers: TrackHandlers; revision: number; onSaved: () => void
}) {
  const data = usePage<SavedTrack>('me/tracks?limit=20', api, libraryAccessMessage, revision)
  const tracks = (data.page?.items ?? []).flatMap(entry => entry?.track ? [entry.track] : [])
  const [pending, setPending] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  async function remove(track: Track) {
    setPending(track.uri)
    setNotice('')
    try {
      await api.removeTrack(track.uri)
      onSaved()
    } catch (failure) {
      setNotice(errorMessage(failure, 'Не удалось убрать трек из любимых.'))
    } finally {
      setPending(null)
    }
  }

  return <>
    <ScreenTitle name="Любимые треки" icon="heart" detail={typeof data.page?.total === 'number' ? trackCount(data.page.total) : undefined} />
    <div className="pixel-pane clipped">
      {notice && <p role="alert" className="notice">{notice}</p>}
      <PageState data={data} empty="Здесь появятся треки, которые ты сохранишь из поиска или в Spotify.">
        <ul className="list">{tracks.map((track, index) => <TrackRow key={track.uri + index} track={track}
          handlers={handlers} following={followingTracks(tracks, index)} actions={canSaveTrack(track) && <IconButton icon="heart"
            className="heart-button" label={`Убрать из любимых: ${track.name}`} active disabled={pending !== null}
            onClick={() => { void remove(track) }} />} />)}</ul>
      </PageState>
    </div>
  </>
}

function trackCount(total: number) {
  const forms = { one: 'трек', few: 'трека', many: 'треков', other: 'трека', zero: 'треков', two: 'трека' }
  return `${total.toLocaleString('ru-RU')} ${forms[new Intl.PluralRules('ru-RU').select(total)]}`
}

function ScreenTitle({ name, icon, detail, id }: { name: string; icon: IconName; detail?: string; id?: string }) {
  return <header className="pixel-heading">
    <h2 id={id}><Icon name={icon} />{name}</h2>
    {detail && <div className="screen-detail"><span>{detail}</span></div>}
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

type NowPlaying = { uri: string; name: string; artists: string; cover?: string; duration: number; position: number }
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

function fromPlayback(state: Spotify.PlaybackState, sampledAt: number): NowPlaying {
  const track = state.track_window.current_track
  return {
    uri: track.uri, name: track.name, artists: track.artists?.map(artist => artist.name).join(', ') || '',
    cover: track.album?.images?.[0]?.url, duration: state.duration,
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
      if (!/^spotify:track:[A-Za-z0-9]+$/.test(track.uri) || track.duration <= 0) return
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
  const enabled = status === 'ready' && !busy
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
      disabled={!enabled || !canCommand(state, 'previous')} onClick={() => { void engine.command('previous') }} />
    <IconButton icon={toggle === 'pause' ? 'pause' : 'play'} label={label} className="main-transport"
      disabled={!enabled || (state ? !canCommand(state, toggle) : !track)} onClick={togglePlayback} />
    <IconButton icon="next" label="Следующий трек"
      disabled={!enabled || !canCommand(state, 'next')} onClick={() => { void engine.command('next') }} />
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

function PlayerPanel({ engine, snapshot, track, open }: {
  engine: AtmospherePlayer; snapshot: PlaybackSnapshot; track: NowPlaying | null; open: () => void
}) {
  const link = track && spotifyLink(track.uri)
  const playing = Boolean(snapshot.state && !snapshot.state.paused && !snapshot.state.loading)
  return <footer className="mini-player clipped" aria-label="Мини-плеер">
    <PlaybackNotice snapshot={snapshot} engine={engine} />
    <div className="mini-player-row">
      <div className="playing">
        <button className="art-button" onClick={open} aria-label="Открыть проигрыватель" title="Открыть проигрыватель"><Cover src={track?.cover} eager /></button>
        <div className="metadata">
          {link ? <a href={link} target="_blank" rel="noreferrer" title={track.name}>{track.name}</a> : <strong>Трек не выбран</strong>}
          {track && <span>{track.artists}</span>}
        </div>
      </div>
      <Transport engine={engine} snapshot={snapshot} track={track} />
      <div className="mini-levels"><Equalizer active={playing} compact /><Volume engine={engine} snapshot={snapshot} /></div>
      <Progress key={track?.uri} engine={engine} state={snapshot.state} sampledAt={snapshot.sampledAt} track={track} enabled={!snapshot.busy && snapshot.status === 'ready'} />
    </div>
  </footer>
}

function FullPlayer({ engine, snapshot, track, findMusic }: {
  engine: AtmospherePlayer; snapshot: PlaybackSnapshot; track: NowPlaying | null; findMusic: () => void
}) {
  const link = track && spotifyLink(track.uri)
  const playing = Boolean(snapshot.state && !snapshot.state.paused && !snapshot.state.loading)
  return <section className="full-player" aria-label="Проигрыватель">
    <PlaybackNotice snapshot={snapshot} engine={engine} />
    <div className="full-art">
      <div className="vinyl" data-active={playing} aria-hidden="true" />
      <div className="full-cover"><Cover src={track?.cover} pixelated /></div>
    </div>
    <div className="full-metadata">
      <h2>{link ? <a href={link} target="_blank" rel="noreferrer">{track.name}</a> : 'Трек не выбран'}</h2>
      {track ? <p>{track.artists}</p> : <button onClick={findMusic}>Открыть любимые треки</button>}
    </div>
    <Equalizer active={playing} />
    <Progress key={track?.uri} engine={engine} state={snapshot.state} sampledAt={snapshot.sampledAt} track={track} enabled={!snapshot.busy && snapshot.status === 'ready'} />
    <Transport engine={engine} snapshot={snapshot} track={track} />
  </section>
}

const screens = [
  { id: 'liked', title: 'Любимые треки', icon: 'heart' },
  { id: 'player', title: 'Проигрыватель', icon: 'player' },
  { id: 'playlists', title: 'Плейлисты', icon: 'playlists' },
  { id: 'search', title: 'Поиск по Spotify', icon: 'search' },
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
  const track = live ? fromPlayback(live, snapshot.sampledAt) : lastTrack
  const [intro, setIntro] = useState(showIntro)
  const endIntro = useCallback(() => setIntro(false), [])
  const [screen, setScreen] = useState<Screen>('liked')
  const [previousScreen, setPreviousScreen] = useState<Screen>('liked')
  const [epoch, setEpoch] = useState(0)
  const [selected, select] = useState<Playlist | null>(null)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const refreshLibrary = () => setLibraryRevision(value => value + 1)
  const settings = useRef<HTMLDialogElement>(null)
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const full = screen === 'player'
  const index = screens.findIndex(item => item.id === screen)

  const navigate = useCallback((next: Screen) => {
    if (screen === next) return
    if (next === 'player') setPreviousScreen(screen)
    setScreen(next)
    setEpoch(value => value + 1)
  }, [screen])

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
    window.addEventListener('online', online)
    window.addEventListener('offline', engine.offline)
    online()
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', engine.offline)
      engine.stop()
    }
  }, [engine])

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    const point = event.touches[0]
    touchStart.current = event.touches.length === 1 && !(event.target instanceof Element && event.target.closest('input'))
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
    canPlay: snapshot.status === 'ready' && !snapshot.busy,
    play: selection => { void engine.play(selection) },
    currentUri: track?.uri,
    playing: Boolean(live && !live.paused && !live.loading),
  }

  return <div className="pixel-app" data-full={full}>
    <div className="pixel-shell" inert={intro}>
      <a className="skip" href="#main-content">К содержимому</a>
      <header className="pixel-top">
        <h1 className="pixel-brand"><Icon name={full ? 'player' : 'star'} /><span translate="no">Atmosphere</span></h1>
        {full ? <div className="full-header-controls">
          <IconButton icon="back" label="Предыдущий раздел" className="nav-arrow" onClick={() => navigate('liked')} />
          <Volume engine={engine} snapshot={snapshot} />
          <IconButton icon="forward" label="Следующий раздел" className="nav-arrow" onClick={() => navigate('playlists')} />
        </div> : <nav className="pixel-navigation" aria-label="Разделы">
            <IconButton icon="back" label="Предыдущий раздел" className="nav-arrow" disabled={index <= 0}
              onClick={() => navigate(screens[index - 1].id)} />
            {screens.map(item => <IconButton key={item.id} icon={item.icon} label={item.title} active={screen === item.id}
              className={'nav-tab nav-' + item.id} onClick={() => navigate(item.id)} />)}
            <IconButton icon="forward" label="Следующий раздел" className="nav-arrow" disabled={index === screens.length - 1}
              onClick={() => navigate(screens[index + 1].id)} />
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
          <LikedTracks api={api} handlers={handlers} revision={libraryRevision} onSaved={refreshLibrary} />
        </Activity>
        {full && <FullPlayer engine={engine} snapshot={snapshot} track={track} findMusic={() => navigate('liked')} />}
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
      </main>
      {!full && <PlayerPanel engine={engine} snapshot={snapshot} track={track} open={() => navigate('player')} />}
      <dialog className="pixel-settings" ref={settings} aria-labelledby="settings-title">
        <form method="dialog" className="settings-header"><h2 id="settings-title">Настройки</h2><button aria-label="Закрыть настройки"><Icon name="close" /></button></form>
        <p>{profile || 'Аккаунт Spotify'}</p>
        {accountError && <p className="notice" role="alert">{accountError}</p>}
        <div className="settings-actions">
          <button disabled={snapshot.busy || snapshot.status === 'connecting' || snapshot.status === 'offline'} onClick={() => { void engine.connect() }}>Переподключить</button>
          <button onClick={logout}>Выйти</button>
        </div>
        <a href="https://open.spotify.com/playlist/37i9dQZF1EYkqdzj48dyYq" target="_blank" rel="noreferrer">AI DJ в Spotify ↗</a>
        <Privacy />
        <details className="diagnostics"><summary>Диагностика</summary><ul>
          {snapshot.events.map(({ at, text }, eventIndex) => <li key={at + '-' + eventIndex}><time>{new Date(at).toLocaleTimeString('ru-RU')}</time> {text}</li>)}
        </ul></details>
      </dialog>
    </div>
    <PixelSweep epoch={epoch} />
    {intro && <Intro dismiss={endIntro} />}
  </div>
}

function Privacy() {
  return <details className="privacy"><summary>Конфиденциальность</summary>
    <p>Atmosphere использует доступ к профилю, плейлистам, просмотру и изменению медиатеки и управлению плеером для работы этой вкладки. В локальной версии токены хранятся в сессии вкладки, на GitHub Pages — в памяти страницы. Последний трек и его позиция хранятся в этом браузере отдельно для каждого аккаунта. Запросы к аккаунту и защищённое воспроизведение обрабатывает Spotify.</p>
    <p>Кнопка «Выйти» очищает локальную сессию. Разрешение приложения можно отозвать в <a href="https://www.spotify.com/account/apps/" target="_blank" rel="noreferrer">настройках Spotify</a>.</p>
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
  const [session] = useState(() => new SpotifySession(sessionStorage, () => {
    setError('Сессия истекла или доступ отозван. Войди снова.')
    setStatus('signed-out')
    setProfile('')
    setAccountId('')
    setProfileError('')
  }))
  const [api] = useState(() => new SpotifyApi(session))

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
