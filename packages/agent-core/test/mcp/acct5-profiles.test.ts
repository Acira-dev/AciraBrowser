// SPDX-License-Identifier: AGPL-3.0-only
// ACCT5 (second review A1/A2): an outside MCP app runs under the account of the profile that granted it access (its lease's profile), a model-proposed schedule under the proposing run's own profile;
// neither ever takes the profile that happens to be in front.
import { describe, expect, it, vi } from 'vitest'
import { McpGateway, type McpSession } from '../../src/mcp/gateway'
import { LeaseManager } from '../../src/mcp/lease'
import type { RuntimePort } from '../../src/mcp/ports'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { Scheduler } from '../../src/scheduler/scheduler'
import { createProposeScheduleTool } from '../../src/scheduler/tools'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { FAKE_TOOLS, memoryStore } from './helpers'

function gatewayRig(focused: string) {
  const clock = { t: 1_000_000, now() { return this.t } }
  const store = memoryStore()
  const leases = new LeaseManager({ store, emit: () => undefined, clock })
  const started: Array<{ profileId?: string }> = []
  let n = 0
  const runtime = {
    onEvent: () => () => undefined,
    startExternalRun: vi.fn(async (input: { profileId?: string }) => {
      started.push({ ...(input.profileId ? { profileId: input.profileId } : {}) })
      const ac = new AbortController()
      return { runId: `run_${++n}`, chatId: `chat_${n}`, signal: ac.signal, dispatch: async () => ({ ok: true }), updateLease: async () => undefined, end: async () => undefined }
    }),
  } as unknown as RuntimePort
  const host = {
    listProfiles: async () => [{ profileId: 'prof-a', name: 'A', isDefault: true }, { profileId: 'prof-b', name: 'B', isDefault: false }],
    activeProfileId: async () => focused,
  }
  const gw = new McpGateway({ runtime, leases, tools: () => FAKE_TOOLS, host: host as never, clock } as never)
  const session = (): McpSession => ({ id: 's1', pairingId: 'pair1', client: 'Some App', createdAt: 0, lastActivityAt: 0, stopped: false })
  const grant = (profileId: string) => {
    const p = leases.request({ pairingId: 'pair1', client: 'Some App', runId: 'run_1', chatId: 'chat_1', origins: ['https://example.com'], allowActions: false, profile: { profileId, label: 'A', name: 'P', home: true } })
    return leases.answer({ requestId: p.requestId, approve: true })!
  }
  return { gw: gw as unknown as { ensureRun(s: McpSession): Promise<{ runId: string }>; bindLease(s: McpSession, r: unknown, l: unknown): Promise<unknown> }, session, grant, started }
}

describe('ACCT5 A1: an outside MCP app runs under the profile that granted it access', () => {
  it('the run that hosts the first access card is the profile the card is shown in (the profile in front)', async () => {
    const r = gatewayRig('prof-b')
    await r.gw.ensureRun(r.session())
    expect(r.started).toEqual([{ profileId: 'prof-b' }])
  })

  it('a lease of profile A runs under A even while B is in front: a run that began under B is replaced, not scoped in place', async () => {
    const r = gatewayRig('prof-b')
    const s = r.session()
    const first = await r.gw.ensureRun(s)
    const lease = r.grant('prof-a')
    await r.gw.bindLease(s, first, lease)
    expect(r.started).toEqual([{ profileId: 'prof-b' }, { profileId: 'prof-a' }])
  })

  it('a lease already of the run\'s own profile is scoped in place (no second run)', async () => {
    const r = gatewayRig('prof-a')
    const s = r.session()
    const first = await r.gw.ensureRun(s)
    await r.gw.bindLease(s, first, r.grant('prof-a'))
    expect(r.started).toEqual([{ profileId: 'prof-a' }])
  })

  it('a lease that names no profile gets no profile: the run is refused plainly, never given the focused profile', async () => {
    const r = gatewayRig('prof-b')
    const s = r.session()
    const first = await r.gw.ensureRun(s)
    await r.gw.bindLease(s, first, r.grant(''))
    expect(r.started.at(-1)).toEqual({})
  })
})

