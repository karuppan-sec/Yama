import { useEffect, useState } from 'react'
import { useSession } from '../auth'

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

export function TopBar({ active, mode }: { active: 'submit' | 'runs' | 'live'; mode: 'mock' | 'cape' }) {
  const session = useSession()
  return (
    <header className="topbar">
      <Logo />
      <nav aria-label="Main">
        <a href="#/" className={active === 'submit' ? 'on' : ''}>Submit</a>
        <a href="#/runs" className={active === 'runs' ? 'on' : ''}>Runs</a>
        <a href="#/" aria-disabled="true" title="Coming soon">Guests</a>
        <a href="#/analysis/last" className={active === 'live' ? 'on' : ''}>Live chamber</a>
      </nav>
      <span className="grow" />
      <span className="host"><span className={`led ${mode}`} />{mode === 'mock' ? 'demo mode · simulated guest' : 'yama · CAPE'}</span>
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

/** Bottom strip. `progress` (0 to 1) fills the active step's bar; undefined = looping hint. */
export function Steps({ active, progress }: { active: number; progress?: number }) {
  return (
    <ol className="steps">
      {STEPS.map(([a, b], i) => (
        <li key={a} className={i === active ? 'on' : i < active ? 'done' : ''}>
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
