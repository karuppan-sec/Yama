import type { Report, Task } from './api'

/** Builds a downloadable report: JSON for tools, a self-contained HTML page for people (prints to PDF). */
function download(name: string, type: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const base = (t: Task) => `yama-${t.id}-${t.target.replace(/[^\w.-]+/g, '_').slice(0, 40)}`

export function exportJson(task: Task, report: Report) {
  const body = { yama: { version: 1, exportedAt: new Date().toISOString(), final: task.status === 'reported' }, task, report }
  download(`${base(task)}.json`, 'application/json', JSON.stringify(body, null, 2))
}

export function exportHtml(task: Task, report: Report) {
  const final = task.status === 'reported'
  const sigs = [...report.signatures].sort((a, b) => b.severity - a.severity)
  const row = (k: string, v: string) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Yama report #${task.id}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;color:#111;max-width:820px;margin:40px auto;padding:0 24px}
h1{font-size:30px;margin:0 0 4px}.m{font:11px ui-monospace,monospace;letter-spacing:.08em;color:#666;text-transform:uppercase}
.v{font-size:44px;font-weight:800;margin:18px 0 0}.v.malicious{color:#D62E14}.v.suspicious{color:#B86B00}
table{border-collapse:collapse;width:100%;margin:16px 0}th,td{text-align:left;padding:7px 8px;border-top:1px solid #ddd;vertical-align:top}
th{width:200px;font-weight:600}.sev{font:600 13px ui-monospace,monospace;text-align:right;width:60px}.hot{color:#D62E14}
.note{background:#FFF4D6;padding:8px 12px;border-left:3px solid #B86B00}
</style></head><body>
<div class="m">Yama analysis #${task.id} · ${esc(task.guest)}</div>
<h1>${esc(task.target)}</h1>
${final ? '' : '<p class="note">Provisional: exported before the analysis finished.</p>'}
<div class="v ${report.verdict}">${report.verdict.toUpperCase()} · ${report.score.toFixed(1)} / 10</div>
<table>
${row('Family', report.family ?? 'Unknown')}
${row('Mode', task.interactive ? 'Interactive (ended by analyst)' : `Timed, ${Math.round(task.timeoutSec / 60)} min`)}
${row('Network', task.route === 'tor' ? 'Tor only' : 'Offline')}
${row('Started', task.startedAt ? new Date(task.startedAt).toLocaleString() : '—')}
${row('Contacted hosts', report.hosts.join(', ') || 'None')}
${row('Dropped files', String(report.droppedFiles))}
${row('Processes', String(report.processes))}
</table>
<div class="m">Signatures · ${sigs.length}</div>
<table>${sigs.map((s) => `<tr><td><b>${esc(s.name)}</b><br><span class="m">${esc(s.description)}</span></td><td class="sev ${s.severity >= 8 ? 'hot' : ''}">${s.severity}</td></tr>`).join('')}</table>
<p class="m">Exported ${new Date().toLocaleString()} · Yama</p>
</body></html>`
  download(`${base(task)}.html`, 'text/html', html)
}
