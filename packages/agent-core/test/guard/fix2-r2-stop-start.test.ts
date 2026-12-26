// SPDX-License-Identifier: AGPL-3.0-only
// FIX2 (R2): Stop ends a task start that is waiting for Acira's server at once (shadow too), nothing is left half open, the proof-of-work search stops with it, and a stopped task's end does not wait for the server.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuardNet } from '../../src/guard/net'
import type { GuardResponse, GuardTransport } from '../../src/guard/net'
import { solvePow } from '../../src/guard/net/register'
import { createStartCancels, StartCancelled } from '../../src/guard/task-cancel'
import { createTaskLifecycle, GuardTaskRefused } from '../../src/guard/task-lifecycle'

type Mode = 'shadow' | 'enforce'
function setup(mode: Mode, transport: (st: { sends: number; closed: number; connects: number }, installId: () => string) => Partial<GuardTransport>) {
  const st = { sends: 0, closed: 0, connects: 0 }
  let installId = ''
  const net = createGuardNet({
    endpoint: 'http://127.0.0.1:1', dir: mkdtempSync(join(tmpdir(), 'guard-r2-')), keys: null,
    transportFactory: () => ({
      async connect() { st.connects++ },
      async nonce() { return 'n-1' },
      async send() { st.sends++; return { ok: false, error: 'internal' } as unknown as GuardResponse },
      close() { st.closed++ },
      ...transport(st, () => installId),
    }) as GuardTransport,
  })
  installId = net.identity()!.installId
  const tasks = createTaskLifecycle({
    net, mode: () => mode,
    account: { signedIn: () => true, sessionRef: () => 'sess-1', refresh: async () => undefined },
   
    emit: () => undefined, stopRun: () => undefined, platform: 'win', appVersion: '1.0.0', runExists: () => false,
  })
  return { st, tasks, net }
}
const input = (runId: string) => ({ runId, principal: 'user', posture: 'ask_first', homeProfileId: 'p1' })
const hang = (): Promise<never> => new Promise<never>(() => {})
/** Settles within `ms` or says so. */
const within = async <T,>(p: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> => Promise.race([p.then((value) => ({ done: true as const, value }), (error) => ({ done: true as const, value: error as T })), new Promise<{ done: false }>((r) => setTimeout(() => r({ done: false }), ms))])

describe('R2: Stop ends a task start that waits for the server', () => {
  it('shadow: a hung server holds the start (connect never answers); Stop for that run ends the wait at once (it was up to ~30 s)', async () => {
    const { tasks } = setup('shadow', () => ({ connect: hang }))
    const p = tasks.begin(input('run_a'))
    expect((await within(p, 150)).done, 'still waiting for the server').toBe(false)
    tasks.cancel?.('run_a')
    expect((await within(p, 500)).done, 'ended at once by Stop').toBe(true)
  })
  it('enforce: Stop ends it with the refusal the caller already knows (`guard_unavailable`), never a hang', async () => {
    const { tasks } = setup('enforce', () => ({ connect: hang }))
    const p = tasks.begin(input('run_b'))
    tasks.cancel?.('run_b')
    const r = await within(p, 500)
    expect(r.done).toBe(true)
    if (r.done) expect(r.value).toBeInstanceOf(GuardTaskRefused)
    if (r.done) expect((r.value as unknown as GuardTaskRefused).code).toBe('guard_unavailable')
  })
  it('Stop all (no id) ends every start that is waiting; a Stop that came first ends the start at once too', async () => {
    const { tasks } = setup('shadow', () => ({ connect: hang }))
    const a = tasks.begin(input('run_c')), b = tasks.begin(input('run_d'))
    expect((await within(Promise.race([a, b]), 100)).done).toBe(false)
    tasks.cancel?.()
    expect((await within(Promise.all([a, b]), 500)).done).toBe(true)
    tasks.cancel?.('run_e')
    expect((await within(tasks.begin(input('run_e')), 500)).done).toBe(true)
  })
  it('the proof-of-work search stops with Stop: it does not run on, the connection closes, nothing is sent', async () => {
    let nonce = ''
    const { st, tasks } = setup('shadow', (_st, installId) => ({
      async nonceInfo() {
        for (let i = 0; i < 300 && !nonce; i++) { const n = `nonce-${i}`; if (solvePow(n, installId(), 16) > 20_000) nonce = n }
        return { nonce, powDifficulty: 16 }
      },
    }))
    const p = tasks.begin(input('run_f'))
    setTimeout(() => tasks.cancel?.('run_f'), 0)
    expect((await within(p, 500)).done).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(st.sends, 'the register call was never sent').toBe(0)
    expect(st.closed).toBeGreaterThanOrEqual(1)
  })
  it('the end of a stopped task does not wait for the server, and nothing is remembered afterwards', async () => {
    const { tasks } = setup('shadow', () => ({ connect: hang }))
    tasks.cancel?.('run_g')
    expect((await within(tasks.end('run_g', { state: 'stopped' }), 200)).done).toBe(true)
    expect(tasks.receiptOf('run_g')).toBeUndefined()
  })
})

describe('R2: the book of cancelled starts', () => {
  it('race: a wait ends on cancel, a finished one is not touched, the set stays bounded and forgets', async () => {
    const c = createStartCancels()
    const never = new Promise<number>(() => {})
    const w = c.race('r1', never)
    c.cancel('r1')
    await expect(w).rejects.toBeInstanceOf(StartCancelled)
    expect(c.isCancelled('r1')).toBe(true)
    await expect(c.race('r1', Promise.resolve(1))).rejects.toBeInstanceOf(StartCancelled)
    c.forget('r1')
    await expect(c.race('r1', Promise.resolve(7))).resolves.toBe(7)
    for (let i = 0; i < 400; i++) c.cancel(`x${i}`)
    expect(c.isCancelled('x0')).toBe(false) // the oldest were dropped: bounded
    expect(c.isCancelled('x399')).toBe(true)
  })
})
