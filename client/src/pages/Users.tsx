import { useEffect, useState, type FormEvent } from 'react'
import { api, type Role, type User, type UserChange } from '../api'
import { useSession } from '../auth'
import { TopBar } from '../components/Chrome'

const toQuota = (s: string) => (s.trim() === '' ? null : Number(s))

/** Admins add analysts, set roles and run quotas, disable accounts and reset passwords. */
export function UsersPage() {
  const me = useSession()!.me.user
  const [users, setUsers] = useState<User[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [form, setForm] = useState({ username: '', password: '', role: 'analyst' as Role, quota: '' })
  const [reset, setReset] = useState<{ id: number; password: string } | null>(null)

  const load = () => api.users().then(setUsers, (e) => setError(e instanceof Error ? e.message : String(e)))
  useEffect(() => { void load() }, [])

  async function run(what: () => Promise<void>, done: string) {
    setError(null)
    setNote(null)
    try { await what(); setNote(done) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    await load()
  }
  const change = (u: User, c: UserChange, done: string) => run(() => api.updateUser(u.id, c), done)

  function add(e: FormEvent) {
    e.preventDefault()
    void run(async () => {
      await api.addUser({ ...form, quota: toQuota(form.quota) })
      setForm({ username: '', password: '', role: 'analyst', quota: '' })
    }, `Added ${form.username}. Give them the password yourself.`)
  }

  return (
    <div className="page">
      <TopBar active="users" mode={api.mode} />
      <section className="runs users">
        <div className="eyebrow up">ADMIN</div>
        <h1 className="up d1">Analysts</h1>
        <form className="add up d2" onSubmit={add}>
          <label>Username<input required value={form.username} autoComplete="off" onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
          <label>Password (12+ characters)<input required type="password" minLength={12} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          <label>Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              <option value="analyst">Analyst · own runs</option>
              <option value="admin">Admin · everything</option>
            </select>
          </label>
          <label>Runs per 24 h<input type="number" min={0} max={1000} placeholder="no limit" value={form.quota} onChange={(e) => setForm({ ...form, quota: e.target.value })} /></label>
          <button className="btn accent" type="submit">Add</button>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
        {note && <p className="end-note m" role="status">{note}</p>}
        <div className="table up d3" role="table" aria-label="Accounts">
          <div className="tr th" role="row">
            <span role="columnheader">User</span><span role="columnheader">Role</span><span role="columnheader">Runs per 24 h</span>
            <span role="columnheader">Used</span><span role="columnheader" className="acts">Actions</span>
          </div>
          {users === null && !error && <div className="tr empty">Loading…</div>}
          {users?.map((u) => (
            <div key={u.id} className="tr" role="row">
              <span className={u.active ? '' : 'other'}>{u.username}{u.username === me && ' (you)'}{!u.active && ' · disabled'}</span>
              <span>
                <select aria-label={`Role of ${u.username}`} value={u.role} disabled={u.username === me} onChange={(e) => change(u, { role: e.target.value as Role }, `${u.username} is now ${e.target.value}.`)}>
                  <option value="analyst">Analyst</option>
                  <option value="admin">Admin</option>
                </select>
              </span>
              <span>
                {u.role === 'admin' ? <span className="mono">no limit</span> : (
                  <input key={u.quota ?? 'none'} type="number" min={0} max={1000} placeholder="no limit" aria-label={`Quota of ${u.username}`} defaultValue={u.quota ?? ''}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                    onBlur={(e) => { const q = toQuota(e.target.value); if (q !== u.quota) void change(u, { quota: q }, `Quota saved for ${u.username}.`) }} />
                )}
              </span>
              <span className="mono">{u.used}</span>
              <span className="acts">
                {u.username !== me && (reset?.id === u.id ? (
                  <form className="reset" onSubmit={(e) => { e.preventDefault(); void change(u, { password: reset.password }, `Password changed for ${u.username}.`); setReset(null) }}>
                    <input required autoFocus type="password" minLength={12} autoComplete="new-password" placeholder="new password" value={reset.password} onChange={(e) => setReset({ id: u.id, password: e.target.value })} />
                    <button className="btn" type="submit">Save</button>
                    <button className="btn" type="button" onClick={() => setReset(null)}>Cancel</button>
                  </form>
                ) : (
                  <>
                    <button className="btn" onClick={() => setReset({ id: u.id, password: '' })}>Reset password</button>
                    <button className={u.active ? 'btn danger' : 'btn'} onClick={() => change(u, { active: !u.active }, `${u.username} ${u.active ? 'disabled' : 'enabled'}.`)}>{u.active ? 'Disable' : 'Enable'}</button>
                  </>
                ))}
              </span>
            </div>
          ))}
        </div>
        <p className="m foot">A disabled account can't sign in, and its runs are kept. Admins see every run and can delete them.</p>
      </section>
    </div>
  )
}
