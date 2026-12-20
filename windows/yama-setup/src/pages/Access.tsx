import { useState } from 'react'
import { api, errText } from '../api'

/** Everything needed to get into Yama, on the finish screen and the status board. */
export function Access({ uiUrl, tailscale, password, onRepair }: {
  uiUrl: string | null; tailscale: string | null; password?: string; onRepair?: () => void
}) {
  const [pw, setPw] = useState(password ?? '')
  const [shown, setShown] = useState(!!password)
  const [msg, setMsg] = useState('')
  const [bad, setBad] = useState(false)
  const [ssh, setSsh] = useState('')
  const adminUrl = uiUrl ? (tailscale ? uiUrl.replace(':8443/', '/') : uiUrl.replace(':8443/', ':8444/')) : null

  const say = (text: string, isBad = false) => { setMsg(text); setBad(isBad) }
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => say(`${what} copied.`), (e) => say(errText(e), true))
  async function reveal() {
    try { const p = pw || await api.adminPassword(); setPw(p); setShown(true) } catch (e) { say(errText(e), true) }
  }
  async function check() {
    say('Checking…')
    try { say(await api.checkAccess()) } catch (e) { say(errText(e), true) }
  }

  return (
    <div className="card access">
      <h3>Open Yama</h3>
      {uiUrl ? (
        <>
          <ul className="facts">
            <li><span className="m">ANALYST UI</span><span><code>{uiUrl}</code> <button className="link" onClick={() => copy(uiUrl, 'Address')}>copy</button></span></li>
            {adminUrl && <li><span className="m">CAPE ADMIN</span><span><code>{adminUrl}</code> <button className="link" onClick={() => copy(adminUrl, 'Address')}>copy</button> <span className="hint">admins only</span></span></li>}
            <li><span className="m">USER</span><span><code>admin</code></span></li>
            <li><span className="m">PASSWORD</span><span>
              {shown ? <code>{pw}</code> : <code>••••••••••</code>}{' '}
              {shown ? <button className="link" onClick={() => copy(pw, 'Password')}>copy</button> : <button className="link" onClick={reveal}>show</button>}
            </span></li>
          </ul>
          <div className="actions">
            <button className="btn small" onClick={check}>Check access</button>
            <button className="btn small" onClick={() => api.launch(true).catch((e) => say(errText(e), true))}>CAPE admin</button>
            <button className="btn accent" onClick={() => api.launch().catch((e) => say(errText(e), true))}>Launch Yama</button>
          </div>
          {msg && <p className={bad ? 'error' : 'hint'}>{msg}</p>}
          <ul className="rules">
            <li>The first launch asks Windows to trust Yama's own certificate: choose <b>Yes</b>. If you choose No, the browser warns instead (Advanced → Continue).</li>
            {tailscale
              ? <li>Reachable from your devices on your tailnet ({tailscale}).</li>
              : <li>Only this PC can open it, on your local network. Phones and other computers can't, unless you turn on Tailscale in Setup and press Repair.</li>}
            {!tailscale && <li>If this PC's or the server's address changes (router restart), press <b>Repair</b> from this PC. A DHCP reservation on your router avoids that.</li>}
            <li>First steps: sign in, change the admin password, add analysts on the <b>Users</b> page, then submit a harmless file to see a full report.</li>
          </ul>
        </>
      ) : (
        <p className="hint">Yama hasn't reported a UI address yet. Press Repair to set up access.</p>
      )}
      <div className="actions">
        {onRepair && <button className="btn small" onClick={onRepair}>Repair</button>}
        <button className="btn small" onClick={async () => { try { setSsh(await api.sshCommand()) } catch (e) { say(errText(e), true) } }}>SSH command</button>
      </div>
      {ssh && <p className="hint"><code>{ssh}</code> <button className="link" onClick={() => copy(ssh, 'Command')}>copy</button></p>}
    </div>
  )
}
