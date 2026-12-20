import { useCallback, useEffect, useState } from 'react'
import { api, type Guest } from '../api'
import { TopBar } from '../components/Chrome'

const ago = (s: number) => {
  const m = Math.round((Date.now() / 1000 - s) / 60)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}

/** Sandbox settings (admins): each CAPE guest, and "harden and rebuild snapshot" for it. */
export function GuestsPage() {
  const [guests, setGuests] = useState<Guest[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ name: string; action: 'harden' | 'rollback'; typed: string } | null>(null)
  const [log, setLog] = useState<{ name: string; lines: string[] } | null>(null)

  const load = useCallback(() => api.guests().then((g) => { setGuests(g); setError(null) }, (e) => setError(e instanceof Error ? e.message : String(e))), [])
  const running = guests?.some((g) => g.job?.state === 'running') ?? false
  useEffect(() => { void load() }, [load])
  useEffect(() => {  // poll while a job runs; slowly otherwise
    const t = setInterval(() => { void load() }, running ? 5000 : 30000)
    return () => clearInterval(t)
  }, [load, running])
  useEffect(() => {  // keep an open log fresh
    if (!log) return
    const t = setInterval(() => { api.guestLog(log.name).then((lines) => setLog((l) => (l && l.name === log.name ? { ...l, lines } : l)), () => undefined) }, 5000)
    return () => clearInterval(t)
  }, [log?.name]) // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    if (!confirm) return
    setError(null)
    setNote(null)
    try {
      await api.guestAction(confirm.name, confirm.action)
      setNote(confirm.action === 'harden'
        ? `Started on ${confirm.name}. It takes about 35 minutes; the other guests keep running analyses.`
        : `Rolling ${confirm.name} back.`)
      setConfirm(null)
      setLog({ name: confirm.name, lines: [] })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    await load()
  }

  return (
    <div className="page">
      <TopBar active="guests" mode={api.mode} />
      <section className="runs users guests">
        <div className="eyebrow up">ADMIN · SANDBOX SETTINGS</div>
        <h1 className="up d1">Guests</h1>
        <p className="lede up d2">
          <b>Harden and rebuild snapshot</b> disguises a guest as a real PC (firmware IDs, cache, memory, slot, port, fan and
          sensor tables, a thermal zone, a 120 GB disk, real uptime), then takes a fresh clean snapshot and switches CAPE to
          it. Run it after building or rebuilding a Windows guest. The guest is out of rotation for about 35 minutes; its old
          snapshot is kept, and Roll back returns to it.
        </p>
        {error && <p className="error" role="alert">{error}</p>}
        {note && <p className="end-note m" role="status">{note}</p>}
        <div className="table up d3" role="table" aria-label="Guests">
          <div className="tr th" role="row">
            <span role="columnheader">Guest</span><span role="columnheader">Snapshot</span><span role="columnheader">Now</span>
            <span role="columnheader">Last rebuild</span><span role="columnheader" className="acts">Actions</span>
          </div>
          {guests === null && !error && <div className="tr empty">Loading…</div>}
          {guests?.length === 0 && <div className="tr empty">CAPE has no guests yet.</div>}
          {guests?.map((g) => {
            const job = g.job
            const busyJob = job?.state === 'running'
            return (
              <div key={g.name} className="tr" role="row">
                <span><b>{g.name}</b> <span className="mono other">{g.ip}</span></span>
                <span className="mono">{g.snapshot}</span>
                <span className="mono">{busyJob ? 'rebuilding' : g.busy ? 'analysing' : g.locked ? 'held' : 'ready'}</span>
                <span className={`mono ${job?.state === 'error' ? 'bad' : ''}`}>
                  {!job ? '—' : busyJob ? `${job.step_no}/${job.steps} · ${job.message}` : `${job.state === 'done' ? 'OK' : 'Failed'} · ${ago(job.updated)}`}
                  {job?.state === 'error' && <><br />{job.message}</>}
                </span>
                <span className="acts">
                  {confirm?.name === g.name ? (
                    <form className="reset" onSubmit={(e) => { e.preventDefault(); void start() }}>
                      <input required autoFocus aria-label={`Type ${g.name} to confirm`} placeholder={`type ${g.name}`} value={confirm.typed} onChange={(e) => setConfirm({ ...confirm, typed: e.target.value })} />
                      <button className={confirm.action === 'harden' ? 'btn accent' : 'btn danger'} type="submit" disabled={confirm.typed !== g.name}>{confirm.action === 'harden' ? 'Start' : 'Roll back'}</button>
                      <button className="btn" type="button" onClick={() => setConfirm(null)}>Cancel</button>
                    </form>
                  ) : (
                    <>
                      <button className="btn" onClick={() => api.guestLog(g.name).then((lines) => setLog({ name: g.name, lines }), (e) => setError(String(e)))}>Log</button>
                      <button className="btn" disabled={busyJob || !job} title={job ? undefined : "Nothing to roll back to yet"} onClick={() => setConfirm({ name: g.name, action: 'rollback', typed: '' })}>Roll back</button>
                      <button className="btn accent" disabled={busyJob} onClick={() => setConfirm({ name: g.name, action: 'harden', typed: '' })}>Harden and rebuild snapshot</button>
                    </>
                  )}
                </span>
              </div>
            )
          })}
        </div>
        {log && (
          <div className="joblog up">
            <div className="m">Log · {log.name} <button className="btn" onClick={() => setLog(null)}>Close</button></div>
            <pre aria-live="polite">{log.lines.length ? log.lines.join('\n') : 'No log yet.'}</pre>
          </div>
        )}
        <p className="m foot">
          CPU timing checks (RDTSC) can't be hidden under KVM. A new Windows guest is built with the installer
          (guest/build-guest.sh); run this afterwards so it starts disguised.
        </p>
      </section>
    </div>
  )
}
