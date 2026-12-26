// SPDX-License-Identifier: AGPL-3.0-only
// VAULT1 (A + C): desktop/agent/vault-fill.cjs against the REAL passwords service and gate (a counting verifier) and a fake page.
//   (A) every fill says HOW it was verified: 'hello' (a fresh OS check was answered), 'two_step' (the username page's check was reused), 'test' (the unpackaged test gate), 'unknown' (not
//       observed for certain, never a guess). The bridge row sits in bridge-fill.test.ts.
//   (C) while the OS check is waited for, the shell reports it (`verifying`) and flashes the taskbar button (flashFrame only; never focus/show/moveTop), and both end with the wait; an
//       unanswered check and a cancelled one are told apart (own message and fixed code) and neither types anything.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakePage, loadVaultFill, makePasswords, makeTransport, SECRETS } from './fake-page'

const { createVaultFill } = loadVaultFill()
const PROFILE = 'profile-a'
const VERIFIER = process.platform === 'darwin' ? 'Touch ID or your Mac password' : process.platform === 'win32' ? 'Windows Hello' : 'Your system password'
const VERIFIER_MID = VERIFIER === 'Your system password' ? 'your system password' : VERIFIER
const VERIFIER_CODE = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'system'
const live = new AbortController().signal
const cleanups: Array<() => void> = []
const savedEnv = { gate: process.env.ACIRA_PASSWORDS_TEST_GATE, data: process.env.ACIRA_BROWSER_TEST_DATA }
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  for (const [key, value] of [['ACIRA_PASSWORDS_TEST_GATE', savedEnv.gate], ['ACIRA_BROWSER_TEST_DATA', savedEnv.data]] as const) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

function loginPage() {
  const page = new FakePage()
  page.add({ id: 1, type: 'email', ac: 'username' })
  page.add({ id: 2, type: 'password', ac: 'current-password' })
  return page
}

function fakeWindow() {
  return { flashFrame: vi.fn(), isDestroyed: () => false, focus: vi.fn(), show: vi.fn(), moveTop: vi.fn(), setAlwaysOnTop: vi.fn() }
}

async function setup(opts: { verify?: (reason: string) => Promise<any>; wrap?: (passwords: any) => any; packaged?: boolean; win?: ReturnType<typeof fakeWindow> } = {}) {
  const made = makePasswords({ verify: opts.verify })
  cleanups.push(made.cleanup)
  const { passwords } = made
  passwords.vault.unlock()
  const login = passwords.vault.save(PROFILE, { origin: 'http://login.localhost:3000', username: SECRETS.user, password: SECRETS.password })
  const revision = passwords.vault.itemMetadata(PROFILE, login.id).itemRef.revision as number
  await passwords.lock()
  made.calls.length = 0
  const page = loginPage()
  const transport = makeTransport(page)
  const tabInfo = () => ({ tabId: 't1', profileId: PROFILE, url: page.url })
  const host = { getTab: async () => tabInfo(), peekTab: () => tabInfo(), acquireCdp: async () => transport }
  const withheld: any[] = []
  const win = opts.win ?? fakeWindow()
  const vf = createVaultFill({
    passwords: opts.wrap ? opts.wrap(passwords) : passwords,
    host,
    getWindow: () => win,
    bridges: null,
    ...(opts.packaged === undefined ? {} : { packaged: opts.packaged }),
    hooks: { registerSecret: () => {}, markWithheld: (m: any) => withheld.push(m), siteScope: () => true },
  })
  const events: Array<[boolean, string]> = []
  const methods: string[] = []
  const notes = { verifying: (on: boolean, info: { verifier: string }) => events.push([on, info.verifier]), verified: (m: string) => methods.push(m) }
  const req = (parts: Array<'username' | 'password'>) => ({
    runId: 'run-1', tabId: 't1', profileId: PROFILE, itemId: login.id, revision,
    fields: parts.map((part) => ({ part, target: { ref: 'e1', role: 'textbox', name: '', backendNodeId: part === 'username' ? 1 : 2, isCredentialField: false, isPaymentField: false } })),
  })
  return { vf, page, win, calls: made.calls, events, methods, notes, withheld, req, passwords }
}

