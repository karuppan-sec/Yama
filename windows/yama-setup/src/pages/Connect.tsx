import { useState } from 'react'
import { api, errText, type Options, type Report, type Saved } from '../api'

export function Connect({ opts, patch, saved, onChecked }: {
  opts: Options; patch: (p: Partial<Options>) => void; saved: Saved | null; onChecked: (r: Report) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<Report | null>(null)
  const host = opts.host || saved?.host || ''
  const user = opts.user || saved?.user || ''

  async function check(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(''); setReport(null)
    patch({ host, user })
    try {
      setReport(await api.preflight(host.trim(), opts.port, user.trim(), opts.password))
    } catch (err) {
      setError(errText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="page-narrow">
      <h1>Connect to your Linux server</h1>
      <p className="lead">
        Install Ubuntu Server 24.04 on the machine that will run the sandboxes, connect it to your network,
        and enter its address and the account you made during the Ubuntu install. Yama does the rest from here.
      </p>
      <form className="form" onSubmit={check}>
        <div className="row">
          <label className="field grow">
            <span className="m">IP ADDRESS OR HOSTNAME</span>
            <input value={host} onChange={(e) => patch({ host: e.target.value })} placeholder="192.168.1.50" required autoFocus />
          </label>
          <label className="field w-port">
            <span className="m">SSH PORT</span>
            <input type="number" value={opts.port} onChange={(e) => patch({ port: Number(e.target.value) || 22 })} />
          </label>
        </div>
        <label className="field">
          <span className="m">USERNAME</span>
          <input value={user} onChange={(e) => patch({ user: e.target.value })} placeholder="the Ubuntu install account" required autoCapitalize="off" />
        </label>
        <label className="field">
          <span className="m">PASSWORD</span>
          <input type="password" value={opts.password} onChange={(e) => patch({ password: e.target.value })} required />
          <span className="hint">Used for this install only (to log in once and for sudo). Yama never saves it.</span>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button className="btn accent" disabled={busy || !host || !user || !opts.password}>{busy ? 'Checking…' : 'Check the server'}</button>
        </div>
      </form>

      {report && (
        <div className="card up">
          <h2>{report.facts.hostname} <span className="m">{report.facts.pretty}</span></h2>
          <ul className="facts">
            <li><span className="m">CPU</span>{report.facts.cpu_model} · {report.facts.cpus} threads · virtualization {report.facts.virt ? 'on' : 'OFF'}</li>
            <li><span className="m">MEMORY</span>{(report.facts.mem / 2 ** 30).toFixed(1)} GB</li>
            <li><span className="m">IDENTITY</span><code>{report.host_key}</code></li>
          </ul>
          <p className="hint">That fingerprint is the server's identity. Yama remembers it and refuses to connect if it ever changes.</p>
          {report.problems.map((p) => <p key={p} className="error">✕ {p}</p>)}
          {report.warnings.map((w) => <p key={w} className="warn">! {w}</p>)}
          {report.problems.length === 0 && <p className="ok">✓ This server can run Yama.</p>}
          <div className="actions">
            <button className="btn accent" disabled={report.problems.length > 0} onClick={() => onChecked(report)}>Continue</button>
          </div>
        </div>
      )}
    </section>
  )
}
