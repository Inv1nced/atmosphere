import { type PlaySelection, type Track, type SpotifyApi } from './api'
import { SpotifyError, type SpotifySession } from './auth'

let loadingSdk: Promise<typeof Spotify> | undefined

function loadSdk() {
  if (window.Spotify?.Player) return Promise.resolve(window.Spotify)
  if (loadingSdk) return loadingSdk

  loadingSdk = new Promise<typeof Spotify>((resolve, reject) => {
    const script = document.createElement('script')
    const finish = (error?: SpotifyError) => {
      clearTimeout(timeout)
      script.onerror = null
      Reflect.deleteProperty(window, 'onSpotifyWebPlaybackSDKReady')
      if (error) {
        script.remove()
        reject(error)
      } else {
        resolve(window.Spotify)
      }
    }
    const timeout = window.setTimeout(() => finish(new SpotifyError('SDK Spotify не ответил. Проверь сеть и переподключись.')), 12_000)
    window.onSpotifyWebPlaybackSDKReady = () => {
      finish(window.Spotify?.Player ? undefined : new SpotifyError('Плеер Spotify не загрузился.'))
    }
    script.src = 'https://sdk.scdn.co/spotify-player.js'
    script.async = true
    script.onerror = () => finish(new SpotifyError('Скрипт SDK Spotify недоступен. Проверь сеть и блокировщики в Chrome.'))
    document.head.append(script)
  }).catch((error: unknown) => {
    loadingSdk = undefined
    throw error
  })
  return loadingSdk
}

type Playback = Spotify.PlaybackState
const commandConfirmation = [0, 180, 400, 700, 1100, 1700, 2300]
const startupConfirmation = [...commandConfirmation, 1600, 2400, 3400]
export type Command = 'pause' | 'resume' | 'next' | 'previous' | 'seek'
export const commandMethod = {
  pause: 'pause', resume: 'resume', next: 'nextTrack', previous: 'previousTrack', seek: 'seek',
} as const

export function positionAt(state: Playback, sampledAt: number, now: number) {
  const elapsed = state.paused || state.loading ? 0 : Math.max(0, now - sampledAt)
  return Math.min(state.duration, Math.max(0, state.position + elapsed))
}

export function canCommand(state: Playback | null, command: Command) {
  if (!state || state.loading) return false
  switch (command) {
    case 'pause': return !state.paused && !state.disallows?.pausing
    case 'resume': return state.paused && !state.disallows?.resuming
    case 'next': return !state.disallows?.skipping_next && Boolean(state.track_window.next_tracks?.length)
    case 'previous': return !state.disallows?.skipping_prev && Boolean(state.track_window.previous_tracks?.length)
    case 'seek': return !state.disallows?.seeking && state.duration > 0
  }
}

export function confirmsTrack(state: Playback | null, uri: string) {
  const track = state?.track_window.current_track
  return Boolean(state && !state.paused && !state.loading && (track?.uri === uri || track?.linked_from?.uri === uri))
}

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof SpotifyError ? error.message : fallback
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const canceled = () => {
      clearTimeout(timer)
      reject(new DOMException('Canceled', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', canceled)
      resolve()
    }, ms)
    signal.addEventListener('abort', canceled, { once: true })
  })
}

type Status = 'connecting' | 'ready' | 'offline' | 'error'
type Snapshot = {
  status: Status; error: string; busy: boolean; state: Playback | null
  pending?: Track; pendingUri?: string;
  sampledAt: number; volume: number; events: { at: number; text: string }[]
}

export class AtmospherePlayer {
  private snapshot: Snapshot = { status: 'connecting', error: '', busy: false, state: null, sampledAt: 0, volume: 0.6, events: [] }
  private listeners = new Set<() => void>()
  private player?: Spotify.Player
  private lifecycle?: AbortController
  private deviceId?: string
  private available = false
  private poll?: number
  private readyTimeout?: number
  private revision = 0
  private queued?: { selection: PlaySelection; activation: Promise<boolean>; finish: (ok: boolean) => void }
  private skips: ('next' | 'previous')[] = []
  private confirming?: AbortController

  constructor(private readonly api: SpotifyApi, private readonly session: SpotifySession) {}

  canSelect = () => Boolean(this.player && (this.available || this.snapshot.status === 'connecting'))

  getSnapshot = () => this.snapshot

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private update(patch: Partial<Snapshot>, event?: string) {
    const events = event ? [{ at: Date.now(), text: event }, ...this.snapshot.events].slice(0, 12) : this.snapshot.events
    this.snapshot = { ...this.snapshot, ...patch, events }
    this.listeners.forEach(listener => listener())
  }

