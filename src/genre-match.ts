const families = {
  'hip-hop': ['hip hop', 'rap', 'trap', 'boom bap', 'emo rap', 'pop rap', 'gangsta rap', 'alternative hip hop'],
  rock: ['rock', 'alternative rock', 'punk rock', 'pop punk', 'hard rock', 'classic rock',
    'art rock', 'garage rock', 'progressive rock', 'psychedelic rock', 'rock and roll', 'rock & roll',
    'emo', 'emo pop', 'grunge', 'post grunge'],
  metal: ['metal', 'heavy metal', 'metalcore', 'thrash metal', 'death metal', 'black metal',
    'progressive metal', 'alternative metal', 'nu metal', 'doom metal'],
  pop: ['pop', 'synth pop', 'synthpop', 'dance pop', 'electropop', 'art pop', 'teen pop', 'pop rock',
    'k pop', 'j pop', 'pop soul'],
  electronic: ['electronic', 'electronica', 'house', 'techno', 'drum and bass', 'edm', 'dubstep',
    'electro', 'trance', 'deep house', 'progressive house'],
  phonk: ['phonk', 'drift phonk'],
  jazz: ['jazz', 'bebop', 'smooth jazz', 'cool jazz', 'vocal jazz', 'jazz fusion'],
  'soul-rnb': ['soul', 'r&b', 'rnb', 'rhythm and blues', 'neo soul', 'contemporary r&b', 'funk', 'motown'],
  indie: ['indie pop', 'indie rock', 'indie', 'indie folk'],
  ambient: ['ambient', 'dark ambient'],
  classical: ['classical', 'baroque', 'romantic classical', 'classical period'],
} as const

export type GenreFamily = keyof typeof families | 'other' | 'unknown'
const aliases = new Map<string, GenreFamily>()
for (const [family, names] of Object.entries(families)) {
  for (const name of names) aliases.set(normalizeText(name), family as GenreFamily)
}

export function normalizeText(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/['’ʼ]/gu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
}

export function normalizeGenre(genre: string | null): GenreFamily {
  return genre ? aliases.get(normalizeText(genre)) ?? 'other' : 'unknown'
}

export function normalizeIsrc(value?: string) {
  const isrc = typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : ''
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ? isrc : ''
}

export const mbidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

export type GenreTrack = {
  title: string
  artists: string[]
  album: string
  duration?: number
  isrc: string
}

type MusicBrainzCredit = { name?: string; artist?: { id?: string; name?: string } }
export type Release = { id: string; title: string; 'release-group'?: { id?: string } }
export type Recording = {
  id: string
  title: string
  length?: number | null
  disambiguation?: string
  'artist-credit'?: MusicBrainzCredit[]
  releases?: Release[]
  genres?: unknown
}

function version(text: string) {
  return Array.from(new Set(normalizeText(text).match(
    /\b(?:live|remix(?:ed)?|acoustic|unplugged|remaster(?:ed)?|sped up|speed up|slowed|nightcore|instrumental|karaoke|demo|radio edit|extended|alternate|re record(?:ed|ing)?|rework|orchestral|mono|stereo|edit|version|mix)\b/g,
  ) ?? [])).sort().join(' ')
}

function creditMatches(name: string, credit?: MusicBrainzCredit) {
  return [credit?.name, credit?.artist?.name].some(value =>
    typeof value === 'string' && normalizeText(value) === normalizeText(name))
}

export function mainArtistId(track: GenreTrack, recording: Recording) {
  const credits = recording['artist-credit'] ?? []
  const matching = credits.filter(credit => creditMatches(track.artists[0], credit))
  const id = matching[0]?.artist?.id
  return matching.length === 1 && matching[0] === credits[0] && id && mbidPattern.test(id) ? id : undefined
}

export function matchingReleases(track: GenreTrack, recording: Recording) {
  const album = normalizeText(track.album)
  return album && Array.isArray(recording.releases) ? recording.releases.filter(release =>
    typeof release?.title === 'string' && normalizeText(release.title) === album && mbidPattern.test(release.id),
  ) : []
}

export function matchRecording(track: GenreTrack, candidates: Recording[], method: 'isrc' | 'metadata') {
  const title = normalizeText(track.title)
  const expectedVersion = version(track.title)
  const scored = []
  for (const recording of new Map(candidates.map(candidate => [candidate.id, candidate])).values()) {
    if (normalizeText(recording.title) !== title) continue
    const actualVersion = version(recording.title + ' ' + (recording.disambiguation ?? ''))
    if (actualVersion !== expectedVersion) continue
    const credits = recording['artist-credit'] ?? []
    if (!creditMatches(track.artists[0], credits[0])) continue
    const artistCount = track.artists.filter(name => credits.some(credit => creditMatches(name, credit))).length
    if (artistCount !== track.artists.length) continue
    const delta = track.duration && recording.length ? Math.abs(track.duration - recording.length) : undefined
    if (delta !== undefined && delta > 5_000) continue
    const albumMatches = matchingReleases(track, recording).length > 0
    if (method === 'metadata' && delta === undefined && !albumMatches) continue
    const score = (albumMatches ? 4 : 0) + (credits.length === artistCount ? 2 : 0)
      + (delta === undefined ? 0 : delta <= 1_000 ? 2 : 1)
    scored.push({ recording, score })
  }
  scored.sort((a, b) => b.score - a.score)
  if (!scored[0] || (scored[1] && scored[0].score - scored[1].score < 2)) return undefined
  return scored[0].recording
}

export function rankedGenres(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const counts = new Map<string, { name: string; count: number }>()
  for (const vote of value) {
    if (typeof vote?.name !== 'string' || typeof vote.count !== 'number' || !Number.isFinite(vote.count)
      || vote.count <= 0) continue
    const name = vote.name.trim()
    const key = normalizeText(name)
    if (!key || name.length > 100) continue
    const previous = counts.get(key)
    if (!previous || vote.count > previous.count || (vote.count === previous.count && name < previous.name)) {
      counts.set(key, { name, count: vote.count })
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
    .slice(0, 3).map(genre => genre.name)
}
