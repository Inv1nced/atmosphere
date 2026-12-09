import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import './expanded-player.css'

const fallbackGlow = '#5565a9'

function useCoverGlow(cover?: string) {
  const [sample, setSample] = useState<{ cover: string; color: string }>()
  useEffect(() => {
    if (!cover) return
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 12
      const context = canvas.getContext('2d')
      if (!context) return
      context.drawImage(image, 0, 0, 12, 12)
      const data = context.getImageData(0, 0, 12, 12).data
      let red = 0, green = 0, blue = 0, total = 0
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, alpha] = data.subarray(i, i + 4)
        const weight = (Math.max(r, g, b) - Math.min(r, g, b)) * alpha
        red += r * weight
        green += g * weight
        blue += b * weight
        total += weight
      }
      if (total) setSample({ cover, color: `rgb(${red / total} ${green / total} ${blue / total})` })
    }
    image.src = cover
    return () => { image.onload = null }
  }, [cover])
  return sample?.cover === cover ? sample?.color ?? fallbackGlow : fallbackGlow
}

export function ExpandedPlayer({ open, onDismiss, cover, title, artist, link, trackKey, children }: {
  open: boolean; onDismiss: () => void; cover?: string; title: string; artist?: string
  link?: string; trackKey?: string; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const glow = useCoverGlow(open ? cover : undefined)
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
  }, [open])

  return <dialog className="expanded-player" ref={dialog} aria-label="Полноэкранный плеер"
    onCancel={event => { event.preventDefault(); onDismiss() }}>
    {open && <div className="expanded-scene" style={{ '--cover-glow': glow } as CSSProperties}>
      <button className="expanded-close" type="button" aria-label="Свернуть плеер" title="Свернуть плеер (Esc)" onClick={onDismiss}>
        <span aria-hidden="true">⌄</span>
      </button>
      <div className="expanded-layout">
        <div className="expanded-art" key={trackKey}>
          {cover ? <img src={cover} alt="" referrerPolicy="no-referrer" /> : <span aria-hidden="true">♪</span>}
        </div>
        <div className="expanded-details">
          <div className="expanded-track" key={trackKey}>
            <h2>{link ? <a href={link} target="_blank" rel="noreferrer">{title}</a> : title}</h2>
            {artist && <p>{artist}</p>}
          </div>
          {children}
        </div>
      </div>
    </div>}
  </dialog>
}
