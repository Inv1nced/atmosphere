import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { beginLogin, SpotifyError, SpotifySession } from './auth'
import { canSaveTrack, followingTracks, playable, searchPageSize, SpotifyApi, type Page, type Playlist, type PlaylistEntry, type PlaySelection, type SavedTrack, type Track } from './api'
import { AtmospherePlayer, canCommand, errorMessage, positionAt } from './player'
import './styles.css'
import { ExpandedPlayer } from './ExpandedPlayer'

function spotifyLink(uri: string, url?: string) {
  try {
    if (url && new URL(url).origin === 'https://open.spotify.com') return url
  } catch {
    // Use the canonical link when Spotify omits the public URL.
  }
  const match = /^spotify:(track|playlist|episode):([A-Za-z0-9]+)$/.exec(uri)
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : undefined
}

function Cover({ src }: { src?: string }) {
  return src ? <img className="cover" src={src} alt="" width={42} height={42} loading="lazy" referrerPolicy="no-referrer" /> : <span className="cover cover-empty" aria-hidden="true">♪</span>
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

type LibrarySelection = Playlist | 'liked' | null

function Library({ api, selected, select }: {
  api: SpotifyApi; selected: LibrarySelection; select: (selection: LibrarySelection) => void
}) {
  const data = usePage<Playlist>('me/playlists?limit=20', api)
  return <aside className="library" aria-labelledby="library-title">
    <h2 id="library-title">Медиатека</h2>
    <button className="playlist liked" aria-pressed={selected === 'liked'} onClick={() => select('liked')}>
      <span className="cover cover-empty" aria-hidden="true">♥</span><span>Любимые треки</span>
    </button>
    <a className="playlist dj-link" href="https://open.spotify.com/playlist/37i9dQZF1EYkqdzj48dyYq"
      target="_blank" rel="noreferrer">
      <span>AI DJ <small>в Spotify</small></span><span aria-hidden="true">↗</span>
    </a>
    <h3>Плейлисты</h3>
    <PageState data={data} empty="Spotify не вернул плейлисты.">
      <ul className="list">
        {data.page?.items.filter(Boolean).map(playlist => <li key={playlist.id}>
          <button className="playlist" aria-pressed={selected !== 'liked' && selected?.id === playlist.id} onClick={() => select(playlist)}>
            <Cover src={playlist.images?.[0]?.url} /><span>{playlist.name}</span>
          </button>
        </li>)}
      </ul>
    </PageState>
  </aside>
}

type TrackHandlers = { canPlay: boolean; play: (selection: PlaySelection) => void }

function TrackRow({ track, handlers, playlist, following, blocked = false, actions }: {
  track: Track; handlers: TrackHandlers; playlist?: PlaySelection['playlist']; following?: string[]; blocked?: boolean; actions?: ReactNode
}) {
  const link = spotifyLink(track.uri, track.external_urls?.spotify)
  const available = !blocked && playable(track)
  return <li className="track-row">
    <Cover src={track.album?.images?.[0]?.url} />
    <div className="metadata">
      <strong>{track.name}</strong>
      <span>{track.artists?.map(artist => artist.name).join(', ') || (available ? '' : 'Недоступно для запуска')}</span>
    </div>
    <div className="track-actions">
      {link && <a className="content-link" href={link} target="_blank" rel="noreferrer" aria-label={`Открыть в Spotify: ${track.name}`}>Spotify ↗</a>}
      {actions}
      <button className="row-play" disabled={!handlers.canPlay || !available} aria-label={`Включить: ${track.name}`}
        title={available ? 'Включить в Atmosphere' : 'Трек недоступен для запуска'}
        onClick={() => handlers.play({ uri: track.uri, playlist, following })}>▶</button>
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

function LikedTracks({ api, handlers, revision }: { api: SpotifyApi; handlers: TrackHandlers; revision: number }) {
  const data = usePage<SavedTrack>('me/tracks?limit=20', api, libraryAccessMessage, revision)
  const tracks = data.page?.items.map(({ track }) => track) ?? []
  return <>
    <div className="section-title"><h2>Любимые треки</h2></div>
    <PageState data={data} empty="Здесь появятся треки, которые ты сохранишь из поиска или в Spotify.">
      <ul className="list">
        {tracks.map((track, index) => track
          ? <TrackRow key={track.uri + index} track={track} handlers={handlers} following={followingTracks(tracks, index)} />
          : <li className="unavailable" key={index}>Композиция недоступна</li>)}
      </ul>
    </PageState>
  </>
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
        setSaved(previous => new Set([...previous, ...uris.filter((_, index) => status[index])]))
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
        ? <button className="save-track" disabled={isSaved || saving || missingAccess} title={label}
            aria-label={`${label}: ${track.name}`} onClick={() => { void save(track) }}>{isSaved ? '✓' : saving ? '…' : '+'}</button>
        : undefined} />
    })}</ul>
  </>
}

