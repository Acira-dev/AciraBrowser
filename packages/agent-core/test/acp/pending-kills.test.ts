// SPDX-License-Identifier: AGPL-3.0-only
// SEC-R110 + SEC-R111: the record of what a hosted coding agent started (pid + creation time + parent + name), and what is done with it when the agent goes before its programs do, or when the
// browser goes down before a kill ended. Against a fake PowerShell that keeps a table of "processes": the scripts are the real ones, the table is the fake. The real processes are in
// proc-identity-real-win.test.ts and in the real-Electron rig (tests/agent-shell/kill-tree-real-r110.mjs).
//
// SEC-R111 (review): the hook reports a program's pid when it starts, its facts are read a fraction of a second later. A short-lived program can be gone by then with its number handed to a
// FOREIGN program; it must never be taken for ours, and never ended: the parent must be the agent's process, the creation time must fit the moment it was seen to start, the agent's process
// must itself fit its 'spawn' moment, and what is read back from the file is checked by the same rules.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PendingKills, SLACK_MS, vet, type PendingRecord } from '../../src/acp/pending-kills'
import type { ScriptRunner } from '../../src/acp/proc-identity'

interface Fake { created: number; ppid: number; name: string }

/** A table of live "processes". The runner answers the two scripts the way PowerShell would. */
function fakeShell(initial: Record<number, Fake> = {}, opts: { failKill?: number[]; cannotRun?: boolean } = {}) {
  const table = new Map<number, Fake>(Object.entries(initial).map(([k, v]) => [Number(k), v]))
  const scripts: string[] = []
  const run: ScriptRunner = async (script) => {
    scripts.push(script)
    if (opts.cannotRun) return undefined
    if (script.includes('foreach ($id in @(')) {
      const ids = (/foreach \(\$id in @\(([\d,]+)\)\)/.exec(script)?.[1] ?? '').split(',').map(Number)
      return ids.filter((id) => table.has(id)).map((id) => { const p = table.get(id)!; return `${id} ${p.created} ${p.ppid} ${p.name}` }).join('\r\n')
    }
    const flat = (/\$a = @\(([\d,]+)\)/.exec(script)?.[1] ?? '').split(',').map(Number)
    const names = [...(/\$n = @\(([^)]*)\)/.exec(script)?.[1] ?? '').matchAll(/'([^']*)'/g)].map((m) => m[1]!)
    const lines: string[] = []
    for (let j = 0; j < names.length; j++) {
      const pid = flat[3 * j]!
      const ms = flat[3 * j + 1]!
      const pp = flat[3 * j + 2]!
      const nm = names[j]!
      const p = table.get(pid)
      if (!p || p.created !== ms || (pp !== 0 && p.ppid !== pp) || (nm !== '' && p.name.toLowerCase() !== nm.toLowerCase())) lines.push(`${pid} gone`)
      else if (opts.failKill?.includes(pid)) lines.push(`${pid} failed`)
      else {
        table.delete(pid)
        lines.push(`${pid} ended`)
      }
    }
    return lines.join('\r\n')
  }
  return { table, scripts, run }
}

const ROOT_AT = 1_010 // the moment the agent's process was seen to start
const KID_AT = 1_150 // the moment the hook saw the program start
/** The agent's process (pid 100) and one program it started (pid 200), as the system would show them. */
const live = (): Record<number, Fake> => ({
  100: { created: 1_000, ppid: 1, name: 'electron.exe' },
  200: { created: 1_100, ppid: 100, name: 'node.exe' },
})

let dir: string
let file: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'acira-pk-')); file = join(dir, 'acp-pending-kills.json') })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const record = (): PendingRecord[] => (JSON.parse(readFileSync(file, 'utf8')) as { records: PendingRecord[] }).records
const start = (sh: ReturnType<typeof fakeShell>, f: string | undefined = file) => new PendingKills({ ...(f ? { file: f } : {}), platform: 'win32', run: sh.run })

