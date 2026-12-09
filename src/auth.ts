const accounts = 'https://accounts.spotify.com'
const localRedirectUri = 'http://127.0.0.1:8888/callback'
const redirectUri = import.meta.env.VITE_SPOTIFY_REDIRECT_URI || localRedirectUri
const redirect = new URL(redirectUri)
const localSession = redirectUri === localRedirectUri
const entryPath = localSession ? '/' : redirect.pathname
const clientId = import.meta.env.VITE_SPOTIFY_CLIENT_ID || 'aadd7230a48042c5b085b63e2659c28f'
const scopes = [
  'streaming', 'user-read-email', 'user-read-private',
  'user-read-playback-state', 'user-modify-playback-state',
  'playlist-read-private', 'playlist-read-collaborative',
  'user-library-read', 'user-library-modify',
]
const attemptKey = 'atmosphere.pkce'
const legacySessionKey = 'atmosphere.session'
const sessionKey = `${legacySessionKey}:${clientId}:${entryPath}`
const clockSkew = 60_000

type TokenPair = { access: string; refresh: string; expiresAt: number }
type Tokens = TokenPair & { id: string }
type TokenResponse = { access_token?: string; refresh_token?: string; expires_in?: number; error?: string }

export class SpotifyError extends Error {
  constructor(message: string, readonly status = 0, readonly retryAt = 0) {
    super(message)
  }
}

export function retryUntil(value: string | null, now = Date.now()) {
  if (!value) return now + 30_000
  const seconds = Number(value)
  const time = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(value)
  return Number.isFinite(time) ? Math.max(now + 1000, time) : now + 30_000
}

export function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function challenge(verifier: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64url(new Uint8Array(digest))
}

function readStored<T>(storage: Storage | undefined, key: string): T | null {
  try {
    return JSON.parse(storage?.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function browserStorage() {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

function validTokens(tokens: TokenPair | null): tokens is TokenPair {
  return typeof tokens?.access === 'string' && Boolean(tokens.access)
    && typeof tokens.refresh === 'string' && Boolean(tokens.refresh) && Number.isFinite(tokens.expiresAt)
}

export function validateCallback(params: URLSearchParams, attempt: { state: string; verifier: string; at: number } | null) {
  if (!attempt?.verifier || !attempt.state || !Number.isFinite(attempt.at)
    || Date.now() - attempt.at > 15 * 60_000 || params.get('state') !== attempt.state) {
    throw new SpotifyError('Проверка безопасности входа не прошла. Начни вход заново в этой вкладке.')
  }

  if (params.get('error')) {
    if (params.get('error') === 'access_denied') throw new SpotifyError('Ты отменил доступ Spotify. Можно попробовать снова.')
    throw new SpotifyError('Spotify не завершил авторизацию. Начни вход заново.')
  }
  const code = params.get('code')
  if (!code) throw new SpotifyError('Spotify не вернул код входа. Начни вход заново.')
  return { code, verifier: attempt.verifier }
}

export async function beginLogin(storage = sessionStorage) {
  if (location.origin !== redirect.origin || (!localSession && (
    redirect.protocol !== 'https:' || !entryPath.endsWith('/') || redirect.search || redirect.hash
  ))) {
    throw new SpotifyError('Открой Atmosphere по адресу, который зарегистрирован в Spotify Dashboard.')
  }
  if (!crypto.subtle) throw new SpotifyError('Браузер не предоставляет Web Crypto. Открой локальный адрес в Chrome.')
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)))
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: scopes.join(' '),
    state,
    code_challenge_method: 'S256',
    code_challenge: await challenge(verifier),
  })
  storage.setItem(attemptKey, JSON.stringify({ state, verifier, at: Date.now() }))
  location.assign(`${accounts}/authorize?${params}`)
}

export class SpotifySession {
  private tokens: Tokens | null
  private pending: Promise<string> | null = null
  private generation = 0
  private retryAt = 0
  private persisted = false

  constructor(
    private readonly storage: Storage,
    private readonly onExpired: (changed?: boolean) => void,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    private readonly durableStorage = browserStorage(),
  ) {
    this.tokens = this.readSession()
    this.persisted = Boolean(this.tokens)
    if (!this.tokens && localSession) {
      const legacy = readStored<TokenPair>(storage, legacySessionKey)
      if (validTokens(legacy)) this.save({ ...legacy, id: crypto.randomUUID() })
    }
  }

  get active() {
    return Boolean(this.tokens)
  }

  private readSession() {
    const saved = readStored<Tokens>(this.durableStorage, sessionKey)
    return typeof saved?.id === 'string' && validTokens(saved) ? saved : null
  }