  connect = async () => {
    this.stop()
    const controller = new AbortController()
    this.lifecycle = controller
    const { signal } = controller
    this.update({ status: 'connecting', error: '', busy: false, state: null }, 'Подключение SDK')

    try {
      if (!navigator.onLine) { this.offline(); return }
      if (!navigator.requestMediaKeySystemAccess) {
        throw new SpotifyError('Браузер не предоставляет DRM (EME). Открой Atmosphere в обычном Chrome.')
      }
      const sdk = await loadSdk()
      signal.throwIfAborted()
      const player = new sdk.Player({
        name: 'Atmosphere',
        volume: this.snapshot.volume,
        getOAuthToken: callback => {
          void this.session.token().then(token => {
            if (!signal.aborted) callback(token)
          }).catch((error: unknown) => {
            if (!signal.aborted) this.fail(errorMessage(error, 'Не удалось получить токен.'), 'Ошибка токена SDK')
          })
        },
      })
      this.player = player
      this.update({})
      player.addListener('ready', ({ device_id }) => {
        if (signal.aborted || this.deviceId === device_id) return
        window.clearTimeout(this.readyTimeout)
        this.deviceId = device_id
        this.available = false
        this.update({ status: 'connecting', error: '', state: null }, 'SDK зарегистрировал устройство')
        void this.verifyDevice(device_id, signal)
      })
      player.addListener('not_ready', ({ device_id }) => {
        if (signal.aborted || this.deviceId !== device_id) return
        this.deviceId = undefined
        this.available = false
        window.clearTimeout(this.poll)
        this.fail('Устройство Atmosphere потеряло связь. Переподключи плеер.', 'Устройство отключилось')
      })
      player.addListener('player_state_changed', state => {
        if (signal.aborted || !this.deviceId) return
        this.applyState(state)
      })
      player.addListener('initialization_error', () => {
        if (!signal.aborted) this.fail('Spotify не смог включить защищённое воспроизведение. Проверь DRM в обычном Chrome.', 'Ошибка инициализации / DRM')
      })
      player.addListener('authentication_error', () => {
        if (!signal.aborted) this.fail('SDK не принял авторизацию Spotify. Переподключись или войди снова.', 'Ошибка авторизации SDK')
      })
      player.addListener('account_error', () => {
        if (!signal.aborted) this.fail('SDK отклонил аккаунт. Проверь, что у выбранного аккаунта есть Spotify Premium.', 'Ошибка аккаунта SDK')
      })
      player.addListener('playback_error', () => {
        if (!signal.aborted) this.update({ error: 'Spotify не смог воспроизвести трек. Попробуй другую композицию.' }, 'Ошибка воспроизведения SDK')
      })
      player.addListener('autoplay_failed', () => {
        if (!signal.aborted) this.update({ error: 'Chrome заблокировал автовоспроизведение. Нажми «Продолжить» или выбери трек ещё раз.' }, 'Автовоспроизведение заблокировано')
      })
      this.readyTimeout = window.setTimeout(() => {
        if (!signal.aborted && this.snapshot.status === 'connecting' && !this.deviceId) {
          this.fail('Spotify не зарегистрировал устройство. Проверь сеть и переподключись.', 'Истекло ожидание SDK')
        }
      }, 18_000)
      if (!await player.connect() && !signal.aborted && this.snapshot.status === 'connecting') {
        this.fail('SDK не подключился. Проверь Premium и настройки Chrome.', 'SDK отклонил подключение')
      }
    } catch (error) {
      if (!signal.aborted) this.fail(errorMessage(error, 'Spotify не удалось подключить.'), 'Подключение не удалось')
    }
  }

  stop = () => {
    this.queued?.finish(false)
    this.queued = undefined
    this.skips = []
    this.lifecycle?.abort()
    this.snapshot = { ...this.snapshot, pending: undefined, pendingUri: undefined }
    this.lifecycle = undefined
    window.clearTimeout(this.poll)
    window.clearTimeout(this.readyTimeout)
    if (this.player) {
      for (const event of ['ready', 'not_ready', 'player_state_changed', 'initialization_error', 'authentication_error', 'account_error', 'playback_error', 'autoplay_failed'] as const) {
        // The SDK supports removing every listener for an event. Its type file omits autoplay_failed.
        this.player.removeListener(event as Parameters<Spotify.Player['removeListener']>[0])
      }
      this.player.disconnect()
    }
    this.player = undefined
    this.deviceId = undefined
    this.available = false
  }

  offline = () => {
    this.stop()
    this.update({ status: 'offline', state: null, error: 'Нет сети. Плеер переподключится, когда она вернётся.', busy: false }, 'Соединение с сетью потеряно')
  }

  private fail(error: string, event: string) {
    window.clearTimeout(this.readyTimeout)
    window.clearTimeout(this.poll)
    this.available = false
    this.queued?.finish(false)
    this.queued = undefined
    this.skips = []
    this.confirming?.abort()
    this.update({ status: 'error', error, state: null, pending: undefined, pendingUri: undefined }, event)
  }

