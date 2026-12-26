// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-ACP: the access card for an OUTSIDE app (Claude Code / Codex / Cursor running in a terminal and connected over MCP) keeps the lease model, and gets
//  - an option "any site it asks for, ask me each time" (no site has to be typed to be able to allow);
//  - a one-site question when such an agent asks for a site outside the lease (a yes adds that site in place, a no is remembered for a minute);
// while a person's OWN coding agent chosen in the chat has no lease at all (see test/acp/host.test.ts).
import { describe, expect, it } from 'vitest'
import { DENIAL_COOLDOWN_MS, LeaseError, LeaseManager } from '../../src/mcp/lease'
import { originAllowed } from '../../src/mcp/origins'
import { memoryStore } from './helpers'

const profile = { profileId: 'p1', label: 'A', name: 'Me', home: true }
function mk() {
  const clock = { t: 1_000_000, now() { return this.t } }
  const events: Array<Record<string, any>> = []
  const lm = new LeaseManager({ store: memoryStore(), emit: (e) => void events.push(e), clock })
  const ended: string[] = []
  lm.onEnded((l, why) => void ended.push(`${l.id}:${why}`))
  const card = (origins: string[] = []) => lm.request({ pairingId: 'pair1', client: 'Claude Code', runId: 'run1', chatId: 'chat1', origins, allowActions: false, profile })
  return { clock, events, lm, ended, card }
}

describe('an outside app\'s access card: any site it asks for, ask me each time', () => {
  it('can be allowed with no site typed when "any site" is chosen; without either it stays open (and says why)', () => {
    const { lm, card } = mk()
    card([])
    expect(() => lm.answer({ pairingId: 'pair1', approve: true, origins: [] })).toThrow(LeaseError)
    expect(lm.pendingFor('pair1')).toBeTruthy() // the card is still open
    const lease = lm.answer({ pairingId: 'pair1', approve: true, origins: [], anySite: true })!
    expect(lease).toMatchObject({ origins: [], askPerSite: true, allowActions: false })
    expect(lm.active('pair1')).toBe(lease)
  })

  it('a prefilled site AND "any other site, ask me" work together; a plain card does not get the flag', () => {
    const a = mk()
    a.card(['https://example.com'])
    const l1 = a.lm.answer({ pairingId: 'pair1', approve: true, origins: ['https://example.com'], anySite: true })!
    expect(l1).toMatchObject({ origins: ['https://example.com'], askPerSite: true })
    const b = mk()
    b.card(['https://example.com'])
    const l2 = b.lm.answer({ pairingId: 'pair1', approve: true, origins: ['https://example.com'] })!
    expect(l2.askPerSite).toBeUndefined()
    expect(b.lm.requestSite('pair1', { runId: 'run1', chatId: 'chat1' }, 'https://other.test')).toBeUndefined() // a plain lease never asks: a site outside it is refused by the gate
  })
})

describe('a one-site question under an "ask me each time" lease', () => {
  function withLease() {
    const m = mk()
    m.card(['https://example.com'])
    const lease = m.lm.answer({ pairingId: 'pair1', approve: true, origins: ['https://example.com'], allowActions: true, durationMs: 10 * 60_000, anySite: true })!
    return { ...m, lease }
  }
  const at = { runId: 'run1', chatId: 'chat1' }

  it('raises ONE card for that site (shown in the chat as the same lease card event, with the site), once while it is open', () => {
    const { lm, events } = withLease()
    const p = lm.requestSite('pair1', at, 'https://shop.test')!
    expect(p).toMatchObject({ askSite: 'https://shop.test', origins: ['https://shop.test'], allowActions: true, upgrade: true })
    expect(events.at(-1)).toMatchObject({ type: 'lease.requested', askSite: 'https://shop.test', pairingId: 'pair1' })
    expect(lm.requestSite('pair1', at, 'https://shop.test')).toBe(p) // the same question is not asked twice
    expect(lm.requestSite('pair1', at, 'https://another.test')).toBeUndefined() // one question at a time: the second waits for the first
  })

  it('a yes adds the site IN PLACE: same actions, same end time, the other sites stay, the running task is not ended', () => {
    const { lm, clock, lease, ended } = withLease()
    clock.t += 3 * 60_000
    lm.requestSite('pair1', at, 'https://shop.test')
    // nothing on the small card is editable: whatever the panel sends, the site asked about is what is added
    const next = lm.answer({ pairingId: 'pair1', approve: true, origins: ['https://evil.test'], allowActions: false, durationMs: 4 * 3600_000 })!
    expect(next.id).not.toBe(lease.id)
    expect(next.origins).toEqual(['https://example.com', 'https://shop.test'])
    expect(next.allowActions).toBe(true) // what the person granted before, not what a client of the answer claims
    expect(next.expiresAt).toBe(lease.expiresAt) // the end time is the original one
    expect(next.askPerSite).toBe(true)
    expect(originAllowed(next.origins, 'https://evil.test')).toBe(false)
    expect(ended).toEqual([]) // an in-place replacement: no end listener fires
    expect(lm.pendingFor('pair1')).toBeUndefined()
  })

  it('a no leaves the lease alone, and that site is not asked about again for a minute (others still are)', () => {
    const { lm, clock, lease } = withLease()
    lm.requestSite('pair1', at, 'https://shop.test')
    expect(lm.answer({ pairingId: 'pair1', approve: false })).toBeUndefined()
    expect(lm.active('pair1')).toBe(lease)
    expect(lm.requestSite('pair1', at, 'https://shop.test')).toBeUndefined()
    expect(lm.requestSite('pair1', at, 'https://other.test')).toBeTruthy()
    lm.answer({ pairingId: 'pair1', approve: false })
    clock.t += DENIAL_COOLDOWN_MS + 1
    expect(lm.requestSite('pair1', at, 'https://shop.test')).toBeTruthy()
  })

  it('Stop / revoke closes the lease and any open site question', () => {
    const { lm } = withLease()
    lm.requestSite('pair1', at, 'https://shop.test')
    lm.revoke('pair1', 'stopped')
    expect(lm.pendingFor('pair1')).toBeUndefined()
    expect(lm.active('pair1')).toBeUndefined()
    expect(lm.requestSite('pair1', at, 'https://shop.test')).toBeUndefined()
  })
})

