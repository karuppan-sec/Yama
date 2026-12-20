import { busyMessage, DEFAULT_TIMEOUT_SEC, verdictFor, type Busy, type Guest, type Me, type Report, type Run, type RunOptions, type Signature, type Submission, type Task, type User, type YamaApi } from './types'

// Simulated analyses so the UI can be developed and demoed without Yama.
// A timed run is compressed to RUN_MS. Interactive runs keep running until end() is called.
const RUN_MS = 45_000
const PROCESS_MS = 6_000
// The guest VM takes a while to come up after submit (restore snapshot, boot, agent ready).
const BOOT_MS = 7_000

const SCRIPT: Signature[] = [
  { name: 'Reads Chrome saved logins', description: 'infostealer_browser', severity: 6, seenAt: 31 },
  { name: 'Encoded PowerShell from Excel', description: 'office_spawns_powershell', severity: 5, seenAt: 47 },
  { name: 'C2 over TLS · 185.220.101.7', description: 'network_c2_tls', severity: 3, seenAt: 51 },
  { name: 'Persists as task OneDriveSync', description: 'persistence_schtasks', severity: 8, seenAt: 62 },
  { name: 'Injects into explorer.exe', description: 'injection_explorer', severity: 9, seenAt: 68 },
  { name: 'Looks up public IP', description: 'recon_ipify', severity: 2, seenAt: 71 },
]

interface MockTask extends Task { created: number; endedAt?: number; user: string }
const tasks = new Map<number, MockTask>()
let nextId = 187

function targetOf(sub: Submission): string {
  switch (sub.kind) {
    case 'file': return sub.file.name
    case 'fetch': return sub.url.split('/').pop() || sub.url
    case 'url': return sub.url
    case 'code': return `snippet.${sub.lang.toLowerCase()}`
  }
}

/** Time the guest has been running (stops counting once the analyst ends it). */
function elapsed(t: MockTask) { return (t.endedAt ?? Date.now()) - t.created }
/** Time since the guest stopped, for the processing step. */
function sinceEnd(t: MockTask) { return t.interactive ? (t.endedAt ? Date.now() - t.endedAt : -1) : elapsed(t) - RUN_MS }

// Demo accounts: sign in as "admin" to see everyone's runs; any other name is an ordinary analyst.
const ME_KEY = 'yama:mock-me'
function currentMe(): Me | null {
  try { return JSON.parse(sessionStorage.getItem(ME_KEY) || 'null') } catch { return null }
}
const HOUR = 3_600_000
const HISTORY: Run[] = [
  { id: 184, target: 'setup_x64.exe', user: 'analyst1', status: 'reported', interactive: false, addedAt: Date.now() - 5 * HOUR, startedAt: Date.now() - 5 * HOUR, completedAt: Date.now() - 4.5 * HOUR },
  { id: 185, target: 'payroll_q3.docm', user: 'admin', status: 'reported', interactive: true, addedAt: Date.now() - 3 * HOUR, startedAt: Date.now() - 3 * HOUR, completedAt: Date.now() - 2.6 * HOUR },
  { id: 186, target: 'login-verify.example', user: 'analyst1', status: 'failed_analysis', interactive: false, addedAt: Date.now() - HOUR, startedAt: Date.now() - HOUR, completedAt: Date.now() - 0.9 * HOUR },
]
const removed = new Set<number>()
const RAW: Record<Task['status'], string> = { pending: 'pending', running: 'running', processing: 'completed', reported: 'reported', failed: 'failed_analysis' }

function refresh(t: MockTask) {
  const after = sinceEnd(t)
  t.status = Date.now() < t.created ? 'pending' : after < 0 ? 'running' : after < PROCESS_MS ? 'processing' : 'reported'
}

function allRuns(): Run[] {
  const live = [...tasks.values()].map((t) => {
    refresh(t)
    return { id: t.id, target: t.target, user: t.user, status: RAW[t.status], interactive: t.interactive, addedAt: t.created - BOOT_MS, startedAt: t.created, completedAt: t.endedAt }
  })
  return [...live, ...HISTORY.filter((h) => !tasks.has(h.id))].filter((r) => !removed.has(r.id)).sort((a, b) => b.id - a.id)
}

const USERS: User[] = [
  { id: 1, username: 'admin', role: 'admin', active: true, quota: null, used: 1 },
  { id: 2, username: 'analyst1', role: 'analyst', active: true, quota: 10, used: 2 },
]

const MOCK_GUESTS: Guest[] = [
  { name: 'win10-01', label: 'win10-01', ip: '192.168.122.101', snapshot: 'clean', locked: false, busy: false, job: null },
  { name: 'win10-02', label: 'win10-02', ip: '192.168.122.102', snapshot: 'clean', locked: false, busy: false, job: null },
]

