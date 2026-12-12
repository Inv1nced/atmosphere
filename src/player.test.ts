import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpotifyApi } from './api'
import type { SpotifySession } from './auth'
import { AtmospherePlayer } from './player'

function state(uri: string) {
  return { paused: false, loading: false, track_window: {
    current_track: { uri }, next_tracks: [{ uri: 'next' }],
  } } as Spotify.PlaybackState
}

async function setup(start = vi.fn(async () => {}), device = async () => ({ id: 'browser' })) {
  const events = new Map<string, (data: unknown) => void>()
  const getCurrentState = vi.fn(async (): Promise<Spotify.PlaybackState | null> => null)
  const nextTrack = vi.fn(async () => {})
  class Player {
    addListener(key: string, callback: (data: unknown) => void) { events.set(key, callback) }
    removeListener(key: string) { events.delete(key) }
    async connect() { events.get('ready')?.({ device_id: 'browser' }); return true }
    disconnect() {}
    async activateElement() {}
    getCurrentState = getCurrentState
    nextTrack = nextTrack
  }
  vi.stubGlobal('navigator', { onLine: true, requestMediaKeySystemAccess: () => {} })
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('window', { Spotify: { Player }, setTimeout, clearTimeout })
  const engine = new AtmospherePlayer({ start, device } as unknown as SpotifyApi, {} as SpotifySession)
  await engine.connect()
  const emit = (uri: string) => events.get('player_state_changed')?.(state(uri))
  return { engine, start, emit, getCurrentState, nextTrack }
}

afterEach(() => vi.unstubAllGlobals())

describe('Spotify transport', () => {
  it('sends only the latest queued selection after a slow request', async () => {
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    const { engine, start, emit } = await setup(vi.fn(async () => {}).mockReturnValueOnce(blocked))
    const first = engine.play({ uri: 'a' })
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    const second = engine.play({ uri: 'b' })
    const last = engine.play({ uri: 'c' })
    expect(await second).toBe(false)
    expect(engine.getSnapshot().pendingUri).toBe('c')
    release()
    expect(await first).toBe(false)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2))
    expect(start).toHaveBeenLastCalledWith('browser', { uri: 'c' }, expect.any(AbortSignal))
    emit('c')
    expect(await last).toBe(true)
    expect(engine.getSnapshot().pendingUri).toBeUndefined()
    engine.stop()
  })

  it('interrupts old confirmation and accepts an SDK event even if sampling hangs', async () => {
    const { engine, emit, getCurrentState } = await setup()
    getCurrentState.mockReturnValue(new Promise(() => {}))
    const first = engine.play({ uri: 'a' })
    await vi.waitFor(() => expect(getCurrentState).toHaveBeenCalled())
    const last = engine.play({ uri: 'b' })
    expect(await first).toBe(false)
    await vi.waitFor(() => expect(getCurrentState).toHaveBeenCalledTimes(2))
    emit('b')
    expect(await last).toBe(true)
    expect(engine.getSnapshot().busy).toBe(false)
    engine.stop()
  })

  it('keeps selection during device verification', async () => {
    let ready!: () => void
    const delay = new Promise<void>(resolve => { ready = resolve })
    const { engine, emit, start } = await setup(undefined, async () => { await delay; return { id: 'browser' } })
    const pending = engine.play({ uri: 'a' })
    expect(start).not.toHaveBeenCalled()
    ready()
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce())
    emit('a')
    expect(await pending).toBe(true)
    engine.stop()
  })

  it('reconciles from the SDK on foreground and serializes repeated skips', async () => {
    const { engine, emit, getCurrentState, nextTrack } = await setup()
    getCurrentState.mockResolvedValue(state('a'))
    engine.refresh()
    await vi.waitFor(() => expect(engine.getSnapshot().state?.track_window.current_track.uri).toBe('a'))
    engine.skip('next')
    engine.skip('next')
    expect(nextTrack).toHaveBeenCalledOnce()
    getCurrentState.mockResolvedValue(state('b'))
    emit('b')
    await vi.waitFor(() => expect(nextTrack).toHaveBeenCalledTimes(2))
    emit('c')
    await vi.waitFor(() => expect(engine.getSnapshot().busy).toBe(false))
    engine.stop()
  })
})