describe('SEC-R110: the record of what an agent started', () => {
  it('writes pid, creation time, parent, name and the moment seen of the agent and each program it starts, and nothing else; clears them when the kill was confirmed', async () => {
    const sh = fakeShell(live())
    const t = start(sh).begin({ agent: 'codex', agentName: 'Codex CLI', runId: 'run_1', chatId: 'chat_1' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    await t.identified()
    const [saved] = record()
    expect(saved).toMatchObject({ agent: 'codex', runId: 'run_1', chatId: 'chat_1', root: { pid: 100, created: 1_000, name: 'electron.exe', at: ROOT_AT }, children: [{ pid: 200, created: 1_100, ppid: 100, name: 'node.exe', at: KID_AT }] })
    expect(Object.keys(saved!).sort()).toEqual(['agent', 'agentName', 'chatId', 'children', 'id', 'root', 'runId', 'startedAt'])
    expect(sh.scripts.length).toBe(1) // the root and its first program were identified by ONE script
    t.close()
    expect(record()).toEqual([])
  })

  it('a short-lived helper that ended before it could be identified is "gone", not "unverified"', async () => {
    const sh = fakeShell({ 100: live()[100]! })
    const t = start(sh).begin({ agent: 'claude', agentName: 'Claude Code' })
    t.root(100, ROOT_AT)
    t.child(300, KID_AT) // never in the table: it ended
    expect(await t.endChildren()).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(record()).toEqual([]) // nothing to worry about: the record is cleared
  })

  it('the agent was ended from outside: the program it had started is ended, by pid, creation time, parent and name, and the record is cleared', async () => {
    const sh = fakeShell(live())
    const t = start(sh).begin({ agent: 'codex', agentName: 'Codex CLI', runId: 'run_1' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    await t.identified()
    sh.table.delete(100) // the adapter's process is gone, its child is not
    expect(await t.endChildren()).toEqual({ ended: 1, failed: 0, unverified: 0 })
    expect(sh.table.has(200)).toBe(false)
    expect(record()).toEqual([])
  })

  it('a pid that is another program by the time it is ended is left alone (a different creation time, or the same time under another name)', async () => {
    const sh = fakeShell(live())
    const t = start(sh).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    await t.identified()
    sh.table.set(200, { created: 9_999, ppid: 100, name: 'node.exe' })
    expect(await t.endChildren()).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh.table.get(200)!.created).toBe(9_999)
    const sh2 = fakeShell(live())
    const t2 = start(sh2).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t2.root(100, ROOT_AT)
    t2.child(200, KID_AT)
    await t2.identified()
    sh2.table.set(200, { created: 1_100, ppid: 100, name: 'powershell.exe' }) // the very same number and time cannot be, but the name is checked as well
    expect(await t2.endChildren()).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh2.table.get(200)!.name).toBe('powershell.exe')
  })

  it('a program that could not be ended is counted and the record stays for the next start; one that was never identified is never touched', async () => {
    const sh = fakeShell(live(), { failKill: [200] })
    const t = start(sh).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    await t.identified()
    expect(await t.endChildren()).toEqual({ ended: 0, failed: 1, unverified: 0 })
    expect(record()).toHaveLength(1)
    const blind = fakeShell(live(), { cannotRun: true })
    const t2 = new PendingKills({ platform: 'win32', run: blind.run }).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t2.root(100, ROOT_AT)
    t2.child(200, KID_AT)
    expect(await t2.endChildren()).toEqual({ ended: 0, failed: 0, unverified: 1 })
    expect(blind.scripts.some((s) => s.includes('taskkill'))).toBe(false) // not identified: no kill script was even built
  })

  it('does nothing and writes nothing outside Windows', async () => {
    const sh = fakeShell(live())
    const t = new PendingKills({ file, platform: 'linux', run: sh.run }).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    expect(await t.endChildren()).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh.scripts).toEqual([])
    expect(() => readFileSync(file)).toThrow()
  })
})

describe('SEC-R111: a number handed out again is never taken for a program that was ours', () => {
  const ended = async (shell: ReturnType<typeof fakeShell>) => {
    const t = start(shell).begin({ agent: 'codex', agentName: 'Codex CLI', runId: 'run_1' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    return { t, outcome: await t.endChildren() }
  }

  it('the short-lived program is gone and its number now belongs to a foreign program created LATER than it was seen to start: not recorded, not ended', async () => {
    const sh = fakeShell({ ...live(), 200: { created: KID_AT + SLACK_MS + 1, ppid: 100, name: 'node.exe' } })
    const { outcome } = await ended(sh)
    expect(outcome).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh.table.has(200)).toBe(true)
    expect(sh.scripts.some((s) => s.includes('taskkill'))).toBe(false)
    expect(record()).toEqual([]) // the record held nothing worth keeping (the rejected program is "gone")
  })

  it('...a foreign program whose PARENT is not the agent\'s process, even when its creation time would fit', async () => {
    const sh = fakeShell({ ...live(), 200: { created: 1_120, ppid: 4242, name: 'git.exe' } })
    const { outcome } = await ended(sh)
    expect(outcome).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh.table.get(200)!.name).toBe('git.exe')
    expect(sh.scripts.some((s) => s.includes('taskkill'))).toBe(false)
  })

  it('...a foreign program created BEFORE the agent\'s process (an old process under a number that is reported)', async () => {
    const sh = fakeShell({ ...live(), 200: { created: 900, ppid: 100, name: 'node.exe' } })
    const { outcome } = await ended(sh)
    expect(outcome).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh.table.has(200)).toBe(true)
  })

  it('the slack is exactly 50 ms after the moment the program was seen to start, and no more', async () => {
    const edge = fakeShell({ ...live(), 200: { created: KID_AT + SLACK_MS, ppid: 100, name: 'node.exe' } })
    expect((await ended(edge)).outcome).toEqual({ ended: 1, failed: 0, unverified: 0 })
    const over = fakeShell({ ...live(), 200: { created: KID_AT + SLACK_MS + 1, ppid: 100, name: 'node.exe' } })
    expect((await ended(over)).outcome).toEqual({ ended: 0, failed: 0, unverified: 0 })
  })

  it('the agent\'s own process is accepted only when created no later than its spawn moment (+ 50 ms): otherwise the number is a foreign program\'s, and so is everything under it', async () => {
    const sh = fakeShell({ 100: { created: ROOT_AT + SLACK_MS + 1, ppid: 1, name: 'electron.exe' }, 200: { created: ROOT_AT + 100, ppid: 100, name: 'node.exe' } })
    const kills = start(sh)
    const t = kills.begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    expect(await t.endChildren()).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect([...sh.table.keys()].sort()).toEqual([100, 200])
    expect(sh.scripts.some((s) => s.includes('taskkill'))).toBe(false)
  })

  it('a name that cannot be put safely into a script is never recorded as ours', async () => {
    const sh = fakeShell({ 100: live()[100]!, 200: { created: 1_100, ppid: 100, name: "x'; Stop-Computer; '.exe" } })
    const { outcome } = await ended(sh)
    expect(outcome).toEqual({ ended: 0, failed: 0, unverified: 0 })
    expect(sh.scripts.some((s) => s.includes('taskkill'))).toBe(false)
  })

  it('a program started by an accepted program of the agent is accepted too (its parent is one of ours)', async () => {
    const sh = fakeShell({ ...live(), 300: { created: 1_200, ppid: 200, name: 'git.exe' } })
    const t = start(sh).begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(100, ROOT_AT)
    t.child(200, KID_AT)
    await t.identified()
    t.child(300, 1_260)
    expect(await t.endChildren()).toEqual({ ended: 2, failed: 0, unverified: 0 })
  })
})