  private save(tokens: Tokens) {
    this.tokens = tokens
    try {
      if (this.durableStorage) {
        this.durableStorage.setItem(sessionKey, JSON.stringify(tokens))
        this.persisted = true
        this.storage.removeItem(legacySessionKey)
        return
      }
    } catch {
      // A browser can allow reads while blocking writes. Keep the current login usable.
    }
    if (localSession) this.storage.setItem(legacySessionKey, JSON.stringify(tokens))
  }

  private reset() {
    this.generation++
    this.tokens = null
    this.pending = null
    this.retryAt = 0
    this.persisted = false
    this.storage.removeItem(legacySessionKey)
    this.storage.removeItem(attemptKey)
  }

  clear() {
    const saved = this.readSession()
    if (saved && saved.id === this.tokens?.id) this.durableStorage?.removeItem(sessionKey)
    this.reset()
  }

  sync(event?: StorageEvent) {
    if (event && (event.storageArea !== this.durableStorage || (event.key !== sessionKey && event.key !== null))) return
    if (!this.persisted || !this.tokens) return
    const saved = this.readSession()
    if (saved?.id === this.tokens.id) {
      this.tokens = saved
    } else {
      this.reset()
      this.onExpired(true)
    }
  }

  expire() {
    if (!this.active) return
    this.clear()
    this.onExpired()
  }

  async finishLogin() {
    const params = new URLSearchParams(location.search)
    if (location.origin !== redirect.origin || location.pathname !== redirect.pathname) return
    if (!localSession && !params.has('code') && !params.has('error') && !params.has('state')) return
    const attempt = readStored<Parameters<typeof validateCallback>[1]>(this.storage, attemptKey)
    history.replaceState(null, '', entryPath)
    this.storage.removeItem(attemptKey)
    const { code, verifier } = validateCallback(params, attempt)
    await this.exchange({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
    })
  }

  async token(rejected?: string): Promise<string> {
    if (this.pending) return this.pending
    this.sync()
    const current = this.tokens
    if (!current) throw new SpotifyError('Войди через Spotify.', 401)
    if (current.access !== rejected && current.expiresAt - Date.now() > clockSkew) return current.access

    const renew = async () => {
      this.sync()
      const latest = this.tokens
      if (!latest || latest.id !== current.id) throw new DOMException('Session changed', 'AbortError')
      if (latest.access !== rejected && latest.expiresAt - Date.now() > clockSkew) return latest.access
      try {
        return await this.exchange({ grant_type: 'refresh_token', refresh_token: latest.refresh }, latest)
      } catch (error) {
        if (error instanceof SpotifyError && error.status === 401) {
          this.sync()
          if (this.tokens?.id === latest.id && this.tokens.access !== latest.access) return this.tokens.access
          this.expire()
        }
        throw error
      }
    }
    const locks = this.persisted ? globalThis.navigator?.locks : undefined
    const refresh = locks ? locks.request(sessionKey, renew).then(result => result) : renew()
    this.pending = refresh
    try {
      return await refresh
    } finally {
      if (this.pending === refresh) this.pending = null
    }
  }

  private async exchange(fields: Record<string, string>, current?: Tokens) {
    const generation = this.generation
    if (Date.now() < this.retryAt) throw new SpotifyError('Spotify временно ограничил обновление сессии.', 429, this.retryAt)
    let response: Response
    try {
      response = await this.fetcher(`${accounts}/api/token`, {
        method: 'POST',
        body: new URLSearchParams({ client_id: clientId, ...fields }),
        signal: AbortSignal.timeout(12_000),
      })
    } catch {
      throw new SpotifyError('Нет связи со Spotify Accounts при обмене токена. Проверь сеть и повтори вход.')
    }
    const result = await response.json().catch(() => ({})) as TokenResponse
    if (current) this.sync()
    if (generation !== this.generation) throw new DOMException('Session changed', 'AbortError')
    if (response.status === 429) {
      this.retryAt = retryUntil(response.headers.get('Retry-After'))
      throw new SpotifyError('Spotify временно ограничил обновление сессии.', 429, this.retryAt)
    }
    if (!response.ok || !result.access_token || !result.expires_in) {
      const revoked = response.status === 401 || result.error === 'invalid_grant'
      throw new SpotifyError(
        revoked ? 'Сессия истекла или доступ отозван. Войди снова.' : 'Spotify не выдал токен. Проверь Client ID, Redirect URI и состояние приложения в Dashboard.',
        revoked ? 401 : response.status,
      )
    }

    if (current && this.tokens && this.tokens.access !== current.access) return this.tokens.access
    const refresh = result.refresh_token ?? current?.refresh
    if (!refresh) throw new SpotifyError('Spotify не выдал токен обновления. Войди снова.')
    const next = {
      id: current?.id ?? crypto.randomUUID(),
      access: result.access_token,
      refresh,
      expiresAt: Date.now() + result.expires_in * 1000,
    }
    this.save(next)
    return next.access
  }
}