function Search({ api, handlers, selected, clear, libraryRevision, onSaved }: {
  api: SpotifyApi; handlers: TrackHandlers; selected: LibrarySelection; clear: () => void
  libraryRevision: number; onSaved: () => void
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

  return <section className="search" aria-labelledby="search-title">
    <h2 id="search-title">Поиск по Spotify</h2>
    <label className="sr-only" htmlFor="search">Название трека или исполнитель</label>
    <input id="search" name="query" type="search" autoComplete="off" maxLength={200} value={query} placeholder="Название трека или исполнитель…"
      onChange={event => {
        if (event.currentTarget.value.trim() !== term) navigate(0)
        setQuery(event.currentTarget.value)
        if (selected) clear()
      }} />
    {selected === 'liked'
      ? <LikedTracks api={api} handlers={handlers} revision={libraryRevision} />
      : selected
      ? <PlaylistTracks key={selected.id} api={api} playlist={selected} handlers={handlers} />
      : !term ? <p className="hint">Введи название трека или имя исполнителя. Нажми «+» у результата, чтобы сохранить его в любимые.</p>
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
    disabled={disabled} onChange={event => setDraft(Number(event.currentTarget.value))}
    onPointerUp={finish} onKeyUp={finish} onBlur={finish} onPointerCancel={() => setDraft(null)} />
}

function timecode(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function Progress({ engine, state, sampledAt, enabled }: {
  engine: AtmospherePlayer; state: Spotify.PlaybackState | null; sampledAt: number; enabled: boolean
}) {
  const [time, setTime] = useState(0)
  useEffect(() => {
    if (!state || state.paused || state.loading) return
    const interval = window.setInterval(() => setTime(performance.now()), 250)
    return () => window.clearInterval(interval)
  }, [state])
  const position = state ? positionAt(state, sampledAt, time) : 0
  return <div className="progress">
    <span>{timecode(position)}</span>
    <Slider name="Позиция в треке" value={Math.round(position)} max={state?.duration ?? 0}
      disabled={!enabled || !canCommand(state, 'seek')} commit={value => { void engine.command('seek', value) }} />
    <span>{timecode(state?.duration ?? 0)}</span>
  </div>
}

function Transport({ engine, state, sampledAt, enabled }: {
  engine: AtmospherePlayer; state: Spotify.PlaybackState | null; sampledAt: number; enabled: boolean
}) {
  const track = state?.track_window.current_track
  const toggle = state?.paused ? 'resume' : 'pause'

  return <div className="transport">
      <div className="transport-buttons">
        <button disabled={!enabled || !canCommand(state, 'previous')} title="Предыдущий трек" aria-label="Предыдущий трек" onClick={() => { void engine.command('previous') }}>⏮</button>
        <button className="primary" disabled={!enabled || !canCommand(state, toggle)} onClick={() => { void engine.command(toggle) }}>
          {toggle === 'resume' ? 'Продолжить' : 'Пауза'}
        </button>
        <button disabled={!enabled || !canCommand(state, 'next')} title="Следующий трек" aria-label="Следующий трек" onClick={() => { void engine.command('next') }}>⏭</button>
      </div>
      <Progress key={track?.uid ?? track?.uri} engine={engine} state={state} enabled={enabled} sampledAt={sampledAt} />
    </div>
}

function PlayerPanel({ engine, expanded, setExpanded }: {
  engine: AtmospherePlayer; expanded: boolean; setExpanded: (open: boolean) => void
}) {
  const { state, sampledAt, busy, volume, status, error, events } = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const controls = status === 'ready' && !busy
  const track = state?.track_window.current_track
  const link = track && spotifyLink(track.uri)
  const label = { connecting: 'Подключение', offline: 'Нет сети', error: 'Ошибка подключения', ready: 'Готов' }[status]
  const actualStatus = state && status === 'ready'
    ? state.loading ? 'Загрузка трека' : state.paused ? 'Пауза' : 'Воспроизводится'
    : label

  return <>
    <footer className="player" aria-label="Плеер">
      <div className="player-status">
        <span role="status" className="status"><i data-state={status} aria-hidden="true" />{busy ? 'Выполняется команда…' : actualStatus}</span>
        <div className="player-status-actions">
          <button className="quiet" type="button" aria-haspopup="dialog" disabled={!track}
            onClick={() => setExpanded(true)}>Развернуть</button>
          <button className="quiet" disabled={busy || status === 'connecting' || status === 'offline'} onClick={() => { void engine.connect() }}>Переподключить</button>
        </div>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="player-row">
        <div className="playing">
          <Cover src={track?.album?.images?.[0]?.url} />
          <div className="metadata">
            {link ? <a href={link} target="_blank" rel="noreferrer">{track?.name} ↗</a> : <strong>{track?.name || 'Трек не выбран'}</strong>}
            {track && <span>{track.artists?.map(artist => artist.name).join(', ') || track.album?.name}</span>}
          </div>
        </div>
        <Transport engine={engine} state={state} sampledAt={sampledAt} enabled={controls} />
        <div className="volume"><span>Громкость</span><Slider name="Громкость" max={100} value={Math.round(volume * 100)}
          disabled={!controls} commit={value => { void engine.setVolume(value / 100) }} /><output>{Math.round(volume * 100)}%</output></div>
      </div>
      <details className="diagnostics"><summary>Диагностика</summary><ul>
        {events.map(({ at, text }, index) => <li key={at + '-' + index}><time>{new Date(at).toLocaleTimeString('ru-RU')}</time> {text}</li>)}
      </ul></details>
    </footer>
    <ExpandedPlayer open={expanded && Boolean(track)} onDismiss={() => setExpanded(false)}
      cover={track?.album?.images?.[0]?.url} title={track?.name ?? ''} link={link}
      artist={track?.artists?.map(artist => artist.name).join(', ') || track?.album?.name}
      trackKey={track?.uid ?? track?.uri}>
      <div className="expanded-controls">
        <div className="expanded-buttons">
          <button className="expanded-skip" type="button" aria-label="Предыдущий трек"
            disabled={!controls || !canCommand(state, 'previous')} onClick={() => { void engine.command('previous') }}>⏮</button>
          <div className="expanded-switch" role="group" aria-label="Воспроизведение" data-paused={state?.paused}>
            <button type="button" aria-pressed={state?.paused === false}
              disabled={!controls || (state?.paused === true && !canCommand(state, 'resume'))}
              onClick={() => { if (state?.paused) void engine.command('resume') }}>Играть</button>
            <button type="button" aria-pressed={state?.paused === true}
              disabled={!controls || (state?.paused === false && !canCommand(state, 'pause'))}
              onClick={() => { if (state && !state.paused) void engine.command('pause') }}>Пауза</button>
          </div>
          <button className="expanded-skip" type="button" aria-label="Следующий трек"
            disabled={!controls || !canCommand(state, 'next')} onClick={() => { void engine.command('next') }}>⏭</button>
        </div>
        <Progress key={track?.uid ?? track?.uri} engine={engine} state={state} enabled={controls} sampledAt={sampledAt} />
        <div className="expanded-volume">
          <button type="button" aria-label="Уменьшить громкость" disabled={!controls || volume <= 0}
            onClick={() => { void engine.setVolume(Math.max(0, volume - .05)) }}>−</button>
          <Slider name="Громкость" max={100} value={Math.round(volume * 100)}
            disabled={!controls} commit={value => { void engine.setVolume(value / 100) }} />
          <button type="button" aria-label="Увеличить громкость" disabled={!controls || volume >= 1}
            onClick={() => { void engine.setVolume(Math.min(1, volume + .05)) }}>+</button>
          <output>{Math.round(volume * 100)}%</output>
        </div>
        {error && <p className="notice" role="alert">{error}</p>}
      </div>
    </ExpandedPlayer>
  </>
}

function Workspace({ session, api, account }: { session: SpotifySession; api: SpotifyApi; account: string }) {
  const [engine] = useState(() => new AtmospherePlayer(api, session))
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot)
  const [selected, select] = useState<LibrarySelection>(null)
  const [libraryRevision, setLibraryRevision] = useState(0)
  const [expanded, setExpanded] = useState(false)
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

  return <>
    <main className="workspace" id="main-content" tabIndex={-1}>
      <Library api={api} selected={selected} select={select} />
      <Search api={api} selected={selected} clear={() => select(null)} libraryRevision={libraryRevision}
        onSaved={() => setLibraryRevision(value => value + 1)} handlers={{
        canPlay: snapshot.status === 'ready' && !snapshot.busy,
        play: selection => { void engine.play(selection).then(confirmed => { if (confirmed) setExpanded(true) }) },
      }} />
    </main>
    <PlayerPanel engine={engine} expanded={expanded} setExpanded={setExpanded} />
    {account && <p className="account-error" role="alert">{account}</p>}
  </>
}

function Privacy() {
  return <details className="privacy"><summary>Конфиденциальность</summary>
    <p>Atmosphere использует доступ к профилю, плейлистам, просмотру и изменению медиатеки и управлению плеером для работы этой вкладки. Токены хранятся в сессии вкладки. Запросы к аккаунту и защищённое воспроизведение обрабатывает Spotify.</p>
    <p>Кнопка «Выйти» очищает локальную сессию. Разрешение приложения можно отозвать в <a href="https://www.spotify.com/account/apps/" target="_blank" rel="noreferrer">настройках Spotify</a>.</p>
  </details>
}

function App() {
  const [status, setStatus] = useState<'loading' | 'signed-out' | 'signed-in'>('loading')
  const [error, setError] = useState('')
  const [profile, setProfile] = useState('')
  const [profileError, setProfileError] = useState('')
  const initialized = useRef(false)
  const [session] = useState(() => new SpotifySession(sessionStorage, () => {
    setError('Сессия истекла или доступ отозван. Войди снова.')
    setStatus('signed-out')
    setProfile('')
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
    void api.request<{ display_name?: string | null }>('me', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setProfile(data.display_name || 'Аккаунт Spotify')
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setProfileError(errorMessage(failure, 'Не удалось загрузить профиль.'))
    })
    return () => controller.abort()
  }, [api, status])

  function logout() {
    session.clear()
    setError('')
    setProfile('')
    setProfileError('')
    setStatus('signed-out')
  }

  return <div className="app">
    <a className="skip" href="#main-content">К содержимому</a>
    <header className="top"><h1 translate="no">Atmosphere</h1>
      {status === 'signed-in' && <div className="account"><span>{profile || 'Аккаунт Spotify'}</span><button onClick={logout}>Выйти</button></div>}
    </header>
    {status === 'signed-in' ? <Workspace session={session} api={api} account={profileError} />
      : <main className="signin" id="main-content" tabIndex={-1}>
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
      </main>}
    <div className="disclosure">
      <Privacy />
      <a className="spotify-brand" href="https://open.spotify.com/" target="_blank" rel="noreferrer"><img src={`${import.meta.env.BASE_URL}spotify-white.svg`} alt="Spotify" width="79" /></a>
    </div>
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
