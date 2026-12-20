import { useEffect, useRef, useState } from 'react'

/** The guest's desktop. Real mode embeds CAPE's Guacamole session; demo mode draws a stand-in. */
const OFF_TEXT: Record<string, string> = {
  pending: 'QUEUED · WAITING FOR A FREE SANDBOX',
  processing: 'GUEST STOPPED · JUDGING THE EVIDENCE',
  reported: 'GUEST REVERTED · CLEAN SNAPSHOT',
  failed: 'RUN FAILED · GUEST REVERTED',
}

export function LiveDesktop({ url, running, target, kind = 'file', status }: { url: string | null; running: boolean; target: string; kind?: string; status?: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  // The guest's console can answer before the VM's screen is up (or blip during a restart): retry quietly.
  const [attempt, setAttempt] = useState(0)
  const [lost, setLost] = useState<false | 'booting' | 'retry'>(false)
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(retry.current), [])
  useEffect(() => { setAttempt(0); setLost(false) }, [url, running])

  function loaded() {
    let ok = false
    try {
      const doc = frame.current?.contentDocument
      const text = doc?.body?.innerText ?? ''
      // CAPE's console shows "Hang on… the VM is not running yet" and reloads itself every 5 s: cover it with our own state.
      if (doc && /not running yet/i.test(text)) { setLost('booting'); return }
      ok = !!doc && /guacamole/i.test(doc.title) && !/session error/i.test(text)
      if (ok && doc && !doc.getElementById('yama-hide')) {
        // One way to end a run: Yama's own End and revert, not CAPE's button inside the console.
        const st = doc.createElement('style')
        st.id = 'yama-hide'
        st.textContent = '#stopTask { display: none !important; }'
        doc.head.appendChild(st)
      }
    } catch { ok = false } // a browser error page is not readable
    if (ok) { setLost(false); return }
    setLost('retry')
    clearTimeout(retry.current)
    if (attempt < 40) retry.current = setTimeout(() => setAttempt((n) => n + 1), Math.min(10_000, 2000 + attempt * 500))
  }

  return (
    <div className="desktop-frame">
      <span className="tick tl" /><span className="tick br" />
      <div className="desktop">
        <div className={running ? "crt crt-on" : "crt"} key={running ? "on" : "off"}>
        {url && running ? (
          <>
            <iframe key={attempt} ref={frame} src={url} title="Live guest desktop" allow="clipboard-read; clipboard-write" onLoad={loaded} />
            {lost && <div className="off reconnect"><span className="pulse" /> {lost === 'booting' ? 'THE GUEST IS BOOTING · ITS SCREEN APPEARS IN A MOMENT' : "CONNECTING TO THE GUEST'S SCREEN…"}</div>}
          </>
        ) : (
          <div className="fake-desktop" aria-label={running ? 'Simulated guest desktop' : 'Guest is off'}>
            <div className="icons"><i /><i /><i /></div>
            {running && (
              <div className="win">
                {kind === 'url' ? (
                  <>
                    <div className="win-title edge">Microsoft Edge</div>
                    <div className="win-warn addr">{target}</div>
                    <div className="win-body">Sign in to continue to your mailbox…</div>
                  </>
                ) : kind === 'code' ? (
                  <>
                    <div className="win-title shell">Windows PowerShell</div>
                    <div className="win-body mono">PS C:\Users\analyst&gt; .\{target}</div>
                  </>
                ) : (
                  <>
                    <div className="win-title">{target} - Excel</div>
                    <div className="win-warn">SECURITY WARNING Macros have been disabled. <b>Enable Content</b></div>
                    <div className="win-body">Please enable editing to view the document.</div>
                  </>
                )}
              </div>
            )}
            <div className="taskbar" />
            {!running && <div className="off">{status ? OFF_TEXT[status] ?? 'GUEST IS OFF' : 'CONNECTING…'}</div>}
          </div>
        )}
        </div>
        {running && <span className="crt-glow" />}
      </div>
      {url && <p className="desk-hint m">ONLY YOU AND THE ADMINS CAN SEE OR DRIVE THIS DESKTOP</p>}
    </div>
  )
}
