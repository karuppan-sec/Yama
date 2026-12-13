/**
 * An 8-bit skeleton hand and forearm reaching up out of the guest, to match the pixel hellfire.
 * Bones are rasterised on a pixel grid (joints brighter, black outline, lit orange from the fire below).
 * Drawn fingers-up with the wrist at 0,0 and the arm running down; open and gripping poses swap while it pulls.
 */
type Pt = [number, number]
const PX = 4 // scene units per pixel
const GW = 17, GH = 80 // grid
const WRIST: Pt = [8, 16]

function line([x0, y0]: Pt, [x1, y1]: Pt, put: (x: number, y: number) => void) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1
  let err = dx + dy
  for (;;) {
    put(x0, y0)
    if (x0 === x1 && y0 === y1) break
    const e2 = 2 * err
    if (e2 >= dy) { err += dy; x0 += sx }
    if (e2 <= dx) { err += dx; y0 += sy }
  }
}

// knuckles and fingers (grid coords, y down)
const KNUCKLES: Pt[] = [[3, 9], [6, 8], [10, 8], [13, 9]]
const OPEN: Pt[][] = [
  [[3, 9], [2, 6], [1, 3], [1, 1]],
  [[6, 8], [6, 5], [5, 2], [5, 0]],
  [[10, 8], [10, 5], [11, 2], [11, 0]],
  [[13, 9], [14, 6], [15, 4], [15, 2]],
]
const GRIP: Pt[][] = [
  [[3, 9], [3, 6], [5, 5], [6, 6]],
  [[6, 8], [6, 5], [8, 4], [9, 5]],
  [[10, 8], [10, 5], [8, 4], [7, 5]],
  [[13, 9], [13, 6], [11, 5], [10, 6]],
]
const THUMB_OPEN: Pt[] = [[6, 14], [3, 12], [1, 10], [0, 8]]
const THUMB_GRIP: Pt[] = [[6, 14], [4, 12], [4, 10], [6, 9]]

const BONE = '#D9CDB2', JOINT = '#F4EBD6', SHADE = '#9E8F76', LINE = '#160B07', LIT = '#FF8A3A'

function sprite(fingers: Pt[][], thumb: Pt[]) {
  const g: (string | null)[][] = Array.from({ length: GH }, () => Array(GW).fill(null))
  const put = (c: string) => (x: number, y: number) => { if (x >= 0 && x < GW && y >= 0 && y < GH) g[y][x] = c }
  // forearm: radius and ulna with a gap, knobby wrist
  line([6, 18], [5, GH - 1], put(SHADE)); line([10, 18], [11, GH - 1], put(BONE))
  ;[[5, 16], [6, 16], [7, 17], [9, 17], [10, 16], [11, 16]].forEach(([x, y]) => put(JOINT)(x, y))
  // carpals and metacarpals
  ;[[6, 15], [7, 15], [8, 15], [9, 15], [10, 15], [7, 14], [9, 14]].forEach(([x, y]) => put(BONE)(x, y))
  KNUCKLES.forEach((k) => line([8, 14], k, put(SHADE)))
  for (const f of [...fingers, thumb]) {
    for (let i = 0; i < f.length - 1; i++) line(f[i], f[i + 1], put(BONE))
    f.slice(0, -1).forEach(([x, y]) => put(JOINT)(x, y))
    const [tx, ty] = f[f.length - 1]
    put(LINE)(tx, ty) // dark claw tip
  }
  // outline + fire light: empty pixels next to bone go black; bone pixels with empty space below glow orange
  const out: Record<string, string[]> = {}
  const add = (c: string, x: number, y: number) => ((out[c] ??= []).push(`M${x} ${y}h1v1h-1z`))
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const c = g[y][x]
    if (c) { add(c !== LINE && y + 1 < GH && !g[y + 1][x] ? LIT : c, x, y); continue }
    let near = false
    for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) { const r = g[y + dy]?.[x + dx]; if (r && r !== LINE) { near = true; break } }
    if (near) add(LINE, x, y)
  }
  return Object.entries(out).map(([fill, d]) => ({ fill, d: d.join('') }))
}

const OPEN_SPRITE = sprite(OPEN, THUMB_OPEN)
const GRIP_SPRITE = sprite(GRIP, THUMB_GRIP)

function Pose({ grip }: { grip: boolean }) {
  return (
    <g className={grip ? 'pose-grip' : 'pose-open'}>
      {(grip ? GRIP_SPRITE : OPEN_SPRITE).map((p) => <path key={p.fill} d={p.d} fill={p.fill} />)}
    </g>
  )
}

export function DeadHand({ x, y, rotate = 0, scale = 1, grabs = true, className = '' }: { x: number; y: number; rotate?: number; scale?: number; grabs?: boolean; className?: string }) {
  return (
    <g transform={`translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${rotate}) scale(${scale})`}>
      <g className={`hand ${grabs ? 'grabs' : 'reaches'} ${className}`}>
        <g transform={`scale(${PX}) translate(${-WRIST[0] - 0.5},${-WRIST[1]})`} shapeRendering="crispEdges">
          <Pose grip={false} />
          {grabs && <Pose grip />}
        </g>
      </g>
    </g>
  )
}