  private async verifiedDevice(deviceId: string, signal: AbortSignal) {
    for (const wait of [0, 400, 900, 1600]) {
      if (wait) await delay(wait, signal)
      if (this.deviceId !== deviceId) throw new SpotifyError('Устройство Atmosphere сменилось. Повтори действие.')
      const device = await this.api.device(deviceId, signal)
      if (device) return device
    }
    throw new SpotifyError('Spotify Connect пока не видит Atmosphere. Переподключи плеер и повтори попытку.', 404)
  }

  private async verifyDevice(deviceId: string, signal: AbortSignal) {
    try {
      await this.verifiedDevice(deviceId, signal)
      if (signal.aborted || this.deviceId !== deviceId) return
      this.available = true
      this.update({ status: 'ready', error: '' }, 'Устройство доступно в Spotify Connect')
      this.schedulePoll(signal)
      const queued = this.queued
      if (queued && !this.snapshot.busy) {
        this.queued = undefined
        void this.start(queued.selection, queued.activation).then(queued.finish)
      }
    } catch (error) {
      if (!signal.aborted && this.deviceId === deviceId) {
        this.fail(errorMessage(error, 'Не удалось проверить устройство.'), 'Устройство не подтверждено')
      }
    }
  }

  private applyState(state: Playback | null) {
    this.revision++
    this.update({ state, sampledAt: performance.now() })
  }

  private async sample(player: Spotify.Player, signal: AbortSignal) {
    const revision = this.revision
    const state = await player.getCurrentState()
    signal.throwIfAborted()
    if (revision === this.revision && this.deviceId) this.applyState(state)
  }

  refresh = () => {
    if (document.hidden || !navigator.onLine) return
    if (this.snapshot.status === 'error' || this.snapshot.status === 'offline') {
      void this.connect()
    } else if (this.player && this.lifecycle && this.available) {
      void this.sample(this.player, this.lifecycle.signal).catch(() => {})
    }
  }

  private schedulePoll(signal: AbortSignal) {
    window.clearTimeout(this.poll)
    const player = this.player
    if (!player || signal.aborted || this.snapshot.status !== 'ready') return
    this.poll = window.setTimeout(async () => {
      await Promise.allSettled([this.sample(player, signal), this.sampleVolume(player, signal)])
      if (!signal.aborted && player === this.player) this.schedulePoll(signal)
    }, this.snapshot.state && !this.snapshot.state.paused ? 3500 : 6500)
  }

  private async sampleVolume(player: Spotify.Player, signal: AbortSignal) {
    if (this.snapshot.busy) return
    const volume = await player.getVolume()
    if (!signal.aborted && !this.snapshot.busy && this.snapshot.volume !== volume) this.update({ volume })
  }

  private async confirm(
    player: Spotify.Player, signal: AbortSignal, predicate: (state: Playback | null) => boolean,
    schedule = commandConfirmation,
  ) {
    if (!this.available || this.queued || predicate(this.snapshot.state)) return
    // SDK events can confirm immediately, including while getCurrentState is still pending.
    const done = new AbortController()
    this.confirming = done
    const active = AbortSignal.any([signal, done.signal])
    const unsubscribe = this.subscribe(() => {
      if (predicate(this.snapshot.state)) done.abort()
    })
    try {
      for (const wait of schedule) {
        if (wait) await delay(wait, active)
        active.throwIfAborted()
        void this.sample(player, active).catch(() => {})
      }
      await delay(250, active)
      throw new SpotifyError(this.snapshot.error || 'SDK пока не подтвердил действие. Проверь плеер и повтори попытку.')
    } catch (error) {
      if (!done.signal.aborted) throw error
    } finally {
      unsubscribe()
      done.abort()
      if (this.confirming === done) this.confirming = undefined
    }
  }

