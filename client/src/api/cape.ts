import { busyMessage, CODE_LANGS, DEFAULT_TIMEOUT_SEC, SignedOut, verdictFor, type Busy, type Guest, type Me, type Report, type Run, type RunOptions, type Submission, type Task, type TaskStatus, type User, type YamaApi } from './types'

// Talks to CAPEv2's REST API (apiv2) with the analyst's own CAPE login (session cookie + CSRF).
// nginx on Yama only passes the calls below and checks that the run is the user's own (or that
// they are an admin). /yama-ui-api/ is Yama's helper for who-am-I, busy sandboxes and run lists.
// Endpoints: tasks/create/{file,url,dlnexec}/, tasks/view/<id>/, tasks/get/report/<id>/json/.
// Verify package names and the Guacamole path against the CAPE build on Yama.

const GUAC = import.meta.env.VITE_GUAC_PATH || '/guac/'

function csrfToken(): string {
  return document.cookie.split('; ').find((c) => c.startsWith('csrftoken='))?.slice(10) ?? ''
}

/** CAPE throttles apiv2 per user; poll gently. */
export const CAPE_POLL_MS = 6000

function sessionData(id: number): string {
  const key = `yama:guac:${id}`
  let sid = ''
  try { sid = sessionStorage.getItem(key) ?? '' } catch { /* storage may be unavailable */ }
  if (!/^[0-9a-f]{16}$/.test(sid)) {
    sid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')
    try { sessionStorage.setItem(key, sid) } catch { /* ignore */ }
  }
  return btoa(`${sid}||`).replace(/\+/g, '-').replace(/\//g, '_')
}

/** Tell the app the session is gone (it shows the login page). */
function signedOut(): never {
  dispatchEvent(new Event('yama:signed-out'))
  throw new SignedOut()
}

function withCsrf(init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers)
  const method = (init.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && csrfToken()) headers.set('X-CSRFToken', csrfToken())
  return { ...init, headers, credentials: 'same-origin' }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/apiv2/${path}`, withCsrf(init))
  if (res.status === 401) signedOut()
  if (res.status === 403) throw new Error('That run belongs to someone else, or needs an admin.')
  if (res.status === 429) throw new Error('Too many submissions in a minute. Wait a moment and try again.')
  if (!res.ok) throw new Error(`CAPE ${path} → HTTP ${res.status}`)
  const body = await res.json()
  // CAPE answers success with "error": [] (an empty list) and failure with "error": true.
  if (body?.error === true) throw new Error(String(body.error_value || 'CAPE rejected the request'))
  return body as T
}

// Interactive runs end when the analyst says so. CAPE still needs a timeout, so give it a
// long safety cap; the End button (needs the Yama backend) stops the guest before that.
const INTERACTIVE_CAP_SEC = 4 * 60 * 60

function baseForm(opts: RunOptions): FormData {
  const f = new FormData()
  f.set('timeout', String(opts.liveDesktop ? INTERACTIVE_CAP_SEC : opts.timeoutSec))
  f.set('enforce_timeout', '1')
  // Always send a route: never leave it to CAPE's default. Only 'tor' and 'none' exist here;
  // routing.conf on Yama must also keep the direct internet route disabled.
  f.set('route', opts.route)
  // CAPE's interactive (Guacamole) session is requested through the options string.
  // nohuman=yes stops CAPE's simulated mouse/keyboard from fighting the analyst (same as CAPE's own form).
  if (opts.liveDesktop) f.set('options', 'interactive=1,nohuman=yes')
  return f
}

// Where a dropped file lands in the guest. CAPE's default is %TEMP%, which no real user runs things
// from; Downloads looks like a normal download. A manual start puts it on the Desktop instead
// (CAPE's manual=1 copies the sample there and waits for the analyst to double-click it).
function sampleOptions(form: FormData, opts: RunOptions) {
  const manual = opts.liveDesktop && !!opts.manualStart
  const extra = [manual ? 'curdir=%USERPROFILE%\\Desktop' : 'curdir=%USERPROFILE%\\Downloads']
  if (manual) extra.push('manual=1')
  const cur = form.get('options')
  form.set('options', [cur, ...extra].filter(Boolean).join(','))
}

async function yama<T>(path: string): Promise<T> {
  const res = await fetch(`/yama-ui-api/${path}`, { credentials: 'same-origin', cache: 'no-store' })
  if (res.status === 401) signedOut()
  if (!res.ok) throw new Error(`Yama ${path} → HTTP ${res.status}`)
  return res.json() as Promise<T>
}

/** GET from yama-ctl (sandbox control service). */
async function ctl<T>(path: string): Promise<T> {
  const res = await fetch(`/yama-api/${path}`, { credentials: 'same-origin', cache: 'no-store' })
  if (res.status === 401) signedOut()
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new Error(String(data?.error_value || `Yama ${path} → HTTP ${res.status}`))
  }
  return res.json() as Promise<T>
}

/** POST to Yama's user admin, with Django's CSRF token. */
async function yamaPost(path: string, body: unknown): Promise<void> {
  const token = await freshCsrf('/accounts/login/')
  const res = await fetch(`/yama-ui-api/${path}`, { method: 'POST', body: JSON.stringify(body), credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token } })
  if (res.status === 401) signedOut()
  if (res.ok) return
  const data = await res.json().catch(() => null)
  throw new Error(String(data?.error_value || `Yama ${path} → HTTP ${res.status}`))
}

interface RawRun { id: number; status: string; user: string; target: string; interactive: boolean; added_on?: string; started_on?: string; completed_on?: string }
/** CAPE writes UTC times without a zone ("2026-12-13 17:26:08"); read them as UTC, not local time. */
const utc = (s?: string | null) => {
  if (!s) return undefined
  const iso = String(s).trim().replace(' ', 'T')
  const t = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : iso + 'Z')
  return Number.isNaN(t) ? undefined : t
}
const ms = utc
const toRun = (r: RawRun): Run => ({ id: r.id, status: r.status, user: r.user, target: r.target, interactive: r.interactive, addedAt: ms(r.added_on), startedAt: ms(r.started_on), completedAt: ms(r.completed_on) })

/** Django's login form needs its CSRF cookie first. */
async function freshCsrf(url: string): Promise<string> {
  if (!csrfToken()) await fetch(url, { credentials: 'same-origin', redirect: 'manual' })
  return csrfToken()
}

async function postForm(url: string, fields: Record<string, string>): Promise<Response> {
  const token = await freshCsrf(url)
  const body = new URLSearchParams({ csrfmiddlewaretoken: token, ...fields })
  return fetch(url, { method: 'POST', body, credentials: 'same-origin', headers: { 'X-CSRFToken': token }, redirect: 'manual' })
}

const STATUS: Record<string, TaskStatus> = {
  pending: 'pending', running: 'running', completed: 'processing', distributed: 'processing',
  reported: 'reported', failed_analysis: 'failed', failed_processing: 'failed', failed_reporting: 'failed',
}

export const capeApi: YamaApi = {
  mode: 'cape',

  async me() {
    const res = await fetch('/yama-ui-api/me', { credentials: 'same-origin', cache: 'no-store' })
    if (res.status === 401) return null
    if (!res.ok) throw new Error(`Yama can't check your login right now (HTTP ${res.status}).`)
    return (await res.json()) as Me
  },

  async login(user: string, password: string) {
    // CAPE's own login form (django-allauth). Success redirects; a wrong password re-shows the form.
    const res = await postForm('/accounts/login/', { login: user, password })
    if (res.status === 429) throw new Error('Too many login attempts. Wait a minute and try again.')
    const me = await capeApi.me()
    if (me) return me
    if (res.status === 403) throw new Error('Login was refused (security check). Reload the page and try again.')
    throw new Error('Wrong username or password.')
  },

  async logout() {
    await postForm('/accounts/logout/', {}).catch(() => undefined)
  },

  async busy(): Promise<Busy> {
    const b = await yama<{ machines: number; active: RawRun[] }>('busy')
    return { machines: Math.max(1, b.machines || 1), active: b.active.map(toRun) }
  },

  async runs() {
    const r = await yama<{ runs: RawRun[] }>('runs?limit=100')
    return r.runs.map(toRun)
  },

  async remove(id: number) {
    // nginx only lets admins through, and only with this header (CAPE deletes on a plain GET).
    await call(`tasks/delete/${id}/`, { headers: { 'X-Yama-UI': '1' } })
  },

  async users() {
    const r = await yama<{ users: (User & { last_login: string | null })[] }>('users')
    return r.users.map((u) => ({ ...u, lastLogin: u.last_login }))
  },
  addUser: (user) => yamaPost('users', user),
  updateUser: (id, change) => yamaPost(`users/${id}`, change),

  async guests() {
    return (await ctl<{ guests: Guest[] }>('guests')).guests
  },
  async guestLog(name: string) {
    return (await ctl<{ lines: string[] }>(`guests/${encodeURIComponent(name)}/log`)).lines
  },
  async guestAction(name: string, action: 'harden' | 'rollback') {
    const token = await freshCsrf('/accounts/login/')
    const res = await fetch(`/yama-api/guests/${encodeURIComponent(name)}/${action}`, { method: 'POST', body: JSON.stringify({ confirm: name }), credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token } })
    if (res.status === 401) signedOut()
    if (res.ok) return
    const data = await res.json().catch(() => null)
    throw new Error(String(data?.error_value || `Yama guests → HTTP ${res.status}`))
  },

  async submit(sub: Submission, opts: RunOptions) {
    // Never queue behind a full house: say who holds the sandboxes instead.
    const full = busyMessage(await capeApi.busy())
    if (full) throw new Error(full)
    const form = baseForm(opts)
    let path = 'tasks/create/file/'
    if (sub.kind === 'file') { form.set('file', sub.file); sampleOptions(form, opts) }
    else if (sub.kind === 'fetch') { path = 'tasks/create/dlnexec/'; form.set('dlnexec', sub.url) }
    else if (sub.kind === 'url') {
      path = 'tasks/create/url/'
      form.set('url', sub.url)
      form.set('package', 'edge')
    } else {
      const meta = CODE_LANGS.find((l) => l.lang === sub.lang)!
      form.set('file', new File([sub.source], `snippet.${meta.ext}`, { type: 'text/plain' }))
      form.set('package', meta.capePackage)
    }
    const body = await call<{ data: { task_ids: number[] } }>(path, { method: 'POST', body: form })
    return body.data.task_ids[0]
  },

  async getTask(id: number): Promise<Task> {
    const { data } = await call<{ data: Record<string, any> }>(`tasks/view/${id}/`)
    return {
      id,
      target: String(data.target ?? '').split(/[\\/]/).pop() || `task ${id}`,
      kind: data.category === 'url' ? 'url' : 'file',
      status: STATUS[data.status] ?? 'pending',
      guest: data.machine || data.guest?.name || 'win10-22h2',
      timeoutSec: Number(data.timeout) || DEFAULT_TIMEOUT_SEC,
      interactive: /interactive=1/.test(String(data.options ?? '')),
      route: data.route === 'tor' ? 'tor' : 'none',
      startedAt: utc(data.started_on),
      endedAt: utc(data.completed_on),
    }
  },

  async getReport(id: number): Promise<Report | null> {
    let r: Record<string, any>
    try { r = await call(`tasks/get/report/${id}/json/`) } catch { return null }
    const score = Math.min(10, Number(r.malscore ?? 0))
    return {
      score,
      verdict: verdictFor(score),
      family: r.detections?.[0]?.family ?? r.malfamily ?? undefined,
      // CAPE signature severity is 1 to 3 (occasionally higher); scale to 0 to 10 for the UI.
      signatures: (r.signatures ?? []).map((s: any) => ({
        name: s.description || s.name,
        description: s.name,
        severity: Math.min(10, Math.round((Number(s.severity) || 1) * 3)),
      })),
      hosts: (r.network?.hosts ?? []).map((h: any) => (typeof h === 'string' ? h : h.ip)).filter(Boolean),
      droppedFiles: (r.dropped ?? []).length,
      processes: (r.behavior?.processes ?? []).length,
    }
  },

  // CAPE's Guacamole page is /guac/<task>/<session_data>/, where session_data is urlsafe base64 of
  // "<session_id>|<vm>|<ip>". The view only uses the session id (it looks the VM up from the task),
  // so the client makes its own id per task and keeps it for the tab's lifetime.
  liveDesktopUrl(id: number) {
    return `${GUAC}${id}/${sessionData(id)}/`
  },

  // End and revert: Yama's own service (/yama-api/, owner or admin) stops the guest and reverts it to
  // the clean snapshot. It is the only stop path: nginx refuses CAPE's own stop POST.
  async end(id: number) {
    const token = await freshCsrf('/accounts/login/')
    const res = await fetch(`/yama-api/tasks/${id}/end`, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRFToken': token } })
    if (res.status === 401) signedOut()
    if (res.ok) {
      const body = await res.json().catch(() => ({}))
      if (body?.error === true) throw new Error(String(body.error_value || 'Yama could not end the run.'))
      return
    }
    const body = await res.json().catch(() => null)
    if (res.status === 409) return // already ending or ended
    if ([502, 503, 504].includes(res.status)) throw new Error('Yama\'s End service is not answering. Ask the admin to check yama-ctl on Yama.')
    throw new Error(String(body?.error_value || `Yama could not end run ${id} (HTTP ${res.status}).`))
  },

  async endState(id: number) {
    const res = await fetch(`/yama-api/tasks/${id}/end`, { credentials: 'same-origin', cache: 'no-store' })
    if (res.status === 401) signedOut()
    if (!res.ok) return null
    const b = await res.json().catch(() => null)
    if (!b) return null
    return { state: b.error === true ? 'error' : String(b.state ?? ''), message: b.message ?? b.error_value }
  },

  async progress(id: number) {
    const res = await fetch(`/yama-api/tasks/${id}/progress`, { credentials: 'same-origin', cache: 'no-store' })
    if (res.status === 401) signedOut()
    if (!res.ok) return null
    const b = await res.json().catch(() => null)
    if (!b || !Array.isArray(b.steps)) return null
    const sec = (v: unknown) => (typeof v === 'number' ? v * 1000 : undefined)
    return {
      jobState: b.job_state ?? null,
      current: typeof b.current === 'string' ? b.current : undefined,
      steps: b.steps.map((s: any) => ({ key: String(s.key), label: String(s.label ?? s.key), state: s.state === 'done' || s.state === 'active' ? s.state : 'waiting', startedAt: sec(s.started_at), finishedAt: sec(s.finished_at) })),
    }
  },

  rawReportUrl(id: number) {
    return `/apiv2/tasks/get/report/${id}/json/`
  },
}
