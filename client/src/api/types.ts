export type CodeLang = 'PS1' | 'JS' | 'VBS' | 'BAT' | 'HTA' | 'PY'

export type Submission =
  | { kind: 'file'; file: File }
  | { kind: 'fetch'; url: string }
  | { kind: 'url'; url: string; followRedirects: boolean; detonateDownloads: boolean }
  | { kind: 'code'; lang: CodeLang; source: string }

/**
 * Where the guest's traffic may go. There is deliberately no direct-internet route:
 * Yama only ever sends guest traffic through Tor, or nowhere. A VPN route comes later.
 */
export type Route = 'tor' | 'none'

export interface RunOptions {
  /** Ignored when liveDesktop is on: an interactive run lasts until the analyst ends it. */
  timeoutSec: number
  route: Route
  /** Interactive mode: the analyst watches and drives the guest, and decides when it stops. */
  liveDesktop: boolean
}

export const DEFAULT_TIMEOUT_SEC = 30 * 60
export const TIMEOUT_CHOICES_SEC = [5, 10, 15, 30, 45, 60].map((m) => m * 60)

export type TaskStatus = 'pending' | 'running' | 'processing' | 'reported' | 'failed'

export interface Signature {
  name: string
  description: string
  /** 0 to 10, normalised from CAPE's own scale */
  severity: number
  /** seconds since detonation started, when known */
  seenAt?: number
}

export interface Task {
  id: number
  target: string
  kind: Submission['kind']
  status: TaskStatus
  guest: string
  timeoutSec: number
  /** Runs until the analyst ends it; timeoutSec is only a backend safety cap. */
  interactive: boolean
  route: Route
  startedAt?: number // epoch ms
  endedAt?: number // epoch ms
}

export interface Report {
  score: number // 0 to 10
  verdict: 'clean' | 'suspicious' | 'malicious'
  family?: string
  signatures: Signature[]
  hosts: string[]
  droppedFiles: number
  processes: number
}

/** The analyst signed in to Yama (a CAPE account). Admins are CAPE staff or superusers. */
export interface Me { user: string; admin: boolean }

/** One row of the runs list. */
export interface Run {
  id: number
  target: string
  user: string
  status: string // CAPE's raw status: pending, running, completed, reported, failed_*
  interactive: boolean
  addedAt?: number
  startedAt?: number
  completedAt?: number
}

/** Who holds the sandboxes right now (every user's queued and running runs). */
export interface Busy { machines: number; active: Run[] }

/** Thrown when the session is gone; the app shows the login page. */
export class SignedOut extends Error {
  constructor() { super('Your session has ended. Log in again.') }
}

export interface EndState { state: 'stopping' | 'stopped' | 'reverted' | 'error' | string; message?: string }

export interface YamaApi {
  readonly mode: 'mock' | 'cape'
  me(): Promise<Me | null>
  login(user: string, password: string): Promise<Me>
  logout(): Promise<void>
  busy(): Promise<Busy>
  /** Admins get every run; users only their own. */
  runs(): Promise<Run[]>
  /** Admin only: delete a run and its results. */
  remove(id: number): Promise<void>
  submit(sub: Submission, opts: RunOptions): Promise<number>
  getTask(id: number): Promise<Task>
  /** Partial results while running (mock), full report once reported. */
  getReport(id: number): Promise<Report | null>
  liveDesktopUrl(id: number): string | null
  /** Stop the guest now and revert it to the clean snapshot. Null when the backend can't do it yet. */
  end: ((id: number) => Promise<void>) | null
  /** Progress of an End: stopping → stopped → reverted, or error. Null when unknown. */
  endState(id: number): Promise<EndState | null>
  /** Link to the backend's own full report, when it has one. */
  rawReportUrl(id: number): string | null
}

export const CODE_LANGS: { lang: CodeLang; ext: string; runner: string; capePackage: string }[] = [
  { lang: 'PS1', ext: 'ps1', runner: 'powershell.exe', capePackage: 'ps1' },
  { lang: 'JS', ext: 'js', runner: 'wscript.exe', capePackage: 'js' },
  { lang: 'VBS', ext: 'vbs', runner: 'cscript.exe', capePackage: 'vbs' },
  { lang: 'BAT', ext: 'bat', runner: 'cmd.exe', capePackage: 'batch' },
  { lang: 'HTA', ext: 'hta', runner: 'mshta.exe', capePackage: 'hta' },
  { lang: 'PY', ext: 'py', runner: 'python.exe', capePackage: 'python' },
]

export const ACTIVE = new Set(['pending', 'running', 'distributed'])

/** The message shown when every sandbox is taken. */
export function busyMessage(b: Busy): string | null {
  if (b.active.length < b.machines) return null
  const list = b.active.map((r) => `#${r.id} ${r.target} (${r.user}, ${r.status})`).join('; ')
  return `All sandboxes are busy (${b.active.length} running or queued, ${b.machines} sandbox${b.machines > 1 ? 'es' : ''}): ${list}. Multiple sandboxes are running. Kindly check with the admin.`
}

export function verdictFor(score: number): Report['verdict'] {
  return score >= 7 ? 'malicious' : score >= 4 ? 'suspicious' : 'clean'
}
