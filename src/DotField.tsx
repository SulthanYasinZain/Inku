import { useEffect, useRef, useState } from 'react'

const SPACING = 22
const POINTER_RADIUS = 125
const OPACITY_LEVELS = 9
const FRAME_INTERVAL = 1000 / 30 - 1

export function DotField({ pauseLabel, resumeLabel }: { pauseLabel: string; resumeLabel: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const elapsed = useRef(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    const element = canvasRef.current
    const hero = element?.parentElement
    const drawingContext = element?.getContext('2d')
    if (!element || !hero || !drawingContext) return
    const canvas = element
    const context = drawingContext

    const ink = getComputedStyle(canvas).getPropertyValue('--color-ink').trim()
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    let width = 0
    let height = 0
    let visible = false
    let frame: number | null = null
    let lastFrame = 0
    let pointer: { x: number; y: number } | null = null

    function draw(time: number) {
      const paths = Array.from({ length: OPACITY_LEVELS }, () => new Path2D())
      // Two slow waves drift through a regular grid; the dots never leave their cells.
      for (let y = (height % SPACING) / 2; y < height; y += SPACING) {
        for (let x = (width % SPACING) / 2; x < width; x += SPACING) {
          const swell = Math.sin(x * 0.010 - y * 0.013 + time * 0.45)
          const drift = Math.cos(x * 0.017 + y * 0.008 - time * 0.32)
          const wave = 0.5 + swell * 0.32 + drift * 0.18
          let light = 0
          if (pointer) {
            const dx = x - pointer.x
            const dy = y - pointer.y
            light = Math.max(0, 1 - (dx * dx + dy * dy) / (POINTER_RADIUS * POINTER_RADIUS)) ** 2
          }
          const level = Math.min(OPACITY_LEVELS - 1, Math.round(wave * 6 + light * 2))
          const radius = 0.77 + wave * 0.46
          const dx = x + drift * 2.2
          const dy = y + swell * 2.8
          const path = paths[level]
          path.moveTo(dx + radius, dy)
          path.arc(dx, dy, radius, 0, Math.PI * 2)
        }
      }

      context.clearRect(0, 0, width, height)
      context.fillStyle = ink
      // Batch by opacity to keep the number of canvas paint calls fixed.
      for (const [level, path] of paths.entries()) {
        context.globalAlpha = 0.06 + level * 0.025
        context.fill(path)
      }
    }

    function render(now: number) {
      if (now - lastFrame >= FRAME_INTERVAL) {
        if (lastFrame) elapsed.current += Math.min(now - lastFrame, 70) / 1000
        lastFrame = now
        draw(elapsed.current)
      }
      frame = requestAnimationFrame(render)
    }

    function stop() {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      lastFrame = 0
      pointer = null
    }

    function sync() {
      if (visible && !document.hidden && !preference.matches && !paused) {
        if (frame === null) frame = requestAnimationFrame(render)
      } else {
        stop()
        if (visible && !document.hidden) draw(preference.matches ? 0 : elapsed.current)
      }
    }

    function resize() {
      width = canvas.clientWidth
      height = canvas.clientHeight
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      draw(preference.matches ? 0 : elapsed.current)
    }

    function move(event: PointerEvent) {
      if (frame === null || event.pointerType === 'touch') return
      const rect = canvas.getBoundingClientRect()
      pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    function forgetPointer() {
      pointer = null
    }

    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    const observer = new ResizeObserver(resize)
    resize()
    intersection.observe(hero)
    observer.observe(canvas)
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', sync)
    preference.addEventListener('change', sync)
    hero.addEventListener('pointermove', move)
    hero.addEventListener('pointerleave', forgetPointer)

    return () => {
      stop()
      intersection.disconnect()
      observer.disconnect()
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', sync)
      preference.removeEventListener('change', sync)
      hero.removeEventListener('pointermove', move)
      hero.removeEventListener('pointerleave', forgetPointer)
    }
  }, [paused])

  return (
    <>
      <canvas ref={canvasRef} aria-hidden="true" className="landing-dots" />
      <button type="button" className="landing-motion" onClick={() => setPaused((previous) => !previous)}>
        {paused ? resumeLabel : pauseLabel}
      </button>
    </>
  )
}