export const mockApi: YamaApi = {
  mode: 'mock',

  async me() { return currentMe() },
  async login(user: string, password: string) {
    await new Promise((r) => setTimeout(r, 400))
    if (!user.trim() || !password) throw new Error('Wrong username or password.')
    const me = { user: user.trim(), admin: user.trim().toLowerCase() === 'admin' }
    try { sessionStorage.setItem(ME_KEY, JSON.stringify(me)) } catch { /* storage may be unavailable */ }
    return me
  },
  async logout() { try { sessionStorage.removeItem(ME_KEY) } catch { /* ignore */ } },

  async busy(): Promise<Busy> {
    return { machines: 1, active: allRuns().filter((r) => r.status === 'pending' || r.status === 'running') }
  },
  async runs() {
    const me = currentMe()
    return allRuns().filter((r) => me?.admin || r.user === me?.user)
  },
  async remove(id: number) { removed.add(id); tasks.delete(id) },
  async users() { return USERS.map((u) => ({ ...u })) },
  async addUser(u) {
    if (USERS.some((x) => x.username === u.username)) throw new Error('That username is taken.')
    USERS.push({ id: USERS.length + 1, username: u.username, role: u.role, quota: u.quota, active: true, used: 0 })
  },
  async updateUser(id, change) {
    const { password: _unused, ...rest } = change
    Object.assign(USERS.find((u) => u.id === id)!, rest)
  },

  async guests() { return MOCK_GUESTS.map((g) => ({ ...g, job: g.job && { ...g.job } })) },
  async guestLog(name: string) { return [`${new Date().toISOString().slice(0, 19)} demo: no real log for ${name}`] },
  async guestAction(name: string, action: 'harden' | 'rollback') {
    const g = MOCK_GUESTS.find((x) => x.name === name)
    if (!g) throw new Error(`No guest called ${name}.`)
    const now = Math.floor(Date.now() / 1000)
    g.job = { state: 'done', message: action === 'harden' ? `Hardened (demo). ${name} now starts from clean-demo.` : 'Rolled back (demo).', step: 'Done', step_no: 9, steps: 9, snapshot: 'clean-demo', started: now, updated: now }
  },

  async submit(sub: Submission, opts: RunOptions) {
    const full = busyMessage(await mockApi.busy())
    if (full) throw new Error(full)
    const id = nextId++
    tasks.set(id, { id, target: targetOf(sub), kind: sub.kind, status: 'pending', guest: 'win10-22h2', timeoutSec: opts.timeoutSec, interactive: opts.liveDesktop, route: opts.route, startedAt: Date.now() + BOOT_MS, created: Date.now() + BOOT_MS, user: currentMe()?.user ?? 'you' })
    return id
  },

  async getTask(id: number) {
    let t = tasks.get(id)
    const past = HISTORY.find((h) => h.id === id)
    if (!t && past) { // an old demo run: already judged
      t = { id, target: past.target, kind: 'file', status: 'reported', guest: 'win10-22h2', timeoutSec: DEFAULT_TIMEOUT_SEC, interactive: false, route: 'tor', startedAt: Date.now() - 10 * RUN_MS, created: Date.now() - 10 * RUN_MS, user: past.user }
      tasks.set(id, t)
    }
    if (!t) { // deep link to a demo task
      t = { id, target: 'invoice_0412.xlsm', kind: 'file', status: 'running', guest: 'win10-22h2', timeoutSec: DEFAULT_TIMEOUT_SEC, interactive: true, route: 'tor', startedAt: Date.now(), created: Date.now(), user: currentMe()?.user ?? 'you' }
      tasks.set(id, t)
    }
    refresh(t)
    return { ...t }
  },

  async getReport(id: number): Promise<Report | null> {
    const t = tasks.get(id)
    if (!t) return null
    const runSec = (Math.min(elapsed(t), RUN_MS) / RUN_MS) * 90 // script timestamps span ~90 s of guest time
    const seen = t.status === 'reported' ? SCRIPT : SCRIPT.filter((s) => (s.seenAt ?? 0) <= runSec)
    const score = Math.min(10, seen.reduce((a, s) => a + s.severity, 0) / 3.6)
    return { score: Math.round(score * 10) / 10, verdict: verdictFor(score), family: seen.length > 3 ? 'Info-stealer' : undefined, signatures: seen, hosts: seen.length > 2 ? ['185.220.101.7', 'api.ipify.org'] : [], droppedFiles: Math.min(27, seen.length * 5), processes: 4 + seen.length * 2 }
  },

  liveDesktopUrl() { return null },

  async end(id: number) {
    const t = tasks.get(id)
    if (t && !t.endedAt) t.endedAt = Date.now()
  },

  async endState() { return { state: 'reverted' } },

  async progress() { return null },

  rawReportUrl() { return null },
}
