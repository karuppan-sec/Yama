import { faces, pts, type Box } from '../iso'

interface Props { box: Box; ox: number; oy: number; variant?: 'wire' | 'solid'; stroke?: string; showHidden?: boolean; className?: string }

export function IsoBox({ box, ox, oy, variant = 'wire', stroke = '#5A5A5A', showHidden = false, className }: Props) {
  const f = faces(box, ox, oy)
  if (variant === 'solid') {
    return (
      <g className={className}>
        <polygon points={pts(f.left)} fill="var(--accent)" />
        <polygon points={pts(f.right)} fill="var(--accent)" opacity={0.78} />
        <polygon points={pts(f.top)} fill="var(--accent)" opacity={0.9} stroke="#fff" strokeOpacity={0.35} />
      </g>
    )
  }
  return (
    <g className={className}>
      {showHidden && f.hidden.map(([a, b], i) => <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#333" strokeDasharray="3 4" />)}
      <polygon className="wire" points={pts(f.left)} fill="#111" stroke={stroke} strokeWidth={1.2} />
      <polygon className="wire" points={pts(f.right)} fill="#111" stroke={stroke} strokeWidth={1.2} />
      <polygon className="wire" points={pts(f.top)} fill="#151515" stroke={stroke} strokeWidth={1.2} />
    </g>
  )
}
