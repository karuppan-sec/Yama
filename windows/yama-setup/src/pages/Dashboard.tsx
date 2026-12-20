import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { api, errText, gb, type Saved, type Status } from '../api'
import { Access } from './Access'

const LABEL: Record<string, string> = {
  cape: 'CAPE scheduler', 'cape-web': 'CAPE web', 'cape-processor': 'Report processing', 'cape-rooter': 'Network router',
  'yama-ctl': 'End and revert', 'yama-ui-api': 'UI accounts', nginx: 'Web server', guacd: 'Live desktop', 'guac-web': 'Live desktop web',
  'tor@default': 'Tor', tailscaled: 'Tailscale', libvirtd: 'Virtual machines', postgresql: 'Database',
}

function uptime(s: number) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

export function Dashboard({ saved, onRepair }: { saved: Saved | null; onRepair: () => void }) {
  const [s, setS] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [at, setAt] = useState<Date | null>(null)

  async function refresh() {
    try { setS(await api.status()); setError(''); setAt(new Date()) } catch (e) { setError(errText(e)) }
  }
  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 20000)
    const un = listen<Status | null>('server-status', (e) => { if (e.payload) { setS(e.payload); setAt(new Date()) } })
    return () => { clearInterval(t); un.then((f) => f()) }
  }, [])

  const memUsed = s ? s.mem.total - s.mem.available : 0
  const services = s ? Object.entries(s.services).filter(([, v]) => v !== 'missing') : []

  return (
    <section className="page-wide">
      <div className="row baseline">
        <h1 className="grow">{s?.hostname ?? saved?.host ?? 'Yama'} <span className="m">{saved?.host}</span></h1>
        <span className="m">{at ? `updated ${at.toLocaleTimeString()}` : ''}</span>
        <button className="btn small" onClick={refresh}>Refresh</button>
        {(s?.ui_url ?? saved?.ui_url) && <button className="btn small accent" onClick={() => api.launch().catch((e) => setError(errText(e)))}>Launch Yama</button>}
      </div>
      {error && <p className="error">{error}</p>}
      <Access uiUrl={s?.ui_url ?? saved?.ui_url ?? null} tailscale={s?.tailscale ?? null} onRepair={onRepair} />
      {s && (
        <>
          <div className="tiles">
            <Tile label="CPU" value={`${s.cpu_pct}%`} sub={`${s.cpus} threads · load ${s.load[0].toFixed(2)}`} pct={s.cpu_pct} />
            <Tile label="MEMORY" value={gb(memUsed)} sub={`of ${gb(s.mem.total)}`} pct={(memUsed / s.mem.total) * 100} />
            {s.disks.map((d) => <Tile key={d.path} label={d.path === '/' ? 'SYSTEM DISK' : 'DATA DISK'} value={`${gb(d.free)} free`} sub={`of ${gb(d.total)}`} pct={(d.used / d.total) * 100} />)}
            <Tile label="UPTIME" value={uptime(s.uptime_s)} sub={s.temp_c != null ? `${s.temp_c} °C` : s.reboot_required ? 'reboot pending for updates' : ''} />
          </div>

          <div className="cols">
            <div className="card">
              <h3>Sandboxes</h3>
              {Object.keys(s.vms).length === 0 && <p className="hint">None registered yet.</p>}
              <ul className="svc">{Object.entries(s.vms).map(([n, st]) => <li key={n}><span className={`dot ${st === 'running' ? 'busy' : 'ok'}`} />{n}<span className="m">{st === 'running' ? 'analysing' : 'ready'}</span></li>)}</ul>
              {s.tasks && (
                <ul className="facts">
                  <li><span className="m">LAST 24 H</span>{s.tasks.today ?? 0} runs</li>
                  <li><span className="m">QUEUED</span>{s.tasks.pending ?? 0}</li>
                  <li><span className="m">RUNNING</span>{s.tasks.running ?? 0}</li>
                  <li><span className="m">REPORTED</span>{s.tasks.reported ?? 0}</li>
                  {(s.tasks.failed_analysis ?? 0) + (s.tasks.failed_processing ?? 0) > 0 && <li><span className="m">FAILED</span>{(s.tasks.failed_analysis ?? 0) + (s.tasks.failed_processing ?? 0)}</li>}
                </ul>
              )}
            </div>
            <div className="card">
              <h3>Components</h3>
              <ul className="svc">
                {services.map(([k, v]) => (
                  <li key={k}><span className={`dot ${v === 'active' ? 'ok' : v === 'failed' ? 'bad' : 'warn'}`} />{LABEL[k] ?? k}<span className="m">{v}</span></li>
                ))}
              </ul>
              <p className="hint">{s.tailscale ? `Tailscale: ${s.tailscale}` : 'Tailscale is off: the UI is reachable from this PC on your local network.'}</p>
            </div>
          </div>
        </>
      )}
    </section>
  )
}

function Tile({ label, value, sub, pct }: { label: string; value: string; sub?: string; pct?: number }) {
  return (
    <div className="tile">
      <span className="m">{label}</span>
      <b>{value}</b>
      {sub && <span className="sub">{sub}</span>}
      {pct != null && <span className="meter"><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} className={pct > 90 ? 'hot' : ''} /></span>}
    </div>
  )
}
