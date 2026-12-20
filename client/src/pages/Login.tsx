import { useState, type FormEvent } from 'react'
import { api, type Me } from '../api'
import { IDLE_MINUTES } from '../auth'
import { Logo } from '../components/Chrome'
import { SandboxScene, type ScenePhase } from '../components/SandboxScene'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Yama's own front door. Accounts are CAPE's; admins are CAPE staff. */
export function LoginPage({ notice, onIn }: { notice: string | null; onIn: (me: Me) => void }) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState<ScenePhase>('idle')
  const [pull, setPull] = useState(0)
  const armed = user.trim().length > 0 && password.length > 0

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!armed || busy) return
    setBusy(true)
    setError(null)
    setPhase('opening')
    try {
      const me = await api.login(user.trim(), password)
      // The dead take you in.
      setPhase('grabbing')
      await sleep(900)
      setPhase('pulling')
      setPull(1)
      await sleep(700)
      onIn(me)
    } catch (err) {
      setPhase('idle')
      setPull(0)
      setBusy(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className="page">
      <header className="topbar">
        <Logo />
        <span className="grow" />
        <span className="host"><span className={`led ${api.mode}`} />{api.mode === 'mock' ? 'demo mode · any password, "admin" is admin' : 'Yama · CAPE'}</span>
      </header>
      <div className="submit-grid login-grid">
        <section className="hero">
          <div className="eyebrow up">YAMA · RESTRICTED CHAMBER</div>
          <h1 className="up d1">State your<br />name</h1>
          <p className="lede up d2">Yama detonates live malware. Only known analysts get in, and every run you start is signed with your name.</p>

          <form className="panel login up d3" onSubmit={submit} aria-label="Log in">
            <label className="field">
              <span>USER</span>
              <input autoFocus autoComplete="username" value={user} onChange={(e) => setUser(e.target.value)} placeholder="your CAPE username" disabled={busy} />
            </label>
            <label className="field">
              <span>PASSWORD</span>
              <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
            </label>
            <div className="go">
              <button className="btn accent" type="submit" disabled={!armed || busy} onMouseEnter={() => !busy && armed && setPhase('opening')} onMouseLeave={() => !busy && setPhase('idle')}>
                {busy ? 'Checking…' : 'Enter'}
              </button>
              <span className="m">SIGNED OUT AFTER {IDLE_MINUTES} MIN IDLE · ACCOUNTS COME FROM THE ADMIN</span>
            </div>
          </form>
          {error ? <p className="error" role="alert">{error}</p> : notice ? <p className="notice" role="status">{notice}</p> : null}
        </section>
        <section className="scene-wrap" aria-hidden="true">
          <SandboxScene phase={phase} sampleLabel="YOU" armed={armed} pull={pull} />
        </section>
      </div>
    </div>
  )
}
