import type { ReactElement } from 'react'
import { faceTransform, faces, iso, pts, type Box } from '../iso'
import { IsoBox } from './IsoBox'
import { DeadHand } from './DeadHand'
import { PixelFire } from './PixelFire'

/**
 * The submit page's story, told with boxes:
 *  idle        the sample (ember cube, labelled FILE / URL / PS1…) waits above the guest VM
 *  opening     the guest's lid slides back
 *  grabbing    fire wakes in the guest; dead hands rise and grip the sample
 *  pulling     the hands drag the sample down, slowly, while the guest VM boots (pull = 0..1)
 *  detonating  lid seals, guest edges pulse ember while it runs
 *  collecting  evidence (PCAP, MEMORY, FILES) rises out of the floor
 *  reverting   guest flashes white and snaps back to its clean snapshot
 */
export type ScenePhase = 'idle' | 'opening' | 'grabbing' | 'pulling' | 'detonating' | 'collecting' | 'reverting'

const OX = 310, OY = 340
const GUEST: Box = { x: -40, y: -40, z: 0, w: 200, d: 200, h: 190 }
const SAMPLE: Box = { x: 20, y: 20, z: 250, w: 80, d: 80, h: 80 }
const ARTIFACTS: (Box & { label: string; face?: 'left' | 'right' })[] = [
  { x: 220, y: -70, z: 0, w: 56, d: 56, h: 60, label: 'PCAP', face: 'right' },
  { x: 230, y: 40, z: 0, w: 56, d: 56, h: 90, label: 'MEMORY' },
  { x: -90, y: 200, z: 0, w: 56, d: 56, h: 50, label: 'FILES' },
]
export const PHASE_CAPTION: Record<ScenePhase, string> = {
  idle: 'WAITING FOR A SAMPLE',
  opening: 'OPENING THE GUEST',
  grabbing: 'THE DEAD REACH UP',
  pulling: 'DRAGGING IT IN · GUEST WAKING',
  detonating: 'SEALED · DETONATING',
  collecting: 'COLLECTING EVIDENCE',
  reverting: 'REVERTING TO CLEAN SNAPSHOT',
}

