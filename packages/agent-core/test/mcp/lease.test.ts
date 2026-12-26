// SPDX-License-Identifier: AGPL-3.0-only
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { LeaseError, LeaseManager, MAX_LEASE_MS, MIN_LEASE_MS } from '../../src/mcp/lease'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { normalizeOriginPattern, normalizeOriginPatterns, originAllowed } from '../../src/mcp/origins'
import { McpEndpoint } from '../../src/mcp/server'
import { FAKE_TOOLS, memoryStore, until } from './helpers'

describe('origin patterns', () => {
  it('normalizes exact origins and registrable-domain wildcards, rejects the rest', () => {
    expect(normalizeOriginPattern('HTTPS://Example.com/')).toBe('https://example.com')
    expect(normalizeOriginPattern('https://example.com:443')).toBe('https://example.com')
    expect(normalizeOriginPattern('http://localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeOriginPattern('https://*.example.com')).toBe('https://*.example.com')
    for (const bad of ['*', 'https://*', 'https://*.com', 'https://*.co.uk', 'https://*.localhost', 'ftp://x.test', 'https://exa mple.com', 'https://x.test:99999', 'https://*.127.0.0.1', '', 'javascript:alert(1)']) {
      expect(normalizeOriginPattern(bad), bad).toBeUndefined()
    }
    expect(normalizeOriginPatterns(['https://a.test', 'https://A.test/', '*', 'https://b.test'])).toEqual(['https://a.test', 'https://b.test'])
  })
  it('matches scheme, port and host; wildcards match subdomains only', () => {
    const pats = ['https://example.com', 'https://*.staging.test', 'http://localhost:3000']
    expect(originAllowed(pats, 'https://example.com')).toBe(true)
    expect(originAllowed(pats, 'http://example.com')).toBe(false)
    expect(originAllowed(pats, 'https://example.com:8443')).toBe(false)
    expect(originAllowed(pats, 'https://evil.example.com')).toBe(false)
    expect(originAllowed(pats, 'https://admin.staging.test')).toBe(true)
    expect(originAllowed(pats, 'https://staging.test')).toBe(false)
    expect(originAllowed(pats, 'https://notstaging.test')).toBe(false)
    expect(originAllowed(pats, 'http://localhost:3000')).toBe(true)
    expect(originAllowed(pats, 'http://localhost:3001')).toBe(false)
    expect(originAllowed([], 'https://example.com')).toBe(false)
  })
})

describe('LeaseManager', () => {
  const profile = { profileId: 'p1', label: 'A', name: 'Me', home: true }
  function mk() {
    const clock = { t: 1_000_000, now() { return this.t } }
    const store = memoryStore()
    const events: any[] = []
    const lm = new LeaseManager({ store, emit: (e) => void events.push(e), clock })
    const ended: Array<[string, string]> = []
    lm.onEnded((l, why) => void ended.push([l.id, why]))
    const req = (pairingId = 'pair1') => lm.request({ pairingId, client: 'Claude Code', runId: 'run1', chatId: 'chat1', origins: ['https://example.com'], allowActions: false, profile })
    return { clock, store, events, lm, ended, req }
  }

  it('clamps the duration to [1 min, 4 h] and defaults to 30 min; actions only when explicitly ticked', () => {
    const { lm, req, clock } = mk()
    let p = req()
    let lease = lm.answer({ requestId: p.requestId, approve: true, durationMs: 99 * 3600_000 })!
    expect(lease.expiresAt - clock.t).toBe(MAX_LEASE_MS)
    expect(lease.allowActions).toBe(false)
    expect(lease.callsPerMinute).toBe(60)
    p = req('pair2')
    lease = lm.answer({ requestId: p.requestId, approve: true, durationMs: 1, allowActions: true })!
    expect(lease.expiresAt - clock.t).toBe(MIN_LEASE_MS)
    expect(lease.allowActions).toBe(true)
    p = req('pair3')
    lease = lm.answer({ pairingId: 'pair3', approve: true })! // by pairingId, as the panel sends it
    expect(lease.expiresAt - clock.t).toBe(30 * 60_000)
  })

  it('needs at least one site; without one the card stays open', () => {
    const { lm, req } = mk()
    const p = req()
    expect(() => lm.answer({ requestId: p.requestId, approve: true, origins: ['*', 'nonsense'] })).toThrow(LeaseError)
    expect(lm.pendingFor('pair1')).toBeTruthy()
    expect(lm.active('pair1')).toBeUndefined()
  })

  it('one card per pairing; lease.requested carries the run that hosts it', () => {
    const { lm, req, events } = mk()
    const a = req()
    const b = req()
    expect(b.requestId).toBe(a.requestId)
    expect(events.filter((e) => e.type === 'lease.requested')).toHaveLength(1)
    expect(events[0]).toMatchObject({ runId: 'run1', chatId: 'chat1', pairingId: 'pair1', client: 'Claude Code', origins: ['https://example.com'] })
  })

  it('expires on time (listeners run, a later answer cannot revive it)', () => {
    const { lm, req, clock, ended } = mk()
    const p = req()
    const lease = lm.answer({ requestId: p.requestId, approve: true, durationMs: 5 * 60_000 })!
    expect(lm.active('pair1')?.id).toBe(lease.id)
    clock.t += 5 * 60_000 - 1
    expect(lm.active('pair1')).toBeDefined()
    clock.t += 2
    expect(lm.active('pair1')).toBeUndefined()
    expect(ended).toEqual([[lease.id, 'expired']])
    expect(() => lm.answer({ requestId: p.requestId, approve: true })).toThrow(LeaseError)
  })

  it('a new lease replaces the old one for the pairing; revoke ends it; rows are closed', () => {
    const { lm, req, ended, store, clock } = mk()
    const l1 = lm.answer({ requestId: req().requestId, approve: true })!
    const l2 = lm.answer({ requestId: req().requestId, approve: true })!
    expect(ended).toEqual([[l1.id, 'revoked']])
    expect(lm.active('pair1')?.id).toBe(l2.id)
    lm.revoke('pair1', 'stopped')
    expect(ended.at(-1)).toEqual([l2.id, 'stopped'])
    expect(lm.active('pair1')).toBeUndefined()
    const rows = store.repo<any>('mcp_leases').list()
    expect(rows.every((r) => r.expiresAt <= clock.t)).toBe(true)
  })

  it('leases never survive a restart', () => {
    const { lm, req, store, clock } = mk()
    lm.answer({ requestId: req().requestId, approve: true })
    expect(store.repo<any>('mcp_leases').list().some((r) => r.expiresAt > clock.t)).toBe(true)
    const lm2 = new LeaseManager({ store, emit: () => undefined, clock })
    expect(lm2.active('pair1')).toBeUndefined()
    expect(store.repo<any>('mcp_leases').list().every((r) => r.expiresAt <= clock.t)).toBe(true)
  })

  it('60 calls per minute, sliding', () => {
    const { lm, req, clock } = mk()
    const lease = lm.answer({ requestId: req().requestId, approve: true })!
    for (let i = 0; i < 60; i++) expect(lm.allowCall(lease)).toBe(true)
    expect(lm.allowCall(lease)).toBe(false)
    clock.t += 61_000
    expect(lm.allowCall(lease)).toBe(true)
  })
})

describe('lease lifecycle through the MCP endpoint', () => {
  const rigs: Array<{ client: Client; ep: McpEndpoint }> = []
  afterEach(async () => {
    for (const r of rigs.splice(0)) {
      await r.client.close().catch(() => undefined)
      await r.ep.dispose()
    }
  })
  const text = (r: any): string => (r.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('')

  async function rig(opts: { withoutUpdateLease?: boolean } = {}) {
    const clock = { t: 5_000_000, now() { return this.t } }
    const store = memoryStore()
    const calls: string[] = []
    const rt = createLocalRuntime({ store, withoutUpdateLease: opts.withoutUpdateLease, dispatch: async (c) => { calls.push(`${c.runId}:${c.tool}`); return { ok: true, delivery: 'done', data: { text: `ran ${c.tool}` } } } })
    const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, ports: [0], holdMs: 3000, clock })
    const port = await ep.start()
    const { token, pairing } = ep.pair('Claude Code')
    const client = new Client({ name: 'claude-code', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    rigs.push({ client, ep })
    return { clock, store, rt, ep, client, calls, pairing }
  }

  it('answering by pairingId (the panel\'s view) scopes the run in place; expiry ends it; the next call opens a new card in a new chat', async () => {
    const r = await rig()
    const first = r.client.callTool({ name: 'snapshot', arguments: {} })
    const pend = await until(() => r.ep.leases.listPending()[0])
    r.ep.leases.answer({ pairingId: pend.pairingId, approve: true, origins: ['https://example.com'], allowActions: false, durationMs: 10 * 60_000 })
    expect(text(await first)).toBe('ran snapshot')
    expect(r.rt.runs.size).toBe(1) // same chat hosted the card and did the work
    const run1 = [...r.rt.runs.values()][0]!
    expect(run1.input).toMatchObject({ origins: ['https://example.com'], allowActions: false })

    // the lease runs out
    r.clock.t += 11 * 60_000
    r.ep.leases.sweepExpired()
    await until(() => run1.ended)
    expect(r.rt.events.some((e) => e.type === 'notice' && (e as any).tpl === 'mcp.lease.expired' && e.runId === run1.handle.runId)).toBe(true)
    const again = r.client.callTool({ name: 'snapshot', arguments: {} })
    await until(() => r.ep.leases.listPending()[0])
    expect(r.rt.runs.size).toBe(2) // new card, new chat
    expect(r.calls).toHaveLength(1)
    const p2 = r.ep.leases.listPending()[0]!
    expect(p2.runId).not.toBe(run1.handle.runId)
    r.ep.leases.answer({ pairingId: p2.pairingId, approve: true, origins: ['https://example.com'] })
    expect(text(await again)).toBe('ran snapshot')
  })

  it('an R without updateLease: the run is replaced after the grant and the work happens in the second chat', async () => {
    const r = await rig({ withoutUpdateLease: true })
    const first = r.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://example.com/a' } })
    const pend = await until(() => r.ep.leases.listPending()[0])
    r.ep.leases.answer({ pairingId: pend.pairingId, approve: true, origins: ['https://example.com'], allowActions: true })
    expect(text(await first)).toBe('ran navigate')
    const runs = [...r.rt.runs.values()]
    expect(runs).toHaveLength(2)
    expect(runs[0]!.ended).toBe('ended')
    expect(runs[1]!.input).toMatchObject({ origins: ['https://example.com'], allowActions: true })
    expect(r.calls).toEqual([`${runs[1]!.handle.runId}:navigate`])
  })

  it('a denial ends the chat that hosted the card; repeated calls do not create more chats or cards', async () => {
    const r = await rig()
    const first = r.client.callTool({ name: 'snapshot', arguments: {} })
    const pend = await until(() => r.ep.leases.listPending()[0])
    r.ep.leases.answer({ pairingId: pend.pairingId, approve: false })
    expect(JSON.parse(text(await first)).code).toBe('no_active_lease')
    const run = [...r.rt.runs.values()][0]!
    await until(() => run.ended)
    for (let i = 0; i < 3; i++) expect(JSON.parse(text(await r.client.callTool({ name: 'read', arguments: {} }))).code).toBe('no_active_lease')
    expect(r.rt.runs.size).toBe(1)
    expect(r.rt.events.filter((e) => e.type === 'lease.requested')).toHaveLength(1)
    expect(r.calls).toHaveLength(0)
  })

  it('a rotated or revoked pairing loses its lease at once', async () => {
    const r = await rig()
    const first = r.client.callTool({ name: 'snapshot', arguments: {} })
    const pend = await until(() => r.ep.leases.listPending()[0])
    r.ep.leases.answer({ pairingId: pend.pairingId, approve: true, origins: ['https://example.com'] })
    await first
    expect(r.ep.leases.listActive()).toHaveLength(1)
    await r.ep.rotate(r.pairing.id)
    expect(r.ep.leases.listActive()).toHaveLength(0)
  })
})
