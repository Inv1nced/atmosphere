import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react'
import { mountGlassOptics } from './glass-optics'
import './glass-player.css'

const motionQuery = '(prefers-reduced-motion: reduce)'
const clampAngle = (angle: number) => Math.max(-35, Math.min(35, angle))

function GlassObject({ active, children }: { active: boolean; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const pose = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 })
  const drag = useRef<{ id: number; x: number; y: number; angleX: number; angleY: number } | null>(null)

  useEffect(() => {
    const element = panel.current
    if (!active || !element) return
    const media = window.matchMedia(motionQuery)
    const optics = canvas.current ? mountGlassOptics(canvas.current) : undefined
    let request = 0
    let previous = 0
    let phase = 0

    function draw(now: number) {
      const dt = previous ? Math.min((now - previous) / 1000, 0.05) : 0
      previous = now
      if (!drag.current && !media.matches) phase += dt * (2 * Math.PI / 23)
      const current = pose.current
      const follow = media.matches ? 1 : 1 - Math.exp(-dt * (drag.current ? 27 : 5))
      current.x += (current.targetX - current.x) * follow
      current.y += (current.targetY - current.y) * follow
      // The direction of a small tilt makes a continuous orbit around the face.
      const orbit = media.matches ? 0 : 4
      const x = current.x + Math.sin(phase) * orbit
      const y = current.y + Math.cos(phase) * orbit
      optics?.draw(x, y)
      if (element) element.style.transform = `rotateX(${x}deg) rotateY(${y}deg)`
      request = window.requestAnimationFrame(draw)
    }

    request = window.requestAnimationFrame(draw)
    return () => {
      window.cancelAnimationFrame(request)
      optics?.close()
      drag.current = null
      pose.current = { x: 0, y: 0, targetX: 0, targetY: 0 }
      element.removeAttribute('data-dragging')
    }
  }, [active])

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return
    if ((event.target as Element).closest('button, input, a')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, angleX: pose.current.x, angleY: pose.current.y }
    event.currentTarget.setAttribute('data-dragging', '')
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const origin = drag.current
    if (!origin || origin.id !== event.pointerId) return
    pose.current.targetX = clampAngle(origin.angleX - (event.clientY - origin.y) * 0.23)
    pose.current.targetY = clampAngle(origin.angleY + (event.clientX - origin.x) * 0.23)
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    pose.current.targetX = 0
    pose.current.targetY = 0
    event.currentTarget.removeAttribute('data-dragging')
  }

  return <div className="glass-stage">
    <div className="glass-object" ref={panel} onPointerDown={start} onPointerMove={move}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <div className="glass-volume" aria-hidden="true" />
      <div className="glass-surface" aria-hidden="true" />
      <canvas className="glass-optics" aria-hidden="true" ref={canvas} />
      {children}
    </div>
  </div>
}

export function GlassPlayer({ open, onDismiss, children }: {
  open: boolean; onDismiss: () => void; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open) {
      element.removeAttribute('data-closing')
      if (!element.open) element.showModal()
      return
    }
    if (!element.open) return
    element.setAttribute('data-closing', '')
    const timeout = window.setTimeout(() => element.close(), window.matchMedia(motionQuery).matches ? 0 : 250)
    return () => window.clearTimeout(timeout)
  }, [open])

  return <dialog className="glass-player" ref={dialog} aria-label="Полноэкранный плеер"
    onCancel={event => { event.preventDefault(); onDismiss() }}>
    <div className="glass-viewport">
      <button className="glass-close" type="button" aria-label="Свернуть плеер" title="Свернуть плеер (Esc)"
        onClick={onDismiss}>
        <span aria-hidden="true" />
      </button>
      <GlassObject active={open}>{children}</GlassObject>
    </div>
  </dialog>
}
