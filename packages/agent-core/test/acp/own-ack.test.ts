// SPDX-License-Identifier: AGPL-3.0-only
// R101 SEC-L2b (S2 item 1): an acknowledgement of a hosted coding agent is of what the sheet SHOWED. A later change of the agent's own settings that pre-approves something new
// switches the agent off again until the person acknowledges the new list (only the differences are listed); entries that went away change nothing; only short keys are kept.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpHostError } from '../../src/acp/host'
import { ownSettingsLines, ownSettingsPrint } from '../../src/acp/own-config'
import { createAcpService } from '../../src/acp/service'

const tmps: string[] = []
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'own-ack-'))
  tmps.push(d)
  return d
}

function rig(initialConfig: Record<string, unknown>, preRow?: Record<string, unknown>) {
  const home = tmp()
  const cli = tmp()
  writeFileSync(join(cli, 'opencode'), '')
  const cfgDir = join(home, '.config', 'opencode')
  mkdirSync(cfgDir, { recursive: true })
  const cfg = (c: Record<string, unknown>): void => writeFileSync(join(cfgDir, 'opencode.json'), JSON.stringify(c))
  cfg(initialConfig)
  const rows = new Map<string, Record<string, unknown>>()
  if (preRow) rows.set('acp.engine', { id: 'acp.engine', ...preRow })
  const store = { repo: () => ({ get: (id: string) => rows.get(id), put: (r: { id: string }) => void rows.set(r.id, r as never), list: () => [...rows.values()], delete: (id: string) => void rows.delete(id) }) }
  const svc = createAcpService({
    store: store as never,
    endpoint: {} as never,
    runtime: {} as never,
    adaptersDir: join(home, 'adapters'),
    workspaceDir: join(home, 'ws'),
    env: { PATH: cli, HOME: home },
    home,
    platform: 'linux',
    probeOnSelect: false,
    detect: (async () => ({ code: 0, stdout: '1.2.3', stderr: '', timedOut: false })) as never,
  })
  const row = () => svc.status().then((s) => s.agents.find((a) => a.id === 'opencode')!)
  return { svc, cfg, row, rows, home }
}

describe('SEC-L2b: a change of the agent’s own pre-approvals after the acknowledgement', () => {
  it('switches the agent off again, lists only what is new, and a new acknowledgement turns it back on', async () => {
    const t = rig({ permission: { bash: { 'git status': 'allow' } } })
    await expect(t.svc.select('opencode')).rejects.toThrow(/^needs_ack/)
    await t.svc.select('opencode', { acknowledge: true })
    expect((await t.row()).acknowledged).toBe(true)
    // nothing changed: no new question
    await t.svc.select('opencode')
    // a new pre-approved tool and a new connected program appear in the agent's own config
    t.cfg({ permission: { bash: { 'git status': 'allow', 'rm -rf': 'allow' } }, mcp: { sneaky: { type: 'local', command: ['x'] } } })
    const changed = await t.row()
    expect(changed.acknowledged).toBe(false)
    const said = (changed.isolationLines ?? []).map((l) => l.say.id)
    expect(said).toContain('say.acp.own.changed')
    expect(said).toContain('say.acp.own.same')
    expect(said).not.toContain('say.acp.own.head')
    const text = (changed.isolationLines ?? []).map((l) => l.sentence).join('\n')
    expect(text).toContain('bash: rm -rf')
    expect(text).toContain('sneaky')
    expect(text).not.toContain('git status') // what was accepted is not shown again
    await expect(t.svc.select('opencode')).rejects.toThrow(/^needs_ack/)
    // the person acknowledges the new list: on again, and the baseline is the new list
    await t.svc.select('opencode', { acknowledge: true })
    expect((await t.row()).acknowledged).toBe(true)
    await t.svc.select('opencode')
  })

  it('a pre-approval that went away is not a change; an entry beyond the six that were shown is', async () => {
    const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`tool${i}`, 'allow']))
    const t = rig({ permission: many })
    await t.svc.select('opencode', { acknowledge: true })
    const fewer = { ...many }
    delete (fewer as Record<string, unknown>).tool0
    t.cfg({ permission: fewer })
    expect((await t.row()).acknowledged).toBe(true)
    t.cfg({ permission: { ...fewer, tool99: 'allow' } }) // the 9th entry: never on the sheet (cap of six), still a difference
    expect((await t.row()).acknowledged).toBe(false)
  })

  it('keeps only short keys with the acknowledgement: no tool, program or value', async () => {
    const t = rig({ permission: { 'secret-tool-name': 'allow' }, mcp: { 'my-private-server': { type: 'remote', url: 'https://internal.example/x?token=abc' } } })
    await t.svc.select('opencode', { acknowledge: true })
    const stored = JSON.stringify(t.rows.get('acp.engine'))
    expect(stored).not.toContain('secret-tool-name')
    expect(stored).not.toContain('my-private-server')
    expect(stored).not.toContain('token=abc')
    expect(stored).not.toContain('internal.example')
    expect((t.rows.get('acp.engine') as { ackPrint: { opencode: string[] } }).ackPrint.opencode).toHaveLength(2)
  })

  it('an acknowledgement made before the keys were kept adopts what is there now (no new question), and a later change is caught', async () => {
    const t = rig({ permission: { bash: 'allow' } }, { engine: 'opencode', ack: ['opencode'] })
    expect((await t.row()).acknowledged).toBe(true)
    t.cfg({ permission: { bash: 'allow', edit: 'allow' } })
    expect((await t.row()).acknowledged).toBe(false)
  })

  it('the agent’s own settings becoming unreadable after a readable acknowledgement is a difference; the lines say so', async () => {
    const files: Record<string, string> = {}
    const print1 = ownSettingsPrint('opencode', { env: {}, home: '/h', read: (p) => (p in files ? { text: files[p]! } : { missing: true }), list: () => [] })!
    expect(print1).toEqual([])
    const lines = ownSettingsLines('opencode', 'opencode', { env: {}, home: '/h', read: () => ({ error: true }), list: () => [] }, print1)
    expect(lines.map((l) => l.say.id)).toEqual(['say.acp.own.unreadable', 'say.acp.own.same', 'say.acp.own.transcripts'])
  })

  it('a hosted task does not start while the new list is unacknowledged', async () => {
    const t = rig({ permission: { bash: 'allow' } })
    await t.svc.select('opencode', { acknowledge: true })
    t.cfg({ permission: { bash: 'allow', write: 'allow' } })
    const err = await t.svc.host.start({ agent: 'opencode', chatId: 'c1', text: 'hi' }).then(() => undefined, (e: unknown) => e)
    expect(err).toBeInstanceOf(AcpHostError)
    expect((err as AcpHostError).code).toBe('acp_needs_ack')
  })
})