describe('(A) how the fill was verified', () => {
  it("a fresh OS check answered for this fill is 'hello' (and the wait was reported once: on, then off)", async () => {
    const s = await setup()
    const result = await s.vf.fill(s.req(['username', 'password']), live, s.notes)
    expect(result).toEqual({ ok: true, delivery: 'done', data: { filled: true } }) // the host's own result is unchanged: the code travels beside it
    expect(s.methods).toEqual(['hello'])
    expect(s.calls).toEqual(['vault-use'])
    expect(s.events).toEqual([[true, VERIFIER_CODE], [false, VERIFIER_CODE]])
  })

  it("the password page right after the username page reuses the check: 'two_step', no second prompt, no wait reported, no taskbar flash", async () => {
    const s = await setup()
    await s.vf.fill(s.req(['username']), live, s.notes)
    expect(s.methods).toEqual(['hello']) // the username page itself was a fresh check
    s.events.length = 0
    s.win.flashFrame.mockClear()
    const second = await s.vf.fill(s.req(['password']), live, s.notes)
    expect(second.ok).toBe(true)
    expect(s.methods).toEqual(['hello', 'two_step'])
    expect(s.calls).toHaveLength(1) // the gate was asked once for both pages
    expect(s.events).toEqual([])
    expect(s.win.flashFrame).not.toHaveBeenCalled()
    expect(s.page.fields.get(2)!.value).toBe(SECRETS.password)
  })

  it("a reuse that is NOT granted (another item / a spent grant) is a fresh check again: 'hello', never 'two_step'", async () => {
    const s = await setup()
    // the password step with no username step before it: reuse is not even asked for a grant that does not exist; the check is fresh
    await s.vf.fill(s.req(['password']), live, s.notes)
    expect(s.methods).toEqual(['hello'])
    // a grant is spent once: after the password step the next password-only fill is fresh again
    await s.vf.fill(s.req(['username']), live, s.notes)
    await s.vf.fill(s.req(['password']), live, s.notes)
    await s.vf.fill(s.req(['password']), live, s.notes)
    expect(s.methods).toEqual(['hello', 'hello', 'two_step', 'hello'])
    expect(s.calls).toHaveLength(3)
  })

  it("the test gate of an unpackaged test run is 'test'; with an unknown build it is 'unknown' (never 'hello'); an installed app ignores the switch", async () => {
    process.env.ACIRA_PASSWORDS_TEST_GATE = 'allow'
    process.env.ACIRA_BROWSER_TEST_DATA = 'C:/isolated-test-profile'
    const unpackaged = await setup({ packaged: false })
    await unpackaged.vf.fill(unpackaged.req(['password']), live, unpackaged.notes)
    expect(unpackaged.methods).toEqual(['test'])
    const unsure = await setup()
    await unsure.vf.fill(unsure.req(['password']), live, unsure.notes)
    expect(unsure.methods).toEqual(['unknown'])
    const installed = await setup({ packaged: true })
    await installed.vf.fill(installed.req(['password']), live, installed.notes)
    expect(installed.methods).toEqual(['hello'])
  })

  it("a service whose check cannot be observed (its calls to current() are not the usual two) is 'unknown', never a guess", async () => {
    const s = await setup({ wrap: (real) => new Proxy(real, { get: (target, key) => (key === 'withUnlockedItem' ? (...a: any[]) => target.withUnlockedItem(a[0], a[1], a[2], { ...a[3], current: () => true }, a[4]) : Reflect.get(target, key)) }) })
    const result = await s.vf.fill(s.req(['password']), live, s.notes)
    expect(result.ok).toBe(true)
    expect(s.methods).toEqual(['unknown'])
  })

  it('a fill that did not happen reports no method', async () => {
    const s = await setup({ verify: async () => ({ ok: false, code: 'cancelled', message: 'Canceled.' }) })
    await s.vf.fill(s.req(['password']), live, s.notes)
    expect(s.methods).toEqual([])
  })
})

