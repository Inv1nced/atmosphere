import { useEffect, useState } from 'react'

function extractAccent(image: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 16
  const context = canvas.getContext('2d')
  if (!context) return
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  const hues = Array.from({ length: 8 }, () => ({ red: 0, green: 0, blue: 0, weight: 0 }))

  for (let index = 0; index < data.length; index += 4) {
    const [red, green, blue, alpha] = data.subarray(index, index + 4)
    const high = Math.max(red, green, blue)
    const low = Math.min(red, green, blue)
    const lightness = (high + low) / 2
    const chroma = high - low
    if (alpha < 192 || chroma < 24 || lightness < 35 || lightness > 225) continue

    const hue = Math.atan2(Math.sqrt(3) * (green - blue), 2 * red - green - blue)
    const bucket = hues[Math.round(hue * 4 / Math.PI + 8) % hues.length]
    const weight = chroma * (1 - Math.abs(lightness - 128) / 128)
    bucket.red += red * weight
    bucket.green += green * weight
    bucket.blue += blue * weight
    bucket.weight += weight
  }

  const accent = hues.reduce((best, hue) => hue.weight > best.weight ? hue : best)
  if (!accent.weight) return
  return `rgb(${[accent.red, accent.green, accent.blue].map(value => Math.round(value / accent.weight)).join(' ')})`
}

export function useCoverAccent(src?: string) {
  const [accent, setAccent] = useState<{ src: string; color: string }>()

  useEffect(() => {
    if (!src) return
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    image.onload = () => {
      try {
        const color = extractAccent(image)
        if (color) setAccent({ src, color })
      } catch {
        // Artwork that cannot be sampled keeps the default player palette.
      }
    }
    image.src = src
    return () => { image.onload = null }
  }, [src])

  return accent?.src === src ? accent?.color : undefined
}
