import type { EndState, Progress, Task } from '../api'

function mmss(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

type Row = { label: string; state: 'done' | 'active' | 'waiting'; note?: string; time?: string }

/**
 * After the guest stops: what Yama is doing, step by step, with timers, so the analyst can see it isn't stuck.
 * Uses Yama's own step list when the backend has one; otherwise an honest outline from CAPE's status.
 */
export function Judging({ task, end, progress, now }: { task: Task; end: EndState | null; progress: Progress | null; now: number }) {
  const stopped = task.endedAt
  const judged = task.status === 'reported'
  const failed = task.status === 'failed'
  const rows: Row[] = []
  rows.push({ label: 'Guest stopped', state: 'done', time: stopped ? new Date(stopped).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : undefined })
  const job = progress?.jobState ?? end?.state
  if (job) rows.push({ label: 'Guest reverted to the clean snapshot', state: job === 'reverted' ? 'done' : 'active', note: job === 'reverted' ? undefined : 'powering off and restoring…' })
  if (progress && progress.steps.length) {
    for (const s of progress.steps) {
      const t = s.startedAt ? mmss((s.finishedAt ?? now) - s.startedAt) : undefined
      rows.push({ label: s.label, state: judged ? 'done' : s.state, time: t, note: s.state === 'active' ? progress.current : undefined })
    }
  } else {
    rows.push({
      label: 'Building the report · behaviour, network, signatures',
      state: judged || failed ? 'done' : 'active',
      time: stopped ? mmss((judged ? now : now) - stopped) : undefined,
      note: judged || failed ? undefined : 'busy interactive runs take about a minute',
    })
  }
  rows.push({ label: failed ? 'Analysis failed' : 'Verdict ready', state: judged || failed ? 'done' : 'waiting' })
  return (
    <div className="judging" role="status" aria-live="polite">
      <div className="m">{judged ? 'JUDGED' : failed ? 'FAILED' : 'GUEST STOPPED · JUDGING THE EVIDENCE'}{stopped && !judged ? ` · ${mmss(now - stopped)}` : ''}</div>
      <ol>
        {rows.map((r) => (
          <li key={r.label} className={r.state}>
            <i aria-hidden="true" />
            <span className="l">{r.label}{r.note && <em> · {r.note}</em>}</span>
            {r.time && <span className="t">{r.time}</span>}
          </li>
        ))}
      </ol>
    </div>
  )
}