  private async run(action: (player: Spotify.Player, deviceId: string, signal: AbortSignal) => Promise<void>, event: string) {
    const { player, deviceId, lifecycle } = this
    if (!player || !deviceId || !lifecycle || this.snapshot.busy || !this.available || this.snapshot.status !== 'ready') return false
    const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(25_000)])
    this.update({ busy: true, error: '' })
    try {
      const timeout = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      await Promise.race([action(player, deviceId, signal), timeout])
      if (this.queued) return false
      if (signal.aborted || !this.available || this.deviceId !== deviceId) return false
      this.update({}, event)
      return true
    } catch (error) {
      if (!lifecycle.signal.aborted && !this.queued) {
        this.update({ error: errorMessage(error, this.snapshot.error || 'Плеер не выполнил действие. Повтори попытку.') }, 'Команда не подтверждена')
      }
      return false
    } finally {
      if (!lifecycle.signal.aborted) {
        const queued = this.queued
        this.queued = undefined
        this.update({ busy: false, ...(!queued && { pending: undefined, pendingUri: undefined }) })
        if (queued) {
          if (this.available) void this.start(queued.selection, queued.activation).then(queued.finish)
          else {
            this.update({ pending: undefined, pendingUri: undefined })
            queued.finish(false)
          }
        } else {
          const skip = this.skips.shift()
          if (skip && this.available) void this.command(skip)
        }
      }
    }
  }

  play = (selection: PlaySelection, track?: Track): Promise<boolean> => {
    if (!this.player || (this.snapshot.status !== 'connecting' && !this.available)) return Promise.resolve(false)
    // Activate during the user gesture, even if a previous PUT is still in flight.
    const activation = this.player.activateElement().then(() => true, () => false)
    this.skips = []
    this.update({ pendingUri: selection.uri, pending: track })
    if (this.available && !this.snapshot.busy) return this.start(selection, activation)
    return new Promise(resolve => {
      this.queued?.finish(false)
      this.queued = { selection, activation, finish: resolve }
      this.confirming?.abort()
    })
  }

  private start = (selection: PlaySelection, activation: Promise<boolean>) => this.run(async (player, deviceId, signal) => {
    if (!await activation) throw new SpotifyError('Нажми на трек ещё раз, чтобы разрешить звук.')
    if (this.queued || !this.available || this.deviceId !== deviceId) return
    signal.throwIfAborted()
    try {
      await this.api.start(deviceId, selection, signal)
    } catch (error) {
      if (this.queued || !(error instanceof SpotifyError) || error.status !== 404) throw error
      const device = await this.verifiedDevice(deviceId, signal)
      if (this.queued) return
      if (!device.is_active) {
        await this.api.transfer(deviceId, signal)
        for (const wait of [250, 600, 1100]) {
          await delay(wait, signal)
          if (this.queued) return
          if ((await this.api.device(deviceId, signal))?.is_active) break
        }
      }
      if (this.deviceId !== deviceId) throw new SpotifyError('Устройство Atmosphere сменилось. Повтори действие.')
      await this.api.start(deviceId, selection, signal)
    }
    // Initial playback can wait for Spotify Connect and the protected audio stream.
    await this.confirm(player, signal, state => confirmsTrack(state, selection.uri), startupConfirmation)
  }, 'SDK подтвердил воспроизведение')

  playbackMode = (mode: 'shuffle' | 'repeat') => this.run(async (player, deviceId, signal) => {
    const before = this.snapshot.state
    if (!before) return
    const repeatModes = ['off', 'context', 'track'] as const
    const nextRepeat = (before.repeat_mode + 1) % repeatModes.length
    const nextShuffle = !before.shuffle
    await this.api.playbackMode(deviceId, mode, mode === 'shuffle' ? String(nextShuffle) : repeatModes[nextRepeat], signal)
    await this.confirm(player, signal, state => Boolean(state &&
      (mode === 'shuffle' ? state.shuffle === nextShuffle : state.repeat_mode === nextRepeat)))
  }, 'Режим воспроизведения обновлён')

  skip = (direction: 'next' | 'previous') => {
    if (!this.snapshot.busy) void this.command(direction)
    else if (this.skips.length < 10) this.skips.push(direction)
  }

  command = (command: Command, value = 0) => this.run(async (player, _deviceId, signal) => {
    const before = this.snapshot.state
    if (!before || !canCommand(before, command)) throw new SpotifyError('Действие недоступно для текущего трека.')
    const revision = this.revision
    switch (command) {
      case 'resume':
        await player.activateElement()
        signal.throwIfAborted()
        await player.resume()
        break
      case 'seek':
        await player.seek(Math.min(before.duration - 1, Math.max(0, Math.round(value))))
        break
      default:
        await player[commandMethod[command]]()
    }
    await this.confirm(player, signal, state => {
      if (!state || state.loading) return false
      if (command === 'pause' || command === 'resume') return state.paused === (command === 'pause')
      if (command === 'seek') return this.revision !== revision && Math.abs(state.position - value) < 2500
      return state.track_window.current_track.uid !== before.track_window.current_track.uid
        || state.track_window.current_track.uri !== before.track_window.current_track.uri
        || (command === 'previous' && state.position + 1000 < before.position)
    })
  }, 'SDK подтвердил команду')

  setVolume = (value: number) => this.run(async (player, _deviceId, signal) => {
    await player.setVolume(Math.min(1, Math.max(0, value)))
    const volume = await player.getVolume()
    signal.throwIfAborted()
    this.update({ volume })
  }, 'Громкость прочитана из SDK')
}
