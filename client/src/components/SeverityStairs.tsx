import type { Signature } from '../api'
import { iso } from '../iso'
import { IsoBox } from './IsoBox'

/**
 * One block per signature, left to right in the order Yama saw them.
 * Height = severity (0 to 10). Severity 8+ is solid ember. The newest block pings.
 * Blocks animate in as they arrive, so a live run visibly builds its case.
 */
export function SeverityStairs({ signatures }: { signatures: Signature[] }) {
  const OX = 88, OY = 150
  const shown = signatures.slice(0, 8)
  return (
    <figure className="stairs">
      <svg viewBox="0 0 320 270" role="img" aria-label={`${shown.length} signatures by severity, in the order seen`}>
        {shown.map((s, j) => {
          const hot = s.severity >= 8
          const h = Math.max(6, s.severity * 13)
          const top = iso(j * 34 + 15, 15, h, OX, OY)
          const newest = j === shown.length - 1
          return (
            <g key={`${j}-${s.name}`}>
              <g className="stair">
                <IsoBox box={{ x: j * 34, y: 0, z: 0, w: 30, d: 30, h }} ox={OX} oy={OY} variant={hot ? 'solid' : 'wire'} />
                <text x={top[0] - 4} y={top[1] - 10} className="mono-label" fill={hot ? 'var(--accent)' : '#8A8A8A'}>{s.severity}</text>
              </g>
              {newest && <circle className="ping" cx={top[0]} cy={top[1]} r={16} fill="none" stroke="var(--accent)" strokeWidth={1.5} />}
            </g>
          )
        })}
      </svg>
      <figcaption className="mono-caption">ONE BLOCK PER SIGNATURE · HEIGHT = SEVERITY · IN THE ORDER SEEN</figcaption>
    </figure>
  )
}
