import { createServer } from 'node:http'
import { env } from 'node:process'
import { URL, URLSearchParams } from 'node:url'

const allowedOrigins = new Set((env.ATMOSPHERE_GENRE_ORIGINS ?? 'https://inv1nced.github.io')
  .split(',').map(origin => origin.trim()).filter(Boolean))
const contact = env.ATMOSPHERE_GENRE_CONTACT
const bindHost = env.ATMOSPHERE_GENRE_HOST ?? '127.0.0.1'
const port = Number(env.ATMOSPHERE_GENRE_PORT ?? '8791')
if (!contact || !/^(?:https:\/\/[^\s()]+|[^\s()@]+@[^\s()@]+)$/.test(contact)) {
  throw new Error('Set ATMOSPHERE_GENRE_CONTACT to a maintainer HTTPS URL or email.')
}

const mbid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const lookups = [
  [/^isrc\/[A-Z]{2}[A-Z0-9]{3}\d{7}$/, 'artist-credits'],
  [new RegExp(`^recording/${mbid}$`, 'i'), 'genres+artist-credits+releases+release-groups'],
  [new RegExp(`^release/${mbid}$`, 'i'), 'release-groups'],
  [new RegExp(`^(?:release-group|artist)/${mbid}$`, 'i'), 'genres'],
]
const recordingQuery = /^recording:"(?:[^"\\]|\\[+\-!(){}[\]^"~*?:\\/|&])+" AND artist:"(?:[^"\\]|\\[+\-!(){}[\]^"~*?:\\/|&])+"$/u

function upstreamUrl(params) {
  const path = params.get('path') ?? ''
  const target = new URL('https://musicbrainz.org/ws/2/')
  target.searchParams.set('fmt', 'json')
  if (path === 'recording') {
    const query = params.get('query') ?? ''
    if (params.size !== 3 || params.get('limit') !== '5' || query.length > 760 || !recordingQuery.test(query)
      || [...query].some(character => character.charCodeAt(0) < 32)) return
    target.searchParams.set('query', query)
    target.searchParams.set('limit', '5')
  } else {
    const lookup = lookups.find(([pattern]) => pattern.test(path))
    if (!lookup || params.size !== 2 || params.get('inc') !== lookup[1]) return
    target.searchParams.set('inc', lookup[1])
  }
  target.pathname += path
  return target
}

let nextStart = 0
let busy = false
createServer(async (request, response) => {
  const origin = request.headers.origin
  response.setHeader('Vary', 'Origin')
  response.setHeader('Cache-Control', 'no-store')
  if (!allowedOrigins.has(origin)) return response.writeHead(403).end()
  response.setHeader('Access-Control-Allow-Origin', origin)
  response.setHeader('Access-Control-Expose-Headers', 'Retry-After')
  if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end()
  if (!request.url || request.url.length > 6400) return response.writeHead(400).end()
  const [route, query] = request.url.split('?', 2)
  if (route !== '/musicbrainz') return response.writeHead(404).end()
  const target = upstreamUrl(new URLSearchParams(query))
  if (!target) return response.writeHead(400).end()
  if (busy || Date.now() < nextStart) {
    return response.writeHead(429, { 'Retry-After': String(Math.max(1, Math.ceil((nextStart - Date.now()) / 1000))) }).end()
  }

  busy = true
  nextStart = Date.now() + 1_100
  try {
    const upstream = await globalThis.fetch(target, {
      headers: { 'User-Agent': `Atmosphere/0.1.0 (${contact})`, Accept: 'application/json' },
      redirect: 'error', signal: globalThis.AbortSignal.timeout(5_500),
    })
    if (!upstream.ok) {
      const headers = {}
      if (upstream.status === 429 || upstream.status === 503) {
        const retry = upstream.headers.get('Retry-After') ?? '2'
        const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry)
        nextStart = Math.max(nextStart, Number.isNaN(until) ? Date.now() + 2_000 : until)
        headers['Retry-After'] = retry
      }
      await upstream.body?.cancel()
      response.writeHead(upstream.status, headers).end()
      return
    }
    const data = await upstream.json()
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data))
  } catch {
    response.writeHead(502).end()
  } finally {
    busy = false
  }
}).listen(port, bindHost)