describe('SEC-R110 / SEC-R111: what an earlier start left behind', () => {
  const written = (records: unknown[]) => writeFileSync(file, JSON.stringify({ v: 1, records }))
  const root = { pid: 10, created: 100, name: 'electron.exe', at: 105 }
  const kid = (o: Record<string, unknown> = {}) => ({ pid: 11, created: 110, ppid: 10, name: 'node.exe', at: 120, ...o })
  const rec = (children: unknown[], over: Record<string, unknown> = {}) => ({ id: 'a', agent: 'codex', agentName: 'Codex CLI', runId: 'run_a', startedAt: 1, root, children, ...over })

  it('a program that is STILL the recorded one is ended at the next start; a gone one and a reused number are left; the report says what was found', async () => {
    written([rec([kid(), kid({ pid: 12, created: 120, at: 125 })]), { id: 'b', agent: 'claude', agentName: 'Claude Code', runId: 'run_b', startedAt: 2, root: { pid: 20, created: 200, name: 'electron.exe', at: 205 }, children: [] }])
    const sh = fakeShell({ 11: { created: 110, ppid: 10, name: 'node.exe' }, 12: { created: 777, ppid: 10, name: 'node.exe' } /* reused */ })
    const pk = start(sh)
    expect(pk.leftovers()).toHaveLength(2)
    const found = await pk.recover()
    expect(found.map((f) => [f.record.id, f.outcome])).toEqual([
      ['a', { ended: 1, failed: 0, unverified: 0 }],
      ['b', { ended: 0, failed: 0, unverified: 0 }],
    ])
    expect(sh.table.has(11)).toBe(false)
    expect(sh.table.get(12)!.created).toBe(777)
    expect(record()).toEqual([]) // cleared: reported once, not at every start
    expect(await pk.recover()).toEqual([])
  })

  it('a process that was never identified (the browser went down in the first moments) is only reported, never ended', async () => {
    written([{ id: 'a', agent: 'codex', agentName: 'Codex CLI', runId: 'run_a', startedAt: 1, root: { pid: 10, at: 105 }, children: [{ pid: 11, at: 120 }] }])
    const sh = fakeShell({ 10: { created: 100, ppid: 1, name: 'electron.exe' }, 11: { created: 110, ppid: 10, name: 'node.exe' } })
    const found = await start(sh).recover()
    expect(found[0]!.outcome).toEqual({ ended: 0, failed: 0, unverified: 2 })
    expect([...sh.table.keys()].sort()).toEqual([10, 11])
    expect(sh.scripts.some((s) => s.includes('taskkill'))).toBe(false)
  })

  it('a forged or damaged record is dropped, never ended: no moment seen, a creation time after it, a creation time before the agent, a foreign parent, no name, an unsafe name, a root that does not fit', async () => {
    const live11 = { created: 110, ppid: 10, name: 'node.exe' }
    const cases: Array<[string, unknown]> = [
      ['child without a moment seen', rec([kid({ at: undefined })])],
      ['child created after the moment seen + slack', rec([kid({ created: 120 + SLACK_MS + 1 })])],
      ['child created before the agent', rec([kid({ created: 99 })])],
      ['child with a foreign parent', rec([kid({ ppid: 4242 })])],
      ['child without a parent', rec([kid({ ppid: undefined })])],
      ['child without a name', rec([kid({ name: undefined })])],
      ['child with an unsafe name', rec([kid({ name: "x'; Stop-Computer; '" })])],
      ['root created after its spawn moment + slack', rec([kid()], { root: { ...root, created: 105 + SLACK_MS + 1 } })],
      ['root without a spawn moment', rec([kid()], { root: { pid: 10, created: 100, name: 'electron.exe' } })],
      ['root without a name', rec([kid()], { root: { pid: 10, created: 100, at: 105 } })],
    ]
    for (const [label, entry] of cases) {
      written([entry])
      // a record whose agent process is fine would (rightly) end that process when it is still there: it is only present in the cases where the root itself is the forged part
      const withRoot = label.startsWith('root')
      const sh = fakeShell(withRoot ? { 10: { created: 100, ppid: 1, name: 'electron.exe' }, 11: live11 } : { 11: live11 })
      const found = await start(sh).recover()
      expect([...sh.table.keys()].sort(), label).toEqual(withRoot ? [10, 11] : [11]) // nothing was ended
      for (const f of found) expect(f.outcome.ended, label).toBe(0)
    }
  })

  it('a bad entry does not hold back a good one of the same record', async () => {
    written([rec([kid({ ppid: 4242 }), kid({ pid: 12, created: 120, at: 125 })])])
    const sh = fakeShell({ 11: { created: 110, ppid: 4242, name: 'node.exe' }, 12: { created: 120, ppid: 10, name: 'node.exe' } })
    const found = await start(sh).recover()
    expect(found[0]!.outcome).toEqual({ ended: 1, failed: 0, unverified: 0 })
    expect(sh.table.has(11)).toBe(true)
    expect(sh.table.has(12)).toBe(false)
  })

  it('records of THIS start are never looked at as leftovers, and a damaged or foreign file is ignored', async () => {
    writeFileSync(file, '{ not json')
    const sh = fakeShell(live())
    const pk = start(sh)
    expect(pk.leftovers()).toEqual([])
    const t = pk.begin({ agent: 'codex', agentName: 'Codex CLI' })
    t.root(100, ROOT_AT)
    await t.identified()
    expect(await pk.recover()).toEqual([])
    expect(sh.table.has(100)).toBe(true)
    writeFileSync(file, JSON.stringify({ v: 2, records: [{ id: 'x' }] }))
    expect(start(sh).leftovers()).toEqual([])
  })

  it('vet() keeps an entry that was never identified (it can only be reported) and drops one that fails, in order', () => {
    const v = vet({ id: 'a', agent: 'codex', agentName: 'x', startedAt: 1, root: { pid: 10, created: 100, name: 'electron.exe', at: 105 }, children: [{ pid: 11 }, { pid: 12, created: 110, ppid: 10, name: 'node.exe', at: 120 }, { pid: 13, created: 115, ppid: 12, name: 'git.exe', at: 125 }, { pid: 14, created: 115, ppid: 13, name: 'git.exe', at: 125 }] })
    expect(v.children.map((c) => c.pid)).toEqual([11, 12, 13, 14]) // 13's parent is the accepted 12, 14's the accepted 13
    const w = vet({ id: 'a', agent: 'codex', agentName: 'x', startedAt: 1, root: { pid: 10, created: 100, name: 'electron.exe', at: 105 }, children: [{ pid: 13, created: 115, ppid: 12, name: 'git.exe', at: 125 }, { pid: 12, created: 110, ppid: 10, name: 'node.exe', at: 120 }] })
    expect(w.children.map((c) => c.pid)).toEqual([12]) // 13 names a parent that is not accepted (yet): dropped
  })
})
