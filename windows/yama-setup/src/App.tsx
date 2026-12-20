import { useEffect, useState } from 'react'
import { api, type Options, type Report, type Saved } from './api'
import { Connect } from './pages/Connect'
import { Setup } from './pages/Setup'
import { Security } from './pages/Security'
import { Install } from './pages/Install'
import { Dashboard } from './pages/Dashboard'

type Page = 'loading' | 'connect' | 'setup' | 'security' | 'install' | 'dashboard'

const TZ_RENAMED: Record<string, string> = {
  'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Europe/Kiev': 'Europe/Kyiv', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
}
const WIN_TZ: Record<string, string> = {
  'Asia/Kolkata': 'India Standard Time', 'Asia/Calcutta': 'India Standard Time', 'UTC': 'UTC',
  'Europe/London': 'GMT Standard Time', 'Europe/Berlin': 'W. Europe Standard Time', 'Europe/Paris': 'Romance Standard Time',
  'America/New_York': 'Eastern Standard Time', 'America/Chicago': 'Central Standard Time',
  'America/Los_Angeles': 'Pacific Standard Time', 'Asia/Singapore': 'Singapore Standard Time',
  'Asia/Dubai': 'Arabian Standard Time', 'Asia/Tokyo': 'Tokyo Standard Time', 'Australia/Sydney': 'AUS Eastern Standard Time',
}

const SAVED_OPTS = 'yama-setup-options'

export function defaults(): Options {
  // Choices from an earlier run (never the password) so a reopened app can resume.
  try {
    const old = JSON.parse(localStorage.getItem(SAVED_OPTS) ?? 'null')
    if (old && typeof old === 'object') return { ...fresh(), ...old, password: '', timezone: TZ_RENAMED[old.timezone] ?? old.timezone ?? fresh().timezone }
  } catch { /* ignore */ }
  return fresh()
}

function fresh(): Options {
  // Windows often reports old zone names that a fresh Ubuntu doesn't know; send the current ones.
  const rawTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const tz = TZ_RENAMED[rawTz] ?? rawTz
  return {
    host: '', port: 22, user: '', password: '', host_key: '',
    iso_path: '', extra_keys: [], ssh_allowed_cidrs: [], ui_allowed_cidrs: [],
    host_firewall: true, sudo_nopasswd: true, timezone: tz, data_disk: 'none',
    guests: 2, tailscale: true, tailscale_authkey: '',
    guest_username: 'daniel', guest_fullname: 'Daniel Ortiz',
    guest_timezone: WIN_TZ[tz] ?? 'UTC', guest_utc_offset_minutes: -new Date().getTimezoneOffset(),
    guest_locale: navigator.language.includes('-') ? navigator.language : 'en-US', acrobat: true,
  }
}

export function App() {
  const [page, setPage] = useState<Page>('loading')
  const [opts, setOpts] = useState<Options>(defaults)
  const [report, setReport] = useState<Report | null>(null)
  const [saved, setSaved] = useState<Saved | null>(null)

  useEffect(() => {
    ;(async () => {
      const [s, p] = await Promise.all([api.saved(), api.installProgress()])
      setSaved(s)
      if (p.running) setPage('install')
      else if (s?.host_ready) setPage('dashboard')
      else setPage('connect')
    })().catch(() => setPage('connect'))
  }, [])

  const patch = (p: Partial<Options>) => setOpts((o) => ({ ...o, ...p }))
  const crumbs: [Page, string][] = [['connect', 'Server'], ['setup', 'Setup'], ['security', 'Security'], ['install', 'Install']]

  return (
    <div className="shell">
      <header className="topbar">
        <div className="logo"><Mark /> Yama</div>
        {page !== 'dashboard' && page !== 'loading' && (
          <ol className="crumbs">
            {crumbs.map(([id, label], i) => (
              <li key={id} className={id === page ? 'on' : crumbs.findIndex(([x]) => x === page) > i ? 'done' : ''}>
                <span className="m">{String(i + 1).padStart(2, '0')}</span> {label}
              </li>
            ))}
          </ol>
        )}
        <div className="grow" />
        {saved?.host_ready && page !== 'dashboard' && <button className="btn small" onClick={() => setPage('dashboard')}>Status</button>}
        {page === 'dashboard' && <button className="btn small" onClick={() => setPage('connect')}>Install or repair</button>}
      </header>
      <main className="body">
        {page === 'connect' && (
          <Connect opts={opts} patch={patch} saved={saved} onChecked={(r) => {
            setReport(r)
            const lan = r.facts.lan ? [r.facts.lan] : r.facts.client_ip ? [`${r.facts.client_ip}/32`] : []
            patch({ host_key: r.host_key, ssh_allowed_cidrs: lan, ui_allowed_cidrs: r.facts.client_ip ? [`${r.facts.client_ip}/32`] : [], data_disk: r.facts.yama_data ? 'keep' : 'none', guests: r.facts.mem >= 15 * 2 ** 30 ? 2 : 1 })
            setPage('setup')
          }} />
        )}
        {page === 'setup' && report && <Setup opts={opts} patch={patch} report={report} onBack={() => setPage('connect')} onNext={() => setPage('security')} />}
        {page === 'security' && report && (
          <Security opts={opts} patch={patch} report={report} onBack={() => setPage('setup')}
            onStart={async () => {
              await api.installStart(opts)
              localStorage.setItem(SAVED_OPTS, JSON.stringify({ ...opts, password: '', tailscale_authkey: '' }))
              setPage('install')
            }} />
        )}
        {page === 'install' && <Install opts={opts} onResume={(from) => api.installStart(opts, from)} onDone={async () => { setSaved(await api.saved()); setPage('dashboard') }} />}
        {page === 'dashboard' && <Dashboard saved={saved} onRepair={() => setPage('connect')} />}
      </main>
    </div>
  )
}

export function Mark() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="0.5" y="0.5" width="17" height="17" fill="none" stroke="currentColor" />
      <path d="M4 4 L9 10 L14 4 M9 10 V15" fill="none" stroke="#FF3B1F" strokeWidth="1.6" />
    </svg>
  )
}
