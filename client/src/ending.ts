import { api } from './api'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const TEXT: Record<string, string> = {
  stopping: 'Stopping the guest…',
  stopped: 'Guest stopped · reverting to the clean snapshot…',
  reverted: 'Ended · guest reverted to the clean snapshot',
}

/**
 * End a run and follow it until the guest is really down, telling the caller what is happening.
 * Throws with a readable message when Yama refuses or the stop fails.
 */
export async function endAndWatch(id: number, onUpdate: (text: string) => void): Promise<void> {
  if (!api.end) throw new Error('Ending runs needs the Yama backend.')
  onUpdate('Asking Yama to end the run…')
  await api.end(id)
  onUpdate(TEXT.stopping)
  const t0 = Date.now()
  for (;;) {
    await sleep(api.mode === 'cape' ? 2500 : 600)
    const [st, task] = await Promise.all([api.endState(id).catch(() => null), api.getTask(id).catch(() => null)])
    if (st?.state === 'error') throw new Error(st.message || `Yama could not end run ${id}.`)
    if (st?.state === 'reverted') { onUpdate(TEXT.reverted); return }
    if (st && TEXT[st.state]) onUpdate(TEXT[st.state])
    // No progress record (CAPE's own stop): done once CAPE no longer calls it running.
    if (!st && task && task.status !== 'running' && task.status !== 'pending') { onUpdate('Ended'); return }
    if (Date.now() - t0 > 180_000) throw new Error(`Run ${id} is taking long to stop. Yama keeps trying; check again in a minute.`)
  }
}
