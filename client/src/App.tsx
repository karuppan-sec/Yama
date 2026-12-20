import { useCallback, useEffect, useState } from 'react'
import { api, type Me } from './api'
import { IDLE_MINUTES, SessionContext, useIdle } from './auth'
import { AnalysisPage } from './pages/Analysis'
import { LoginPage } from './pages/Login'
import { RunsPage } from './pages/Runs'
import { SubmitPage } from './pages/Submit'
import { UsersPage } from './pages/Users'
import { GuestsPage } from './pages/Guests'

function useHash() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const on = () => setHash(location.hash)
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return hash
}

export function App() {
  const hash = useHash()
  // undefined: still asking Yama who this is; null: not signed in
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    api.me().then(setMe, (e) => { setNotice(e instanceof Error ? e.message : String(e)); setMe(null) })
  }, [])

  const signOut = useCallback((reason?: string) => {
    void api.logout()
    setNotice(reason ?? null)
    setMe(null)
  }, [])

  // Any API call that finds the session gone sends the analyst back to the login page.
  useEffect(() => {
    const on = () => { setNotice('Your session has ended. Log in again.'); setMe(null) }
    addEventListener('yama:signed-out', on)
    return () => removeEventListener('yama:signed-out', on)
  }, [])

  // The server ends sessions too (8 h cap, browser closed, password changed): check now and then.
  useEffect(() => {
    if (!me) return
    const t = setInterval(() => {
      api.me().then((m) => { if (!m) { setNotice('Your session has ended. Log in again.'); setMe(null) } }, () => undefined)
    }, 5 * 60_000)
    return () => clearInterval(t)
  }, [me])

  useIdle(!!me, IDLE_MINUTES * 60_000, () => signOut(`Signed out after ${IDLE_MINUTES} minutes without activity.`))

  if (me === undefined) return <div className="page boot" aria-busy="true" />
  if (!me) return <LoginPage notice={notice} onIn={(m) => { setNotice(null); setMe(m) }} />

  let page
  const m = hash.match(/^#\/analysis\/(\w+)/)
  if (m) {
    let last = 187
    try { last = Number(sessionStorage.getItem('yama:last') || 187) } catch { /* storage may be unavailable */ }
    const id = m[1] === 'last' ? last : Number(m[1])
    page = <AnalysisPage key={id} id={id} />
  } else if (hash.startsWith('#/users') && me.admin) {
    page = <UsersPage />
  } else if (hash.startsWith('#/guests') && me.admin) {
    page = <GuestsPage />
  } else if (hash.startsWith('#/runs')) {
    page = <RunsPage />
  } else {
    page = <SubmitPage />
  }
  return <SessionContext.Provider value={{ me, signOut }}>{page}</SessionContext.Provider>
}