describe('ACCT5 A2: a proposed schedule belongs to the proposing run\'s profile', () => {
  function rig() {
    const store = memoryStore()
    const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'r1', chatId: 'c1' }) as never })
    const sch = new Scheduler({ store, runtime: rt, clock: { now: () => 1_700_000_000_000 }, tz: fixedOffsetTz(0), skills: { get: () => undefined }, loginItem: { setLoginItem: () => undefined }, tickMs: 5 })
    const ctx = { runId: 'r', workerId: 'w', signal: new AbortController().signal, host: { activeProfileId: async () => 'prof-FRONT' } as never, canUseTab: () => true, claimTab() {} }
    const facts = { tool: 'propose_schedule', kind: 'meta' as const, effect: 'read' as const }
    const args = { title: 'Digest', prompt: 'Summarise my inbox', frequency: 'hourly' as const }
    return { sch, rt, ctx, facts, args }
  }
  it('takes the proposing run\'s profile, not the one in front', async () => {
    const r = rig()
    const tool = createProposeScheduleTool({ scheduler: r.sch, runtime: r.rt, profileId: () => 'prof-RUN' })
    expect((await tool.run(r.ctx as never, r.args, r.facts)).ok).toBe(true)
    expect(r.sch.pendingProposals().map((p) => p.profileId)).toEqual(['prof-RUN'])
  })
  it('a run whose profile is unknown proposes nothing (it never borrows the profile in front)', async () => {
    const r = rig()
    const tool = createProposeScheduleTool({ scheduler: r.sch, runtime: r.rt, profileId: () => '' })
    const out = await tool.run(r.ctx as never, r.args, r.facts)
    expect(out.ok).toBe(false)
    expect(r.sch.pendingProposals()).toHaveLength(0)
  })
})

// ACCT6: the answer to an access card is taken only from a window of the profile the card was shown in
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach } from 'vitest'
import { runInProfile } from '../../src/cloud/registry'
import { createPlatform, type Platform } from '../../src/mcp/platform'
import type { PathContext } from '../../src/mcp/config-writer'

const platforms: Platform[] = []
afterEach(async () => { for (const p of platforms.splice(0)) await p.dispose() })

describe('ACCT6: only a window of the card\'s profile answers an access card', () => {
  it('profile B answering A\'s card is refused (card stays pending); A\'s answer works', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'acira-acct6-'))
    const pathCtx: PathContext = { home, platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') } }
    const store = memoryStore()
    const rt = createLocalRuntime({ store, onStartRun: () => ({ runId: 'run_s', chatId: 'chat_s' }) })
    const platform = createPlatform({ store, runtime: rt, browserTools: () => FAKE_TOOLS, activeProfileId: () => 'prof-a', ports: [0], pathCtx })
    platforms.push(platform)
    await platform.start()
    const leases = (platform as unknown as { endpoint: { leases: LeaseManager } }).endpoint.leases
    const pending = leases.request({ pairingId: 'pair1', client: 'Some App', runId: 'r', chatId: 'c', origins: ['https://example.com'], allowActions: false, profile: { profileId: 'prof-a', label: 'A', name: 'A', home: true } })
    const answer = (profile: string | undefined) => {
      const call = () => platform.invoke('mcp.leaseAnswer', { pairingId: 'pair1', requestId: pending.requestId, approve: true }, { senderIsPanel: true }) as Promise<{ ok: boolean; code?: string }>
      return profile ? runInProfile(profile, call) : call()
    }
    expect(await answer('prof-b')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(await answer(undefined)).toMatchObject({ ok: false, code: 'forbidden' })
    expect(leases.pendingFor('pair1')).toBeDefined()
    expect(await answer('prof-a')).toMatchObject({ ok: true })
    expect(leases.pendingFor('pair1')).toBeUndefined()
  })
})
