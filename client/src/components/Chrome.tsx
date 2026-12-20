import { useEffect, useRef, useState } from 'react'
import { useSession } from '../auth'
import { PixelFire } from './PixelFire'

export function Logo() {
  return (
    <a href="#/" className="logo" aria-label="Yama home">
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="1" y="1" width="22" height="22" fill="#EDEDED" />
        <path d="M12 21V11M6.5 4.5V8.5Q6.5 11 12 11Q17.5 11 17.5 8.5V4.5M12 11V3.5" fill="none" stroke="#111" strokeWidth="2.2" strokeLinecap="square" />
      </svg>
      YAMA
    </a>
  )
}

export function TopBar({ active, mode }: { active: 'submit' | 'runs' | 'live' | 'users' | 'guests'; mode: 'mock' | 'cape' }) {
  const session = useSession()
  return (
    <header className="topbar">
      <Logo />
      <nav aria-label="Main">
        <a href="#/" className={active === 'submit' ? 'on' : ''}>Submit</a>
        <a href="#/runs" className={active === 'runs' ? 'on' : ''}>Runs</a>
        {session?.me.admin
          ? <a href="#/guests" className={active === 'guests' ? 'on' : ''}>Guests</a>
          : <a href="#/" aria-disabled="true" title="Admins only">Guests</a>}
        <a href="#/analysis/last" className={active === 'live' ? 'on' : ''}>Live chamber</a>
        {session?.me.admin && <a href="#/users" className={active === 'users' ? 'on' : ''}>Users</a>}
      </nav>
      <span className="grow" />
      <span className="host"><span className={`led ${mode}`} />{mode === 'mock' ? 'demo mode · simulated guest' : 'Yama · CAPE'}</span>
      {session && (
        <span className="who" title={session.me.admin ? 'Admin: sees and controls every run' : 'Analyst: sees own runs'}>
          {session.me.user}
          <span className={`role ${session.me.admin ? 'admin' : ''}`}>{session.me.admin ? 'ADMIN' : 'ANALYST'}</span>
        </span>
      )}
      {session && <button className="btn" onClick={() => session.signOut()}>Log out</button>}
      <a href="#/" className="btn light">New analysis</a>
    </header>
  )
}

const STEPS = [
  ['Submit', 'your sample'],
  ['Detonate', 'in isolation'],
  ['Watch', 'the live desktop'],
  ['Judge', 'the behaviour'],
  ['Revert', 'to a clean snapshot'],
]

/** Low flames behind the active step's label. Still (absent) when the viewer asks for reduced motion. */
function StepFire() {
  const ref = useRef<HTMLSpanElement>(null)
  const [cols, setCols] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setCols(Math.max(8, Math.round(el.clientWidth / 2)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  return (
    <span ref={ref} className="step-fire" aria-hidden="true">
      {cols > 0 && !still && <PixelFire cols={cols} rows={9} active fps={14} decay={4} heat={22} />}
    </span>
  )
}

/** Bottom strip. `progress` (0 to 1) fills the active step's bar; undefined = looping hint. */
export function Steps({ active, progress }: { active: number; progress?: number }) {
  return (
    <ol className="steps">
      {STEPS.map(([a, b], i) => (
        <li key={a} className={i === active ? 'on' : i < active ? 'done' : ''}>
          {i === active && <StepFire />}
          {i === active && (
            <span className={progress === undefined ? 'bar loop' : 'bar'} style={progress === undefined ? undefined : { transform: `scaleX(${progress})` }} />
          )}
          <span className="a">{a}</span>
          <span className="b">{b}</span>
        </li>
      ))}
    </ol>
  )
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}
