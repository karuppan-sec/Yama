import { useState } from 'react'
import { errText, type Options, type Report } from '../api'

export function Security({ opts, patch, report, onBack, onStart }: {
  opts: Options; patch: (p: Partial<Options>) => void; report: Report; onBack: () => void; onStart: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [decided, setDecided] = useState<boolean | null>(null)
  const cidrs = opts.ssh_allowed_cidrs.join(', ')

  async function start() {
    setBusy(true); setError('')
    try { await onStart() } catch (e) { setError(errText(e)); setBusy(false) }
  }

  return (
    <section className="page-narrow">
      <h1>Security</h1>

      <h3>SSH: always hardened</h3>
      <ul className="rules">
        <li>Log in with keys only. <b>Password login is turned off</b> once Yama's own key works.</li>
        <li>Only <code>{opts.user}</code> may log in; root may not.</li>
        <li>Keys allowed: this app's key{opts.extra_keys.length ? ` and ${opts.extra_keys.length} key(s) from this PC` : ''}. You can add more under Setup → More settings.</li>
      </ul>

      <h3>Sandbox containment: always on</h3>
      <ul className="rules">
        <li>Sandboxes never reach the internet directly: only through Tor, or not at all.</li>
        <li>Sandboxes can't reach each other, your network or the server, except CAPE's result port and Tor.</li>
      </ul>

      {!opts.tailscale && (
        <>
          <h3>Web UI: on your network, this PC only</h3>
          <ul className="rules">
            <li>Analyst UI at <code>https://{opts.host}:8443</code>, CAPE admin page at <code>:8444</code>, with Yama's own certificate (this app trusts it for you on first launch).</li>
            <li>Reachable only from <input className="inline" value={opts.ui_allowed_cidrs.join(', ')} onChange={(e) => patch({ ui_allowed_cidrs: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></li>
          </ul>
        </>
      )}

      <h3>Firewall on {report.facts.hostname}</h3>
      <p className="hint">Yama can close every incoming port on the server except SSH from your network. Anything else already running there (file shares, web apps) stops being reachable from other machines.</p>
      <ul className="rules">
        <li>Deny all incoming connections by default; allow outgoing.</li>
        <li>Allow SSH (port 22) only from <input className="inline" value={cidrs} onChange={(e) => patch({ ssh_allowed_cidrs: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></li>
        {opts.tailscale && <li>Over Tailscale, allow only SSH (22), the analyst UI (8443) and the CAPE admin page (443).</li>}
      </ul>
      <div className="choices">
        <label className={decided === true ? 'on' : ''}><input type="radio" checked={decided === true} onChange={() => { setDecided(true); patch({ host_firewall: true }) }} />
          <b>Yes, lock it down</b><span>Recommended for a machine that runs malware.</span></label>
        <label className={decided === false ? 'on' : ''}><input type="radio" checked={decided === false} onChange={() => { setDecided(false); patch({ host_firewall: false }) }} />
          <b>No, leave other ports as they are</b><span>Only sandbox containment is applied.</span></label>
      </div>

      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="btn" onClick={onBack} disabled={busy}>Back</button>
        <button className="btn accent" onClick={start} disabled={busy || decided === null || opts.ssh_allowed_cidrs.length === 0 || (!opts.tailscale && opts.ui_allowed_cidrs.length === 0)}>
          {busy ? 'Starting…' : 'Install Yama'}
        </button>
      </div>
      <p className="hint">Takes 3 to 4 hours, mostly unattended. The server reboots once. You can close this window: Yama keeps going in the tray, and the server carries on even if this PC sleeps.</p>
    </section>
  )
}
