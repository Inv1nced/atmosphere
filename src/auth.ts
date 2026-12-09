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
const sessionKey = 'atmosphere.session'
const clockSkew = 60_000

type Tokens = { access: string; refresh: string; expiresAt: number }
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

function readStored<T>(storage: Storage, key: string): T | null {
  try {
    return JSON.parse(storage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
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

  constructor(
    private readonly storage: Storage,
    private readonly onExpired: () => void,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {
    const saved = localSession ? readStored<Tokens>(storage, sessionKey) : null
    this.tokens = saved?.access && saved.refresh && Number.isFinite(saved.expiresAt) ? saved : null
  }

  get active() {
    return Boolean(this.tokens)
  }

  clear() {
    this.generation++
    this.tokens = null
    this.pending = null
    this.retryAt = 0
    this.storage.removeItem(sessionKey)
    this.storage.removeItem(attemptKey)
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
    this.clear()
    const { code, verifier } = validateCallback(params, attempt)
    await this.exchange({
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
    })
  }

  async token(rejected?: string): Promise<string> {
    const current = this.tokens
    if (!current) throw new SpotifyError('Войди через Spotify.', 401)
    if (this.pending) return this.pending
    if (current.access !== rejected && current.expiresAt - Date.now() > clockSkew) return current.access

    const refresh = this.exchange({ grant_type: 'refresh_token', refresh_token: current.refresh }).catch((error: unknown) => {
      if (error instanceof SpotifyError && error.status === 401) this.expire()
      throw error
    })
    this.pending = refresh
    try {
      return await refresh
    } finally {
      if (this.pending === refresh) this.pending = null
    }
  }

  private async exchange(fields: Record<string, string>) {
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

    const refresh = result.refresh_token ?? this.tokens?.refresh
    if (!refresh) throw new SpotifyError('Spotify не выдал токен обновления. Войди снова.')
    const next = { access: result.access_token, refresh, expiresAt: Date.now() + result.expires_in * 1000 }
    if (localSession) this.storage.setItem(sessionKey, JSON.stringify(next))
    this.tokens = next
    return next.access
  }
}
