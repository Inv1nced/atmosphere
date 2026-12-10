import { useAnimate } from 'motion/react-mini'
import { useEffect, type CSSProperties } from 'react'

import {
  ArrowBarLeft, ArrowBarRight, CellularSignal3, ChevronLeft, ChevronRight,
  Close, GearSolid, Heart, Library, MoreHorizontal, Music, PauseSolid, Play,
  Repeat, Search, Shuffle, Sparkle, User, Volume2,
} from 'pixelarticons/react'

const icons = {
  heart: Heart,
  artist: User,
  player: CellularSignal3,
  playlists: Library,
  search: Search,
  back: ChevronLeft,
  forward: ChevronRight,
  gear: GearSolid,
  play: Play,
  pause: PauseSolid,
  next: ArrowBarRight,
  previous: ArrowBarLeft,
  repeat: Repeat,
  shuffle: Shuffle,
  volume: Volume2,
  close: Close,
  more: MoreHorizontal,
  star: Sparkle,
  note: Music,
}

export type IconName = keyof typeof icons

export function Icon({ name }: { name: IconName }) {
  const Glyph = icons[name]
  return <Glyph aria-hidden="true" focusable="false" className="pixel-icon" />
}

const logoUrl = import.meta.env.BASE_URL + 'atmosphere-logo.png'

export function Intro({ dismiss }: { dismiss: () => void }) {
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(dismiss, reduced ? 200 : 600)
    return () => window.clearTimeout(timer)
  }, [dismiss])

  return <div className="pixel-intro" aria-hidden="true">
    <img src={logoUrl} alt="" width={366} height={137} />
    <img className="glitch-copy" src={logoUrl} alt="" width={366} height={137} />
  </div>
}

const tileDelays = [4, 1, 6, 3, 0, 5, 2, 6, 1, 4, 7, 3, 5, 2, 7, 1, 4, 6, 2, 0, 3, 5, 7, 2, 4, 0, 6, 1, 3, 5, 0, 7]

export function PixelSweep({ epoch }: { epoch: number }) {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  useEffect(() => {
    if (!epoch || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const sweep = animate('span', { opacity: [0, .88, 0], transform: ['scale(.96)', 'scale(1)', 'scale(1)'] }, {
      delay: index => tileDelays[index] * .012, duration: .19, times: [0, .25, 1], ease: [.23, 1, .32, 1],
    })
    return () => sweep.stop()
  }, [animate, epoch])
  if (!epoch) return null
  return <div ref={scope} className="pixel-sweep" aria-hidden="true" key={epoch}>
    {tileDelays.map((_, index) => <span key={index} />)}
  </div>
}

const levels = [8, 10, 14, 19, 24, 30, 38, 47, 54, 49, 42, 33, 28, 35, 30, 34, 42, 51, 55, 61, 75, 94, 100, 84, 68, 50, 61, 57, 45, 59, 62, 51, 44, 38, 32, 29, 32, 36, 33, 27, 30, 35, 44, 45, 37, 30, 22, 17, 13, 10, 7]
const desktopLevels = levels.flatMap((level, index) => index % 2 === 0 && index + 1 < levels.length
  ? [level, Math.round((level + levels[index + 1]) / 2)] : [level])
const equalizerRows = 8

export function Equalizer({ active, compact = false }: { active: boolean; compact?: boolean }) {
  const bars = compact ? levels.slice(14, 30) : desktopLevels
  return <div className="pixel-eq" data-active={active} aria-hidden="true"
    style={{ '--rows': equalizerRows } as CSSProperties}>
    {bars.map((size, index) => {
      const peak = Math.max(2, Math.round(size * equalizerRows / 100))
      const echo = index % 3 === 0 ? peak - 1 : Math.ceil(peak * .65)
      return <i key={index} style={{
        '--rest': Math.max(1, Math.ceil(peak * .43)),
        '--peak': peak,
        '--echo': Math.max(1, echo),
      } as CSSProperties} />
    })}
  </div>
}
