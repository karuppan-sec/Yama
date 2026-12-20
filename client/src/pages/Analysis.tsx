import { useEffect, useState } from 'react'
import { api, type EndState, type Progress, type Report, type Task } from '../api'
import { Steps, TopBar, useNow } from '../components/Chrome'
import { LiveDesktop } from '../components/LiveDesktop'
import { SandboxScene, type ScenePhase } from '../components/SandboxScene'
import { SeverityStairs } from '../components/SeverityStairs'
import { exportHtml, exportJson } from '../export'
import { endAndWatch } from '../ending'
import { Judging } from '../components/Judging'

const SECTIONS = ['Overview', 'Live desktop', 'Behaviour', 'Network', 'Dropped files', 'Memory dumps', 'Static']

function fmt(sec: number) {
  const s = Math.max(0, Math.round(sec))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

export function AnalysisPage({ id }: { id: number }) {
  const [task, setTask] = useState<Task | null>(null)
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ending, setEnding] = useState(false)
  const [endNote, setEndNote] = useState<string | null>(null)
  const [poke, setPoke] = useState(0)
  const now = useNow(1000)
  const [queue, setQueue] = useState<string | null>(null)
  const [endInfo, setEndInfo] = useState<EndState | null>(null)
  const [steps, setSteps] = useState<Progress | null>(null)

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    async function tick() {
      try {
        const t = await api.getTask(id)
        if (!alive) return
        setTask(t)
        // CAPE only produces signatures after processing; demo mode streams them live.
        if (api.mode === 'mock' || t.status === 'reported') setReport(await api.getReport(id))
        if (t.status !== 'reported' && t.status !== 'failed') timer = setTimeout(tick, api.mode === 'cape' ? (t.status === 'processing' ? 3000 : 6000) : 2000)
      } catch (e) {
        if (alive) { setError(e instanceof Error ? e.message : String(e)); timer = setTimeout(tick, 5000) }
      }
    }
    tick()
    return () => { alive = false; clearTimeout(timer) }
  }, [id, poke])

  // After the guest stops: follow the revert and the report steps every 3 s until judged.
  const judging = task?.status === 'processing'
  useEffect(() => {
    if (!judging) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    async function follow() {
      const [e, p] = await Promise.all([api.endState(id).catch(() => null), api.progress(id).catch(() => null)])
      if (!alive) return
      setEndInfo(e); setSteps(p)
      timer = setTimeout(follow, 3000)
    }
    follow()
    return () => { alive = false; clearTimeout(timer) }
  }, [judging, id])

  // While queued, say what it is waiting behind.
  useEffect(() => {
    if (task?.status !== 'pending') { setQueue(null); return }
    let alive = true
    api.busy().then((b) => {
      if (!alive) return
      const ahead = b.active.filter((r) => r.id < id)
      const live = b.active.filter((r) => r.status === 'running').length
      setQueue(`${live} of ${b.machines} sandbox${b.machines === 1 ? '' : 'es'} busy, ${ahead.length} run${ahead.length === 1 ? '' : 's'} ahead`)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [task?.status, id, poke, task])
  const running = task?.status === 'running'
  const interactive = !!task?.interactive
  const elapsed = task?.startedAt ? ((task.endedAt ?? now) - task.startedAt) / 1000 : 0
  const timeout = task?.timeoutSec ?? 1800
  // Demo mode compresses a timed run; show its countdown in guest time. Interactive runs show real elapsed time.
  const guestElapsed = api.mode === 'mock' && !interactive ? (elapsed / 45) * timeout : elapsed
  const left = timeout - guestElapsed
  const final = task?.status === 'reported'

  function fullScreen() {
    const el = document.querySelector<HTMLElement>('.desktop')
    el?.requestFullscreen?.().then(() => document.querySelector<HTMLIFrameElement>('.desktop iframe')?.focus()).catch(() => undefined)
  }

  async function endRun() {
    if (!api.end || !task) return
    setEnding(true)
    setError(null)
    try {
      await endAndWatch(task.id, (t) => { setEndNote(t); setPoke((n) => n + 1) })
    } catch (e) {
      setEndNote(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setEnding(false)
      setPoke((n) => n + 1)
    }
  }
  const scenePhase: ScenePhase = !task ? 'idle' : running ? (report && report.signatures.length > 2 ? 'collecting' : 'detonating') : task.status === 'processing' ? 'collecting' : 'reverting'
  const step = !task ? 1 : running ? 2 : task.status === 'processing' ? 3 : 4
  const progress = running ? (interactive ? undefined : Math.min(1, guestElapsed / timeout)) : task?.status === 'reported' ? 1 : undefined
  const sigs = report?.signatures ?? []
  // While running, a low score only means "nothing bad yet", so don't call it clean.
  const verdictText = !report ? '…' : !final && report.verdict === 'clean' ? 'Assessing' : report.verdict[0].toUpperCase() + report.verdict.slice(1)
  const verdictClass = !report ? '' : !final && report.verdict === 'clean' ? 'pending' : report.verdict
  const bySeverity = [...sigs].sort((a, b) => b.severity - a.severity)
  const statusText = !task ? 'Connecting…' : running ? (interactive ? `Interactive · ${fmt(elapsed)}` : `Detonating · ${fmt(left)} left`) : task.status === 'processing' ? 'Judging behaviour…' : task.status === 'reported' ? 'Judged · guest reverted' : task.status === 'failed' ? 'Analysis failed' : 'Queued'

  return (
    <div className="page">
      <TopBar active="live" mode={api.mode} />
      <div className="analysis-grid">
        <aside className="sections">
          <nav aria-label="Report sections">
            {SECTIONS.map((s) => (
              <a key={s} href={`#/analysis/${id}`} className={s === 'Live desktop' ? 'on' : ''} aria-current={s === 'Live desktop' ? 'page' : undefined}>
                <span>{s}</span>
                <span className="m">{s === 'Live desktop' ? (running ? <i className="pulse" /> : '') : s === 'Behaviour' ? sigs.length || '' : s === 'Network' ? report?.hosts.length || '' : s === 'Dropped files' ? report?.droppedFiles || '' : ''}</span>
              </a>
            ))}
          </nav>
          <div className="mini-scene"><SandboxScene phase={scenePhase} sampleLabel={task?.kind === 'url' ? 'URL' : task?.kind === 'code' ? 'CODE' : 'FILE'} /></div>
        </aside>

        <main className="live">
          <div className="live-head">
            <div>
              <div className="m">ANALYSIS #{id} · {(task?.guest ?? 'win10-22h2').toUpperCase()}</div>
              <h1>{task?.target ?? '…'}</h1>
            </div>
            <span className={`status-pill ${running ? 'is-live' : ''}`}><i />{statusText}</span>
          </div>
          {task && judging ? (
            <div className="desktop-frame"><span className="tick tl" /><span className="tick br" /><div className="desktop"><Judging task={task} end={endInfo} progress={steps} now={now} /></div></div>
          ) : (
            <LiveDesktop url={api.liveDesktopUrl(id)} running={!!running} target={task?.target ?? ''} kind={task?.kind} status={task?.status} />
          )}
          <div className="controls">
            <button className="btn light" disabled={!running || !api.liveDesktopUrl(id)} title={api.liveDesktopUrl(id) ? 'Click inside the desktop to control it' : 'Needs a real guest'} onClick={() => document.querySelector<HTMLIFrameElement>('.desktop iframe')?.focus()}>Take control</button>
            <button className="btn ghost" disabled={!running} title="Show the guest's screen on the whole monitor (Esc to leave)" onClick={fullScreen}>Full screen</button>
            <button className="btn ghost" disabled title="Needs the Yama backend">Screenshot</button>
            {!interactive && <button className="btn ghost" disabled title="Needs the Yama backend">+2 min</button>}
            <span className="grow" />
            {interactive && running && <span className="m hint">RUNS UNTIL YOU END IT</span>}
            <button className="btn danger" disabled={!running || !api.end || ending} title={api.end ? 'Stop the guest, collect evidence and revert to the clean snapshot' : 'Needs the Yama backend'} onClick={endRun}>{ending ? 'Ending…' : 'End and revert'}</button>
          </div>
          {endNote && <p className="end-note m" role="status">{endNote}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <ol className="log" aria-label="Latest behaviour">
            {sigs.slice(-3).reverse().map((s, i) => (
              <li key={s.name} className={i === 0 ? 'new' : ''}><span className={s.severity >= 8 ? 'hot' : ''}>{s.seenAt !== undefined ? `+${fmt(s.seenAt)}` : 'sig'}</span> {s.description}</li>
            ))}
            {sigs.length === 0 && <li className="muted">{running ? 'Watching the guest…' : task?.status === 'pending' ? `Queued: CAPE starts this run when a sandbox is free${queue ? ` (${queue})` : ''}.` : judging ? 'Behaviour appears here once the report is ready.' : 'No behaviour yet.'}</li>}
          </ol>
        </main>

        <section className="verdict">
          <div className="m">VERDICT{task?.status === 'reported' ? '' : ' · PROVISIONAL'}</div>
          <div className="v-line">
            <span className={`v ${verdictClass}`}>{verdictText}</span>
            <span className="score">{report ? `${report.score.toFixed(1)} / 10` : ''}</span>
          </div>
          <div className="sub">{report?.family ?? (running ? 'Building the case…' : '')}</div>
          <SeverityStairs signatures={sigs} />
          <div className="m">SIGNATURES · SEVERITY</div>
          <ul className="sigs">
            {bySeverity.map((s) => (
              <li key={s.name} className="sig-in"><span className={s.severity >= 8 ? 'strong' : ''}>{s.name}</span><span className={`m ${s.severity >= 8 ? 'hot' : ''}`}>{s.severity}</span></li>
            ))}
          </ul>
          <div className="export">
            <span className="m">EXPORT{final ? '' : ' · PROVISIONAL'}</span>
            <button className="btn ghost" disabled={!task || !report} onClick={() => task && report && exportHtml(task, report)}>Report (HTML)</button>
            <button className="btn ghost" disabled={!task || !report} onClick={() => task && report && exportJson(task, report)}>JSON</button>
            {api.rawReportUrl(id) && final && <a className="btn ghost" href={api.rawReportUrl(id)!} download={`cape-${id}.json`}>Full CAPE report</a>}
          </div>
        </section>
      </div>
      <Steps active={step} progress={progress} />
    </div>
  )
}
