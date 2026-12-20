import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { api, errText, type Options, type Progress } from '../api'
import { Access } from './Access'

export function Install({ opts, onResume, onDone }: { opts: Options; onResume: (from?: string) => Promise<void>; onDone: () => void }) {
  const [p, setP] = useState<Progress | null>(null)
  const [pw, setPw] = useState('')
  const [error, setError] = useState('')
  const [showLog, setShowLog] = useState(true)
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    api.installProgress().then(setP)
    const un = listen<Progress>('install-progress', (e) => setP(e.payload))
    return () => { un.then((f) => f()) }
  }, [])
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight }, [p?.log.length, showLog])

  if (!p) return null
  const failed = !p.running && !!p.error
  const finished = !p.running && !!p.result
  // The installer prints Tailscale's sign-in link into its log when no auth key was given.
  const tsLine = [...p.log].reverse().find((l) => l.trimStart().startsWith('YAMA-TAILSCALE-LOGIN '))
  const tsUrl = tsLine?.split('YAMA-TAILSCALE-LOGIN ')[1]?.trim()
  const hostStep = p.steps.find((s) => s.id === 'host')
  // Only lines that start with the marker: Ansible task headers can mention it too.
  const notes = [...new Set(p.log.filter((l) => l.trimStart().startsWith('YAMA-NOTE ')).map((l) => l.trimStart().slice('YAMA-NOTE '.length).trim()))]

  const failedStep = p.steps.find((s) => s.state === 'failed')

  // from: the step to start at (the failed one for "Retry this step"); undefined runs everything again.
  async function resume(from?: string) {
    setError('')
    try { await (opts.password ? onResume(from) : api.installStart({ ...opts, password: pw }, from)) } catch (e) { setError(errText(e)) }
  }

  return (
    <section className="page-wide">
      <h1>{finished ? 'Yama is ready' : failed ? 'The install stopped' : 'Installing Yama'}</h1>
      <ol className="progress">
        {p.steps.map((s) => (
          <li key={s.id} className={s.state}>
            <span className="dot" />
            <div><b>{s.title}</b>{s.detail && <span className="m">{s.detail}</span>}</div>
          </li>
        ))}
      </ol>

      {p.running && (
        <p className="hint">Everything runs on the server: you can close this window (Yama stays in the tray) and this PC may sleep. Reopen Yama to follow along. The guest build has a deliberate 20-minute idle pause near the end so Windows looks lived-in; that's not a hang.</p>
      )}

      {tsUrl && hostStep?.state === 'running' && (
        <div className="card up">
          <p><b>Sign this server in to Tailscale.</b> Open the link, sign in with the account your phone and laptop use, and approve the device. The install waits up to 20 minutes.</p>
          <div className="actions"><button className="btn accent" onClick={() => openUrl(tsUrl)}>Open Tailscale sign-in</button></div>
          <p className="hint">{tsUrl}</p>
        </div>
      )}

      {failed && (
        <div className="card bad">
          <p className="error">{p.error}</p>
          {!opts.password && (
            <label className="field"><span className="m">SERVER PASSWORD (FOR SUDO)</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
          )}
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button className="btn" onClick={() => resume()} disabled={!opts.password && !pw}>Run everything again</button>
            {failedStep && <button className="btn accent" onClick={() => resume(failedStep.id)} disabled={!opts.password && !pw}>Retry this step</button>}
          </div>
          <p className="hint">Retry this step runs only the step that stopped, then carries on. Run everything again starts from the top; finished parts are skipped.</p>
        </div>
      )}

      {finished && p.result && (
        <>
          {notes.map((n) => <p key={n} className="warn">! {n}</p>)}
          <Access uiUrl={p.result.ui_url} tailscale={p.result.ui_url?.includes('.ts.net') ? p.result.ui_url.replace('https://', '').split(':')[0] : null} password={p.result.admin_password} />
          <div className="actions"><button className="btn" onClick={onDone}>Go to status</button></div>
        </>
      )}

      <button className="link" onClick={() => setShowLog(!showLog)}>{showLog ? '− Hide details' : '+ Show details'}</button>
      {showLog && <pre className="log" ref={logRef}>{p.log.join('\n')}</pre>}
    </section>
  )
}
