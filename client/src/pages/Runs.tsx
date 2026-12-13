import { useEffect, useState } from 'react'
import { ACTIVE, api, busyMessage, type Busy, type Run } from '../api'
import { useSession } from '../auth'
import { TopBar } from '../components/Chrome'
import { endAndWatch } from '../ending'

const STATUS_LABEL: Record<string, string> = {
  pending: 'queued', running: 'running', distributed: 'running', completed: 'processing',
  reported: 'judged', failed_analysis: 'failed', failed_processing: 'failed', failed_reporting: 'failed',
}

function when(ms?: number) {
  if (!ms) return '—'
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Admins see and control every run; analysts see their own. */
export function RunsPage() {
  const session = useSession()!
  const admin = session.me.admin
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [busy, setBusy] = useState<Busy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<number | null>(null)
  const [poke, setPoke] = useState(0)
  const [endNotes, setEndNotes] = useState<Record<number, string>>({})

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const [r, b] = await Promise.all([api.runs(), api.busy()])
        if (!alive) return
        setRuns(r); setBusy(b); setError(null)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      }
      if (alive) timer = setTimeout(load, api.mode === 'cape' ? 10_000 : 2_000)
    }
    load()
    return () => { alive = false; clearTimeout(timer) }
  }, [poke])

  async function act(id: number, what: 'end' | 'delete') {
    setWorking(id)
    setConfirm(null)
    setError(null)
    const note = (t: string | null) => setEndNotes((m) => { const n = { ...m }; if (t) n[id] = t; else delete n[id]; return n })
    try {
      if (what === 'end') await endAndWatch(id, note)
      else await api.remove(id)
    } catch (e) {
      note(null)
      setError(`#${id}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setWorking(null)
      setPoke((n) => n + 1)
      if (what === 'end') setTimeout(() => note(null), 8000)
    }
  }

  const full = busy ? busyMessage(busy) : null
  return (
    <div className="page">
      <TopBar active="runs" mode={api.mode} />
      <section className="runs">
        <div className="eyebrow up">{admin ? 'ADMIN · EVERY ANALYST' : `ANALYST · ${session.me.user.toUpperCase()}`}</div>
        <h1 className="up d1">{admin ? 'Every run' : 'Your runs'}</h1>
        {busy && (
          <p className={`capacity up d2 ${full ? 'full' : ''}`}>
            <span className="led-sq" />
            {busy.active.length} of {busy.machines} sandbox{busy.machines > 1 ? 'es' : ''} busy
            {busy.active.length > 0 && ` · ${busy.active.map((r) => `#${r.id} ${r.user}`).join(', ')}`}
            {full && !admin && ' · new runs wait until one ends. Kindly check with the admin.'}
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {Object.entries(endNotes).map(([id, t]) => <p key={id} className="end-note m" role="status">#{id} · {t}</p>)}
        <div className="table up d3" role="table" aria-label="Runs">
          <div className="tr th" role="row">
            <span role="columnheader">#</span><span role="columnheader">Sample</span><span role="columnheader">Analyst</span>
            <span role="columnheader">Status</span><span role="columnheader">Started</span><span role="columnheader" className="acts">Actions</span>
          </div>
          {runs === null && !error && <div className="tr empty">Loading…</div>}
          {runs?.length === 0 && <div className="tr empty">No runs yet. <a href="#/">Detonate something.</a></div>}
          {runs?.map((r) => {
            const live = ACTIVE.has(r.status)
            const mine = r.user === session.me.user
            return (
              <div key={r.id} className={`tr ${live ? 'live' : ''}`} role="row">
                <span className="mono">{r.id}</span>
                <span className="target" title={r.target}>{r.target}{r.interactive && <em> · interactive</em>}</span>
                <span className={mine ? '' : 'other'}>{r.user}</span>
                <span className={`st ${r.status.startsWith('failed') ? 'bad' : live ? 'hot' : ''}`} title={endNotes[r.id]}>{endNotes[r.id] ? 'ending' : STATUS_LABEL[r.status] ?? r.status}</span>
                <span className="mono">{when(r.startedAt ?? r.addedAt)}</span>
                <span className="acts">
                  <a className="btn" href={`#/analysis/${r.id}`}>Open</a>
                  {live && api.end && (mine || admin) && (
                    <button className="btn danger" disabled={working === r.id || !!endNotes[r.id]} onClick={() => act(r.id, 'end')}>{working === r.id ? 'Ending…' : 'End'}</button>
                  )}
                  {admin && !live && (confirm === r.id ? (
                    <button className="btn danger solid" disabled={working === r.id} onClick={() => act(r.id, 'delete')}>Delete #{r.id} for good</button>
                  ) : (
                    <button className="btn" disabled={working === r.id} onClick={() => setConfirm(r.id)}>Delete</button>
                  ))}
                </span>
              </div>
            )
          })}
        </div>
        {admin && <p className="m foot">Delete removes the run, its report and its files from Yama. It can't be undone. A running run must be ended first.</p>}
      </section>
    </div>
  )
}