describe('(C) the wait for the OS check is visible, and its end is plain', () => {
  const gated = () => {
    let release: (answer: any) => void = () => {}
    const answer = new Promise<any>((resolve) => { release = resolve })
    let asked = false
    return { verify: async () => { asked = true; return answer }, release: (a: any) => release(a), asked: () => asked }
  }

  it('reports the wait while the prompt is pending, flashes the window (flashFrame only) and stops both when it is answered', async () => {
    const gate = gated()
    const s = await setup({ verify: gate.verify })
    const filling = s.vf.fill(s.req(['username', 'password']), live, s.notes)
    await vi.waitFor(() => expect(gate.asked()).toBe(true))
    expect(s.events).toEqual([[true, VERIFIER_CODE]])
    expect(s.win.flashFrame.mock.calls).toEqual([[true]])
    expect(s.page.typed).toHaveLength(0) // nothing is typed while the person is being waited for
    gate.release({ ok: true, method: 'test' })
    expect((await filling).ok).toBe(true)
    expect(s.events).toEqual([[true, VERIFIER_CODE], [false, VERIFIER_CODE]])
    expect(s.win.flashFrame.mock.calls).toEqual([[true], [false]])
    expect(s.win.focus).not.toHaveBeenCalled()
    expect(s.win.show).not.toHaveBeenCalled()
    expect(s.win.moveTop).not.toHaveBeenCalled()
    expect(s.win.setAlwaysOnTop).not.toHaveBeenCalled()
  })

  it('an unanswered prompt says so in its own words and code, types nothing, and ends the status and the flash', async () => {
    const s = await setup({ verify: async () => ({ ok: false, code: 'timeout', message: 'That took too long. Try again.' }) })
    const result = await s.vf.fill(s.req(['username', 'password']), live, s.notes)
    expect(result).toEqual({ ok: false, delivery: 'not_sent', code: 'timeout', message: `${VERIFIER} was not answered in time. Nothing was filled.`, retryable: false, diagnostic: `os_verify:timeout:${VERIFIER_CODE}` })
    expect(s.page.fields.get(1)!.value).toBe('')
    expect(s.page.fields.get(2)!.value).toBe('')
    expect(s.page.typed).toHaveLength(0)
    expect(s.withheld).toHaveLength(0)
    expect(s.methods).toEqual([])
    expect(s.events).toEqual([[true, VERIFIER_CODE], [false, VERIFIER_CODE]])
    expect(s.win.flashFrame.mock.calls).toEqual([[true], [false]])
    expect(JSON.stringify(result)).not.toContain(SECRETS.password)
  })

  it('a cancelled prompt is told apart from an unanswered one, types nothing, and ends the status and the flash', async () => {
    const s = await setup({ verify: async () => ({ ok: false, code: 'cancelled', message: 'Canceled.' }) })
    const result = await s.vf.fill(s.req(['username', 'password']), live, s.notes)
    expect(result).toEqual({ ok: false, delivery: 'not_sent', code: 'denied_by_user', message: `You canceled ${VERIFIER_MID}. Nothing was filled.`, retryable: false, diagnostic: `os_verify:cancelled:${VERIFIER_CODE}` })
    expect((result as any).message).not.toBe(`${VERIFIER} was not answered in time. Nothing was filled.`)
    expect(s.page.typed).toHaveLength(0)
    expect(s.events).toEqual([[true, VERIFIER_CODE], [false, VERIFIER_CODE]])
    expect(s.win.flashFrame.mock.calls).toEqual([[true], [false]])
  })

  it('Stop while the prompt is up ends the status and the flash, and types nothing', async () => {
    const gate = gated()
    const s = await setup({ verify: gate.verify })
    const stop = new AbortController()
    const filling = s.vf.fill(s.req(['password']), stop.signal, s.notes)
    await vi.waitFor(() => expect(gate.asked()).toBe(true))
    stop.abort()
    gate.release({ ok: false, code: 'cancelled', message: 'Canceled.' })
    expect(await filling).toMatchObject({ ok: false, code: 'cancelled', delivery: 'not_sent' })
    expect(s.page.typed).toHaveLength(0)
    expect(s.events).toEqual([[true, VERIFIER_CODE], [false, VERIFIER_CODE]])
    expect(s.win.flashFrame.mock.calls).toEqual([[true], [false]])
  })

  it('a window that cannot flash, or a status hook that throws, never changes the fill', async () => {
    const plain = await setup({ win: { isDestroyed: () => false } as any })
    expect((await plain.vf.fill(plain.req(['password']), live, plain.notes)).ok).toBe(true)
    const s = await setup()
    const result = await s.vf.fill(s.req(['password']), live, { verifying: () => { throw new Error('boom') }, verified: () => { throw new Error('boom') } })
    expect(result.ok).toBe(true)
    expect(s.page.fields.get(2)!.value).toBe(SECRETS.password)
  })
})
