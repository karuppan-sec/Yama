import { useEffect, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { api, gb, type Disk, type Options, type Report } from '../api'

export function Setup({ opts, patch, report, onBack, onNext }: {
  opts: Options; patch: (p: Partial<Options>) => void; report: Report; onBack: () => void; onNext: () => void
}) {
  const [keys, setKeys] = useState<string[]>([])
  const [more, setMore] = useState(false)
  useEffect(() => { api.localKeys().then(setKeys).catch(() => {}) }, [])
  const f = report.facts
  const ram = f.mem / 2 ** 30

  // Whole disks that hold nothing mounted: candidates for the data disk.
  const mounted = (d: Disk): boolean => !!d.mountpoint || (d.children ?? []).some(mounted) || d.fstype === 'LVM2_member'
  const spare = f.disks.filter((d) => d.type === 'disk' && !mounted(d) && d.tran !== 'usb' && d.size > 100 * 2 ** 30)

  async function pickIso() {
    const p = await open({ multiple: false, filters: [{ name: 'Windows ISO', extensions: ['iso'] }] })
    if (typeof p === 'string') patch({ iso_path: p })
  }

  return (
    <section className="page-narrow">
      <h1>Set up Yama on {f.hostname}</h1>

      <h3>Windows ISO</h3>
      <p className="hint">Yama builds its sandboxes from your own Windows 10 22H2 x64 ISO (from Microsoft). It is copied to the server, checked, and kept there.</p>
      <div className="row">
        <input className="grow" readOnly value={opts.iso_path} placeholder="No ISO chosen" />
        <button type="button" className="btn" onClick={pickIso}>Choose ISO…</button>
      </div>

      <h3>Sandboxes</h3>
      <div className="choices">
        <label className={opts.guests === 1 ? 'on' : ''}><input type="radio" checked={opts.guests === 1} onChange={() => patch({ guests: 1 })} />
          <b>One</b><span>One analysis at a time. 4 GB RAM.</span></label>
        <label className={opts.guests === 2 ? 'on' : ''}><input type="radio" checked={opts.guests === 2} disabled={ram < 15} onChange={() => patch({ guests: 2 })} />
          <b>Two</b><span>Two at once; the second is a thin clone of the first. Needs 16 GB RAM{ram < 15 ? ` (this has ${ram.toFixed(0)})` : ''}.</span></label>
      </div>

      <h3>Where analyses are stored</h3>
      <div className="choices col">
        {f.yama_data && (
          <label className={opts.data_disk === 'keep' ? 'on' : ''}><input type="radio" checked={opts.data_disk === 'keep'} onChange={() => patch({ data_disk: 'keep' })} />
            <b>Keep the existing Yama data disk</b><span>A disk labelled yama-data was found. Its contents stay.</span></label>
        )}
        <label className={opts.data_disk === 'none' ? 'on' : ''}><input type="radio" checked={opts.data_disk === 'none'} onChange={() => patch({ data_disk: 'none' })} />
          <b>On the system disk</b><span>Fine to start with; reports and captures add up over time.</span></label>
        {spare.map((d) => {
          const v = `format:${d.by_id ?? d.path}`
          return (
            <label key={d.path} className={opts.data_disk === v ? 'on danger' : ''}><input type="radio" checked={opts.data_disk === v} onChange={() => patch({ data_disk: v })} />
              <b>Format {d.model ?? d.name} ({gb(d.size)})</b><span className="bad">Erases everything on {d.path}.</span></label>
          )
        })}
      </div>

      <h3>Reach Yama from your phone or laptop</h3>
      <label className="check"><input type="checkbox" checked={opts.tailscale} onChange={(e) => patch({ tailscale: e.target.checked })} />
        <span>Use Tailscale (a private network between your own devices; Yama is never opened to the internet)</span></label>
      <p className="hint">{opts.tailscale
        ? 'The analyst UI will be at https://yama.<your-tailnet>.ts.net:8443 from any of your devices signed in to Tailscale.'
        : `Without Tailscale the analyst UI is at https://${opts.host || '<server address>'}:8443, reachable only from this PC. You can turn Tailscale on later and press Repair.`}</p>
      {opts.tailscale && (
        <label className="field">
          <span className="m">TAILSCALE AUTH KEY (OPTIONAL)</span>
          <input value={opts.tailscale_authkey} onChange={(e) => patch({ tailscale_authkey: e.target.value })} placeholder="tskey-auth-…  (empty: you'll get a sign-in link)" />
        </label>
      )}

      <button type="button" className="link" onClick={() => setMore(!more)}>{more ? '− Fewer settings' : '+ More settings'}</button>
      {more && (
        <div className="more">
          <div className="row">
            <label className="field grow"><span className="m">SANDBOX USER NAME</span><input value={opts.guest_username} onChange={(e) => patch({ guest_username: e.target.value })} /></label>
            <label className="field grow"><span className="m">FULL NAME</span><input value={opts.guest_fullname} onChange={(e) => patch({ guest_fullname: e.target.value })} /></label>
          </div>
          <div className="row">
            <label className="field grow"><span className="m">SANDBOX TIME ZONE (WINDOWS NAME)</span><input value={opts.guest_timezone} onChange={(e) => patch({ guest_timezone: e.target.value })} /></label>
            <label className="field w-port"><span className="m">UTC OFFSET (MIN)</span><input type="number" value={opts.guest_utc_offset_minutes} onChange={(e) => patch({ guest_utc_offset_minutes: Number(e.target.value) })} /></label>
            <label className="field w-port"><span className="m">LOCALE</span><input value={opts.guest_locale} onChange={(e) => patch({ guest_locale: e.target.value })} /></label>
          </div>
          <label className="field"><span className="m">SERVER TIME ZONE</span><input value={opts.timezone} onChange={(e) => patch({ timezone: e.target.value })} /></label>
          <label className="check"><input type="checkbox" checked={opts.acrobat} onChange={(e) => patch({ acrobat: e.target.checked })} /><span>Install Adobe Reader in the sandbox (for PDF samples, 726 MB download)</span></label>
          <label className="check"><input type="checkbox" checked={opts.sudo_nopasswd} onChange={(e) => patch({ sudo_nopasswd: e.target.checked })} /><span>Passwordless sudo for {opts.user} (lets this app run maintenance without asking)</span></label>
          {keys.length > 0 && <>
            <span className="m">ALSO LET THESE KEYS FROM THIS PC LOG IN OVER SSH</span>
            {keys.map((k) => (
              <label key={k} className="check"><input type="checkbox" checked={opts.extra_keys.includes(k)}
                onChange={(e) => patch({ extra_keys: e.target.checked ? [...opts.extra_keys, k] : opts.extra_keys.filter((x) => x !== k) })} />
                <code className="key">{k.split(' ').slice(0, 1).concat(k.split(' ').slice(2)).join(' ') || k.slice(0, 40)}</code></label>
            ))}
          </>}
        </div>
      )}

      <div className="actions">
        <button className="btn" onClick={onBack}>Back</button>
        <button className="btn accent" disabled={!opts.iso_path} onClick={onNext}>Continue</button>
      </div>
    </section>
  )
}
