import { useEffect, useRef } from 'react'

/**
 * 8-bit "hellfire": classic pixel fire (heat rises from a hot floor, cooling and drifting at random),
 * tall and swaying, near-white core, red-black edges, with single-pixel sparks. Only runs while active.
 */
const STOPS = ['#0A0207', '#3A0610', '#8A0E12', '#E0261A', '#FF6A1E', '#FFD05A', '#E8FFF0']
const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16))
function ramp(n: number): (number[] | null)[] {
  const out: (number[] | null)[] = [null]
  for (let i = 1; i <= n; i++) {
    const t = ((i - 1) / (n - 1)) * (STOPS.length - 1), a = Math.floor(t), b = Math.min(STOPS.length - 1, a + 1), u = t - a
    const A = hex(STOPS[a]), B = hex(STOPS[b])
    out.push(A.map((v, j) => Math.round(v + (B[j] - v) * u)))
  }
  return out
}
const PAL = ramp(30)
const MAX = PAL.length - 1

export function PixelFire({ cols, rows, active, fps = 24, decay = 2, heat = MAX }: { cols: number; rows: number; active: boolean; fps?: number; decay?: number; heat?: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv || !active) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const w = cols, h = rows, f = new Float32Array(w * h), img = ctx.createImageData(w, h)
    let sparks: { x: number; y: number; life: number }[] = []
    function step() {
      for (let x = 0; x < w; x++) f[(h - 1) * w + x] = heat
      for (let x = 0; x < w; x++) for (let y = 1; y < h; y++) {
        const src = y * w + x, v = f[src]
        if (!v) { f[src - w] = 0; continue }
        const r = (Math.random() * 3.99) | 0
        const nv = v - (r & 1) * decay
        f[Math.max(0, src - r + 1 - w)] = nv < 0 ? 0 : nv
      }
      for (let i = 0; i < w * h; i++) {
        const c = PAL[Math.min(MAX, f[i] | 0)], o = i * 4
        if (!c) { img.data[o + 3] = 0; continue }
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255
      }
      ctx!.putImageData(img, 0, 0)
      if (Math.random() < 0.5) sparks.push({ x: (w * 0.25 + Math.random() * w * 0.5) | 0, y: h - 8, life: 16 + ((Math.random() * 16) | 0) })
      sparks = sparks.filter((s) => s.life-- > 0)
      for (const s of sparks) {
        s.y -= 1
        if (Math.random() < 0.35) s.x += Math.random() < 0.5 ? -1 : 1
        ctx!.fillStyle = s.life > 9 ? '#FFF1D0' : '#E0261A'
        ctx!.fillRect(s.x, s.y, 1, 1)
      }
    }
    for (let i = 0; i < h; i++) step() // start already burning
    let raf = 0, last = 0
    const loop = (t: number) => {
      if (t - last >= 1000 / fps) { last = t; step() }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [active, cols, rows, fps, decay, heat])
  return <canvas ref={ref} width={cols} height={rows} className="pixel-fire" />
}
