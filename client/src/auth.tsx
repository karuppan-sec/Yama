import { createContext, useContext, useEffect, useRef } from 'react'
import type { Me } from './api'

export interface Session { me: Me; signOut: (reason?: string) => void }
export const SessionContext = createContext<Session | null>(null)
export const useSession = () => useContext(SessionContext)

/** Minutes without any input before Yama signs the analyst out. */
export const IDLE_MINUTES = 30

/**
 * Calls onIdle after `ms` without keyboard, mouse, touch or scroll input. Time spent driving the
 * live desktop counts as activity (focus is inside its frame, whose events this page can't see).
 */
export function useIdle(enabled: boolean, ms: number, onIdle: () => void) {
  const last = useRef(Date.now())
  const cb = useRef(onIdle)
  cb.current = onIdle
  useEffect(() => {
    if (!enabled) return
    last.current = Date.now()
    const bump = () => { last.current = Date.now() }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const
    events.forEach((e) => addEventListener(e, bump, { passive: true }))
    const t = setInterval(() => {
      if (document.activeElement?.tagName === 'IFRAME') bump()
      if (Date.now() - last.current > ms) cb.current()
    }, 15_000)
    return () => { events.forEach((e) => removeEventListener(e, bump)); clearInterval(t) }
  }, [enabled, ms])
}