// Pixel hellfire inside the guest: a box from the left rim corner to the right one, from the front rim corner up.
const FIRE_PX = 6
const FIRE = { x: -174, y: -400, w: 348, h: 370 }
/** armed: an input is ready (file chosen, URL or script entered); the sample turns from grey to ember. */
export function SandboxScene({ phase, sampleLabel, guest = 'WIN10-22H2', armed = true, pull = 0 }: { phase: ScenePhase; sampleLabel: string; guest?: string; armed?: boolean; pull?: number }) {
  // 8-bit feel: the drag moves in whole 4-unit pixels
  const pullY = Math.round((Math.min(1, Math.max(0, pull)) * 262) / 4) * 4
  const g = faces(GUEST, OX, OY)
  const s = faces(SAMPLE, OX, OY)
  const fork = iso(60, 60, 190, OX, OY)
  const grid: ReactElement[] = []
  // the floor the guest stands on: same plane as the box's base, centred under it and its ring
  for (let i = -4; i < 7; i++) {
    const a = iso(i * 60, -240, 0, OX, OY), b = iso(i * 60, 360, 0, OX, OY)
    const c = iso(-240, i * 60, 0, OX, OY), d = iso(360, i * 60, 0, OX, OY)
    grid.push(<line key={`a${i}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#1C1C1C" />, <line key={`b${i}`} x1={c[0]} y1={c[1]} x2={d[0]} y2={d[1]} stroke="#1C1C1C" />)
  }
  return (
    <figure className="scene" data-phase={phase} aria-label={`Sandbox: ${PHASE_CAPTION[phase].toLowerCase()}`}>
      <svg viewBox="0 0 620 600" role="img" aria-hidden="true">
        {grid}
        <ellipse className="ring" cx={OX} cy={OY + 90} rx={280} ry={128} fill="none" stroke="#4A4A4A" strokeDasharray="4 6" />
        <text x={OX + 150} y={OY + 238} className="mono-label">ISOLATED NETWORK</text>
        {ARTIFACTS.map((a, i) => {
          return (
            <g key={a.label} className="artifact" style={{ transitionDelay: `${i * 0.25}s` }}>
              <IsoBox box={a} ox={OX} oy={OY} stroke="#6A6A6A" />
              <text transform={faceTransform(a, a.face ?? 'left', OX, OY)} y={3.5} textAnchor="middle" className="mono-label face-label">{a.label}</text>
            </g>
          )
        })}
        {g.hidden.map(([a, b], i) => <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#333" strokeDasharray="3 4" />)}
        <defs>
          {/* everything inside the guest: the box's silhouette, plus the open air above its back rim */}
          <clipPath id="inside-guest" clipPathUnits="userSpaceOnUse">
            <polygon points={pts([[OX - 174, OY - 2000], [OX + 174, OY - 2000], [OX + 174, OY + 60], [OX, OY + 160], [OX - 174, OY + 60]])} />
          </clipPath>
          <radialGradient id="fire-glow">
            <stop offset="0" stopColor="#FFB347" stopOpacity={0.85} />
            <stop offset="0.45" stopColor="#FF4A12" stopOpacity={0.35} />
            <stop offset="1" stopColor="#FF2A00" stopOpacity={0} />
          </radialGradient>
          <clipPath id="fire-shape" clipPathUnits="userSpaceOnUse">
            <polygon points={pts([[OX - 174, OY - 130], [OX - 98, OY - 400], [OX + 98, OY - 400], [OX + 174, OY - 130], [OX, OY - 30]])} />
          </clipPath>
          <radialGradient id="fire-fade" cx="0.5" cy="1" r="1" gradientTransform="translate(0.5 1) scale(0.62 1) translate(-0.5 -1)">
            <stop offset="0.6" stopColor="#fff" />
            <stop offset="1" stopColor="#fff" stopOpacity={0} />
          </radialGradient>
          <mask id="fire-mask" maskUnits="userSpaceOnUse" x={OX + FIRE.x} y={OY + FIRE.y} width={FIRE.w} height={FIRE.h}>
            <rect x={OX + FIRE.x} y={OY + FIRE.y} width={FIRE.w} height={FIRE.h} fill="url(#fire-fade)" />
          </mask>
        </defs>
        <polygon points={pts(g.top)} fill="#0A0A0A" stroke="#333" />
        <g className="fire">
          <polygon points={pts(g.top)} fill="#3A0A02" />
          <g clipPath="url(#fire-shape)" mask="url(#fire-mask)">
            <foreignObject x={OX + FIRE.x} y={OY + FIRE.y} width={FIRE.w} height={FIRE.h}>
              <PixelFire cols={Math.round(FIRE.w / FIRE_PX)} rows={Math.round(FIRE.h / FIRE_PX)} active={phase === 'grabbing' || phase === 'pulling' || phase === 'detonating'} />
            </foreignObject>
          </g>
          <ellipse className="glow" cx={OX} cy={OY - 130} rx={210} ry={125} fill="url(#fire-glow)" />
          <ellipse className="glow" cx={OX} cy={OY - 230} rx={150} ry={150} fill="url(#fire-glow)" opacity={0.55} />
        </g>
        <g className="lid">
          <polygon points={pts(g.top)} fill="#151515" stroke="#5A5A5A" strokeWidth={1.2} />
          <g transform={`translate(${fork[0]},${fork[1]}) scale(1,.58) rotate(45)`}>
            <path d="M0 34V4M-14 -18V-6Q-14 4 0 4Q14 4 14 -6V-18M0 4V-24" fill="none" stroke="#5A5A5A" strokeWidth={2} />
          </g>
        </g>
        <g clipPath="url(#inside-guest)">
        <g className="hands">
          <DeadHand x={OX - 132} y={OY - 104} rotate={0} scale={0.85} grabs={false} className="h4" />
          <DeadHand x={OX + 134} y={OY - 100} rotate={0} scale={0.8} grabs={false} className="h5" />
        </g>
        <g className="pull" style={{ transform: `translateY(${pullY}px)` }}>
        <g className={`sample${armed ? ' armed' : ''}`}><g className="sample-bob">
          <polygon points={pts(s.left)} fill="var(--sample)" />
          <polygon points={pts(s.right)} fill="var(--sample)" opacity={0.78} />
          <polygon points={pts(s.top)} fill="var(--sample)" opacity={0.9} stroke="#fff" strokeOpacity={0.35} />
          <text transform={faceTransform(SAMPLE, 'left', OX, OY)} y={5} textAnchor="middle" className="mono-label sample-label" style={{ fontSize: 15, letterSpacing: 1 }}>{sampleLabel}</text>
        </g></g>
        <g className="hands">
          <DeadHand x={OX - 58} y={OY - 156} rotate={0} className="h1" />
          <DeadHand x={OX + 58} y={OY - 156} rotate={0} className="h2" />
          <DeadHand x={OX + 2} y={OY - 114} rotate={0} scale={1.1} className="h3" />
        </g>
        </g>
        </g>
        <polygon className="wire" points={pts(g.left)} fill="#111" stroke="#5A5A5A" strokeWidth={1.2} />
        <polygon className="wire" points={pts(g.right)} fill="#111" stroke="#5A5A5A" strokeWidth={1.2} />
        <text transform={faceTransform(GUEST, 'right', OX, OY)} y={4} textAnchor="middle" className="mono-label guest-label">{guest} · GUEST</text>
        <g className="hot">
          {[g.left, g.right, g.top].map((f, i) => <polygon key={i} points={pts(f)} fill="none" stroke="var(--accent)" strokeWidth={2} />)}
        </g>
        <g className="flash">
          <polygon points={pts(g.left)} fill="#EDEDED" />
          <polygon points={pts(g.right)} fill="#EDEDED" opacity={0.85} />
        </g>
      </svg>
      <figcaption className="phase"><span className="dot" />{PHASE_CAPTION[phase]}</figcaption>
    </figure>
  )
}
