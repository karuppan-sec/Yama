import { invoke } from '@tauri-apps/api/core'

export type Facts = {
  os: string; version: string; pretty: string; arch: string; kernel: string; hostname: string
  virt: boolean; vendor: string; cpu_model: string; cpus: number; mem: number
  disks: Disk[]; vg_free: string; yama_data: boolean; client_ip: string; lan: string
  state: string[]; timezone: string
}
export type Disk = {
  name: string; path: string; size: number; type: string; fstype: string | null; label: string | null
  mountpoint: string | null; model: string | null; tran: string | null; by_id: string | null; children?: Disk[]
}
export type Report = { host_key: string; facts: Facts; sudo_ok: boolean; problems: string[]; warnings: string[] }

export type Options = {
  host: string; port: number; user: string; password: string; host_key: string
  iso_path: string; extra_keys: string[]; ssh_allowed_cidrs: string[]; ui_allowed_cidrs: string[]
  host_firewall: boolean; sudo_nopasswd: boolean; timezone: string; data_disk: string
  guests: number; tailscale: boolean; tailscale_authkey: string
  guest_username: string; guest_fullname: string; guest_timezone: string
  guest_utc_offset_minutes: number; guest_locale: string; acrobat: boolean
}

export type StepState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped'
export type Step = { id: string; title: string; state: StepState; detail: string }
export type Progress = {
  running: boolean; steps: Step[]; log: string[]; error: string | null
  result: { ui_url: string | null; admin_user: string; admin_password: string } | null
}

export type Status = {
  hostname: string; host: string; uptime_s: number; load: number[]; cpu_pct: number; cpus: number
  mem: { total: number; available: number }; temp_c: number | null
  disks: { path: string; total: number; used: number; free: number }[]
  services: Record<string, string>; vms: Record<string, string>
  tasks: Record<string, number> | null; tailscale: string | null; ui_url: string | null
  installed: { host: boolean; guest: boolean }; reboot_required: boolean
}
export type Saved = { host: string; port: number; user: string; host_key: string; host_ready: boolean; guests_ready: boolean; ui_url: string | null }

export const api = {
  preflight: (host: string, port: number, user: string, password: string) =>
    invoke<Report>('preflight', { host, port, user, password }),
  /** from: begin at this step (e.g. the one that failed); earlier steps are not run again. */
  installStart: (options: Options, from?: string) => invoke<void>('install_start', { options, from: from ?? null }),
  installProgress: () => invoke<Progress>('install_progress'),
  status: () => invoke<Status>('server_status'),
  /** Open the analyst UI (admin: CAPE's own page); trusts Yama's LAN certificate the first time. */
  launch: (admin = false) => invoke<void>('launch_ui', { admin }),
  adminPassword: () => invoke<string>('admin_password'),
  checkAccess: () => invoke<string>('check_access'),
  sshCommand: () => invoke<string>('ssh_command'),
  saved: () => invoke<Saved | null>('saved_server'),
  forget: () => invoke<void>('forget_server'),
  localKeys: () => invoke<string[]>('local_public_keys'),
  yamaKey: () => invoke<string>('yama_public_key'),
}

export const gb = (b: number) => `${(b / 2 ** 30).toFixed(b < 10 * 2 ** 30 ? 1 : 0)} GB`
export const errText = (e: unknown) => (typeof e === 'string' ? e : e instanceof Error ? e.message : JSON.stringify(e))