// ---- through the MCP endpoint (an outside app really connected) --------------------------------------------------------------------------------------
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { McpEndpoint } from '../../src/mcp/server'
import { FAKE_TOOLS, until } from './helpers'

describe('an outside app with an "ask me each time" lease, through the endpoint', () => {
  const rigs: Array<{ client: Client; ep: McpEndpoint }> = []
  afterEach(async () => {
    for (const r of rigs.splice(0)) {
      await r.client.close().catch(() => undefined)
      await r.ep.dispose()
    }
  })
  const text = (r: any): string => (r.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('')

  async function rig() {
    const store = memoryStore()
    const calls: string[] = []
    const rt = createLocalRuntime({ store, dispatch: async (c) => { calls.push(`${c.tool}:${JSON.stringify(c.args)}`); return { ok: true, delivery: 'done', data: { text: `ran ${c.tool}` } } } })
    const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, ports: [0], holdMs: 2000 })
    const port = await ep.start()
    const { token } = ep.pair('Claude Code')
    const client = new Client({ name: 'claude-code', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    rigs.push({ client, ep })
    return { ep, client, calls }
  }

  it('the first card is prefilled with the site the agent asked for; "any other site, ask me" lets it ask for more; each new site is one small question', async () => {
    const r = await rig()
    const first = r.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://example.com/a' } })
    const pend = await until(() => r.ep.leases.listPending()[0])
    expect(pend.origins).toEqual(['https://example.com']) // the site comes from what the agent asked for, not from a blank field
    r.ep.leases.answer({ pairingId: pend.pairingId, approve: true, origins: ['https://example.com'], anySite: true })
    expect(text(await first)).toBe('ran navigate')

    // a site it was never given: a small question, the call waits for the answer, and goes on after a yes
    const second = r.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://shop.test/cart' } })
    const q = await until(() => r.ep.leases.listPending()[0])
    expect(q.askSite).toBe('https://shop.test')
    expect(r.calls).toHaveLength(1) // nothing ran yet
    r.ep.leases.answer({ pairingId: q.pairingId, approve: true })
    expect(text(await second)).toBe('ran navigate')
    expect(r.ep.leases.active(q.pairingId)!.origins).toEqual(['https://example.com', 'https://shop.test'])

    // a third site, answered no: the call is refused with a plain reason and nothing ran
    const third = r.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://other.test/' } })
    const q2 = await until(() => r.ep.leases.listPending()[0])
    r.ep.leases.answer({ pairingId: q2.pairingId, approve: false })
    const refused = JSON.parse(text(await third))
    expect(refused).toMatchObject({ code: 'blocked_by_policy' })
    expect(r.calls).toHaveLength(2)
  })

  it('a plain lease still refuses a site outside it, with no question (only an "ask me each time" lease asks)', async () => {
    const r = await rig()
    const first = r.client.callTool({ name: 'snapshot', arguments: {} })
    const pend = await until(() => r.ep.leases.listPending()[0])
    r.ep.leases.answer({ pairingId: pend.pairingId, approve: true, origins: ['https://example.com'] })
    await first
    const out = JSON.parse(text(await r.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://shop.test/' } })))
    expect(out).toMatchObject({ code: 'blocked_by_policy' })
    expect(r.ep.leases.listPending()).toHaveLength(0)
  })
})
