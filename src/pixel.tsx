import { useAnimate } from 'motion/react-mini'
import { useEffect } from 'react'

import {
  ArrowBarLeft, ArrowBarRight, CellularSignal3, ChevronLeft, ChevronRight,
  Close, GearSolid, Heart, Library, MoreHorizontal, Music, PauseSolid, Play,
  Repeat, Search, Shuffle, Sparkle, Volume2,
} from 'pixelarticons/react'

const icons = {
  heart: Heart,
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
export function Equalizer({ active, compact = false }: { active: boolean; compact?: boolean }) {
  const bars = compact ? levels.slice(14, 30) : levels
  return <div className="pixel-eq" data-active={active} aria-hidden="true">
    {bars.map((size, index) => <i key={index} style={{
      height: size + '%',
      animationDelay: -(index * 89 % 430) + 'ms',
      animationDuration: 440 + index * 31 % 410 + 'ms',
    }} />)}
  </div>
}
