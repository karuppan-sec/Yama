// Isometric projection helpers shared by the scene and the severity blocks.
const C = Math.cos(Math.PI / 6)
const S = 0.5

export type Pt = [number, number]
export function iso(x: number, y: number, z: number, ox = 0, oy = 0, k = 1): Pt {
  return [ox + (x - y) * C * k, oy + (x + y) * S * k - z * k]
}
export const pts = (l: Pt[]) => l.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ')

export interface Box { x: number; y: number; z: number; w: number; d: number; h: number }
export function faces(b: Box, ox: number, oy: number, k = 1) {
  const p = (x: number, y: number, z: number) => iso(x, y, z, ox, oy, k)
  const { x, y, z, w, d, h } = b
  return {
    top: [p(x, y, z + h), p(x + w, y, z + h), p(x + w, y + d, z + h), p(x, y + d, z + h)],
    left: [p(x, y + d, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x, y + d, z + h)],
    right: [p(x + w, y, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x + w, y, z + h)],
    hidden: [[p(x, y, z), p(x + w, y, z)], [p(x, y, z), p(x, y + d, z)], [p(x, y, z), p(x, y, z + h)]] as [Pt, Pt][],
  }
}

/** SVG transform that lays text flat on a box's left (front, y+d) or right (x+w) face, centred at the face's middle. */
export function faceTransform(b: Box, face: 'left' | 'right', ox: number, oy: number, k = 1) {
  const { x, y, z, w, d, h } = b
  const [cx, cy] = face === 'left' ? iso(x + w / 2, y + d, z + h / 2, ox, oy, k) : iso(x + w, y + d / 2, z + h / 2, ox, oy, k)
  const a = C.toFixed(4), s = (face === 'left' ? S : -S).toFixed(4)
  return `matrix(${a},${s},0,1,${cx.toFixed(1)},${cy.toFixed(1)})`
}
