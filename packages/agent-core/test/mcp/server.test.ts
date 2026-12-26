// SPDX-License-Identifier: AGPL-3.0-only
// The governed path end to end with a real MCP client (SDK) against the real HTTP server:
// lease gating, approval hold + await, Stop, read-only leases, origin scope, rate limit.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { DispatchFn, ToolResult } from '../../src/contracts'
import { createLocalRuntime, type LocalRuntime } from '../../src/mcp/local-runtime'
import { McpEndpoint } from '../../src/mcp/server'
import { FAKE_TOOLS, memoryStore, until } from './helpers'

type Call = { tool: string; args: unknown; runId: string; workerId: string; signal: AbortSignal }

interface Rig {
  ep: McpEndpoint
  rt: LocalRuntime
  client: Client
  calls: Call[]
  pair: { id: string; token: string }
  store: ReturnType<typeof memoryStore>
  port: number
}

const rigs: Rig[] = []

async function setup(opts: { holdMs?: number; dispatch?: (c: Call) => Promise<ToolResult>; clientName?: string; pairLabel?: string; withoutUpdateLease?: boolean } = {}): Promise<Rig> {
  const store = memoryStore()
  const calls: Call[] = []
  const dispatch: DispatchFn = async (c) => {
    calls.push(c)
    if (opts.dispatch) return opts.dispatch(c)
    return { ok: true, delivery: 'done', data: { text: `ran ${c.tool}` } }
  }
  const rt = createLocalRuntime({ store, dispatch, withoutUpdateLease: opts.withoutUpdateLease })
  const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, ports: [0], holdMs: opts.holdMs ?? 150 })
  const port = await ep.start()
  const { pairing, token } = ep.pair(opts.pairLabel ?? 'Claude Code')
  const client = new Client({ name: opts.clientName ?? 'claude-code', version: '9.9.9' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  const rig = { ep, rt, client, calls, pair: { id: pairing.id, token }, store, port }
  rigs.push(rig)
  return rig
}

afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.client.close().catch(() => undefined)
    await r.ep.dispose()
  }
})

const runOf = async (rig: Rig) => (await until(() => [...rig.rt.runs.values()][0]))

const text = (r: any): string => (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? '').join('')
const parsed = (r: any): any => JSON.parse(text(r))

async function grant(rig: Rig, o: { origins?: string[]; allowActions?: boolean } = {}) {
  const p = await until(() => rig.ep.leases.listPending()[0])
  return rig.ep.leases.answer({ requestId: p.requestId, approve: true, origins: o.origins ?? ['https://example.com'], allowActions: o.allowActions ?? true, durationMs: 30 * 60_000 })
}

describe('tools/list', () => {
  it('publishes the browser tool names + acira_status + acira_await_approval, with JSON schemas', async () => {
    const rig = await setup()
    const { tools } = await rig.client.listTools()
    const names = tools.map((t) => t.name)
    for (const n of ['tabs', 'navigate', 'snapshot', 'read', 'act', 'acira_status', 'acira_await_approval']) expect(names).toContain(n)
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object')
      expect((t.inputSchema as any).$schema).toBeUndefined()
    }
    expect(rig.client.getInstructions()).toContain('lease')
    // listing needs no lease and starts no run
    expect(rig.rt.runs.size).toBe(0)
  })

  it('acira_status needs no lease and reports none', async () => {
    const rig = await setup()
    const r = parsed(await rig.client.callTool({ name: 'acira_status', arguments: {} }))
    expect(r.status).toBe('ok')
    expect(r.lease).toBeNull()
    expect(rig.calls).toHaveLength(0)
  })
})

describe('lease gating', () => {
  it('a call without a lease raises lease.requested, holds, then returns awaiting_lease; nothing is dispatched', async () => {
    const rig = await setup()
    const r = parsed(await rig.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://example.com/a' } }))
    expect(r.status).toBe('awaiting_lease')
    expect(rig.calls).toHaveLength(0)
    const ev = rig.rt.events.find((e) => e.type === 'lease.requested') as any
    expect(ev).toBeTruthy()
    expect(ev.client).toBe('Claude Code')
    expect(ev.origins).toEqual(['https://example.com'])
    expect(ev.pairingId).toBe(rig.pair.id)
    // the chat "External - Claude Code" exists to host the card, with no scope and no write power yet
    expect(rig.rt.runs.size).toBe(1)
    const host = [...rig.rt.runs.values()][0]!
    expect(host.input).toMatchObject({ title: 'External - Claude Code', origins: [], allowActions: false })
    expect(ev.runId).toBe(host.handle.runId)
    expect(ev.chatId).toBe(host.handle.chatId)
  })

  it('answering the card while the call is held lets the call through, bound to the external run', async () => {
    const rig = await setup({ holdMs: 3000 })
    const pending = rig.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://example.com/a' } })
    await grant(rig)
    const r = await pending
    expect(text(r)).toBe('ran navigate')
    expect(rig.calls).toHaveLength(1)
    const run = await runOf(rig)
    expect(run.input).toMatchObject({ title: 'External - Claude Code', posture: 'ask_first', allowActions: true, origins: ['https://example.com'], pairingId: rig.pair.id })
    expect(rig.rt.events.some((e) => e.type === 'external.session' && (e as any).state === 'started')).toBe(true)
    expect(rig.calls[0]!.runId).toBe(run.handle.runId)
    expect(rig.calls[0]!.workerId).toBe('root')
    expect(rig.calls[0]!.args).toEqual({ action: 'url', url: 'https://example.com/a' })
    // the lease is visible to the status tool
    const st = parsed(await rig.client.callTool({ name: 'acira_status', arguments: {} }))
    expect(st.lease.origins).toEqual(['https://example.com'])
    expect(st.lease.allowActions).toBe(true)
  })

  it('a denial gives no_active_lease and does not raise a second card', async () => {
    const rig = await setup({ holdMs: 3000 })
    const first = rig.client.callTool({ name: 'snapshot', arguments: {} })
    const p = await until(() => rig.ep.leases.listPending()[0])
    rig.ep.leases.answer({ requestId: p.requestId, approve: false })
    const r = await first
    expect(r.isError).toBe(true)
    expect(parsed(r).code).toBe('no_active_lease')
    const again = await rig.client.callTool({ name: 'snapshot', arguments: {} })
    expect(parsed(again).code).toBe('no_active_lease')
    expect(rig.rt.events.filter((e) => e.type === 'lease.requested')).toHaveLength(1)
    expect(rig.calls).toHaveLength(0)
  })

  it('read-only lease: write tools are blocked before the dispatcher; read tools pass', async () => {
    const rig = await setup({ holdMs: 3000 })
    const first = rig.client.callTool({ name: 'snapshot', arguments: {} })
    await grant(rig, { allowActions: false })
    await first
    const blocked = await rig.client.callTool({ name: 'act', arguments: { action: 'click' } })
    expect(blocked.isError).toBe(true)
    expect(parsed(blocked).code).toBe('blocked_by_policy')
    expect(rig.calls.map((c) => c.tool)).toEqual(['snapshot'])
    const ok = await rig.client.callTool({ name: 'read', arguments: {} })
    expect(text(ok)).toBe('ran read')
  })

  it('origin scope: a URL or tab outside the leased sites is blocked, inside is dispatched', async () => {
    const rig = await setup({ holdMs: 3000 })
    const first = rig.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://example.com/ok' } })
    await grant(rig, { origins: ['https://example.com', 'https://*.staging.test'] })
    await first
    const out = await rig.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'https://evil.example/' } })
    expect(parsed(out).code).toBe('blocked_by_policy')
    const loop = await rig.client.callTool({ name: 'navigate', arguments: { action: 'url', url: 'http://127.0.0.1:8080/admin' } })
    expect(parsed(loop).code).toBe('blocked_by_policy')
    expect(rig.calls).toHaveLength(1)
  })

  it('60 calls per minute per lease, then budget_exceeded', async () => {
    const rig = await setup({ holdMs: 3000 })
    const first = rig.client.callTool({ name: 'snapshot', arguments: {} })
    await grant(rig)
    await first // 1 call used
    for (let i = 0; i < 59; i++) expect((await rig.client.callTool({ name: 'snapshot', arguments: {} })).isError).toBeFalsy()
    const over = await rig.client.callTool({ name: 'snapshot', arguments: {} })
    expect(over.isError).toBe(true)
    expect(parsed(over).code).toBe('budget_exceeded')
    expect(rig.calls).toHaveLength(60)
  }, 20_000)

  it('an unknown tool never reaches the dispatcher', async () => {
    const rig = await setup()
    const r = await rig.client.callTool({ name: 'evaluate_js', arguments: { code: '1' } })
    expect(r.isError).toBe(true)
    expect(parsed(r).code).toBe('invalid_args')
    expect(rig.calls).toHaveLength(0)
    expect(rig.rt.runs.size).toBe(0)
  })
})

describe('approval hold + await', () => {
  it('a call still waiting after the hold returns awaiting_approval; acira_await_approval returns the final result', async () => {
    let release!: (r: ToolResult) => void
    const rig = await setup({ holdMs: 120, dispatch: () => new Promise<ToolResult>((res) => (release = res)) })
    const first = rig.client.callTool({ name: 'act', arguments: { action: 'click' } })
    // lease answers within the lease hold; the dispatch then waits for an approval the way R's dispatcher would
    await grant(rig)
    const run = await runOf(rig)
    await until(() => rig.calls.length === 1)
    rig.rt.publish({ type: 'approval.requested', runId: run.handle.runId, chatId: run.handle.chatId, approval: { id: 'appr_42' } as any })
    const held = parsed(await first)
    expect(held.status).toBe('awaiting_approval')
    expect(held.approvalId).toBe('appr_42')

    // still waiting after another hold window: same status again, the dispatch keeps running
    const again = parsed(await rig.client.callTool({ name: 'acira_await_approval', arguments: { approvalId: 'appr_42' } }))
    expect(again.status).toBe('awaiting_approval')
    expect(rig.calls).toHaveLength(1)

    // the user answers in Acira; the dispatcher finishes; the agent collects the real result
    rig.rt.publish({ type: 'approval.resolved', runId: run.handle.runId, chatId: run.handle.chatId, id: 'appr_42', choice: 'allow_once', via: 'panel' })
    release({ ok: true, delivery: 'done', data: { text: 'clicked' } })
    const done = await rig.client.callTool({ name: 'acira_await_approval', arguments: { approvalId: 'appr_42' } })
    expect(text(done)).toBe('clicked')
    // collected once
    const twice = await rig.client.callTool({ name: 'acira_await_approval', arguments: { approvalId: 'appr_42' } })
    expect(parsed(twice).code).toBe('invalid_args')
    expect(rig.calls).toHaveLength(1)
  })

  it('a denied approval comes back as denied_by_user from the await', async () => {
    let release!: (r: ToolResult) => void
    const rig = await setup({ holdMs: 100, dispatch: () => new Promise<ToolResult>((res) => (release = res)) })
    const first = rig.client.callTool({ name: 'act', arguments: {} })
    await grant(rig)
    const run = await runOf(rig)
    await until(() => rig.calls.length === 1)
    rig.rt.publish({ type: 'approval.requested', runId: run.handle.runId, chatId: run.handle.chatId, approval: { id: 'appr_7' } as any })
    expect(parsed(await first).status).toBe('awaiting_approval')
    release({ ok: false, delivery: 'not_sent', code: 'denied_by_user', message: 'The user said no.', retryable: false })
    const r = await rig.client.callTool({ name: 'acira_await_approval', arguments: { approvalId: 'appr_7' } })
    expect(r.isError).toBe(true)
    expect(parsed(r).code).toBe('denied_by_user')
  })

  it('a merely slow call (no approval) returns still_running with a wait id', async () => {
    let release!: (r: ToolResult) => void
    const rig = await setup({ holdMs: 100, dispatch: () => new Promise<ToolResult>((res) => (release = res)) })
    const first = rig.client.callTool({ name: 'read', arguments: {} })
    await grant(rig)
    const held = parsed(await first)
    expect(held.status).toBe('still_running')
    release({ ok: true, delivery: 'done', data: { text: 'late' } })
    const r = await rig.client.callTool({ name: 'acira_await_approval', arguments: { approvalId: held.waitId } })
    expect(text(r)).toBe('late')
  })

  it('another pairing cannot collect my pending call', async () => {
    let release!: (r: ToolResult) => void
    const rig = await setup({ holdMs: 100, dispatch: () => new Promise<ToolResult>((res) => (release = res)) })
    const first = rig.client.callTool({ name: 'read', arguments: {} })
    await grant(rig)
    const held = parsed(await first)
    const other = rig.ep.pair('Cursor')
    const c2 = new Client({ name: 'cursor', version: '1' })
    await c2.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${rig.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${other.token}` } } }))
    const r = await c2.callTool({ name: 'acira_await_approval', arguments: { approvalId: held.waitId } })
    expect(parsed(r).code).toBe('invalid_args')
    release({ ok: true, delivery: 'done', data: { text: 'x' } })
    await c2.close()
  })
})

describe('Stop', () => {
  it('Stop cancels the call in flight, later calls return cancelled, the lease ends', async () => {
    const rig = await setup({ holdMs: 3000, dispatch: (c) => new Promise<ToolResult>((res) => c.signal.addEventListener('abort', () => res({ ok: false, delivery: 'not_sent', code: 'cancelled', message: 'stopped', retryable: false }))) })
    const first = rig.client.callTool({ name: 'act', arguments: {} })
    await grant(rig)
    const run = await runOf(rig)
    await until(() => rig.calls.length === 1)
    rig.rt.stop(run.handle.runId)
    const r = await first
    expect(r.isError).toBe(true)
    expect(parsed(r).code).toBe('cancelled')

    const later = await rig.client.callTool({ name: 'snapshot', arguments: {} })
    expect(parsed(later).code).toBe('cancelled')
    expect(rig.calls).toHaveLength(1) // nothing dispatched after Stop
    const st = parsed(await rig.client.callTool({ name: 'acira_status', arguments: {} }))
    expect(st.lease).toBeNull()
    expect(st.stopped).toBe(true)
    expect(rig.rt.events.some((e) => e.type === 'external.session' && (e as any).state === 'ended')).toBe(true)
  })

  it('Stop while a call waits for approval: the held call collects as cancelled', async () => {
    const rig = await setup({ holdMs: 100, dispatch: () => new Promise<ToolResult>(() => undefined) }) // never settles by itself
    const first = rig.client.callTool({ name: 'act', arguments: {} })
    await grant(rig)
    const run = await runOf(rig)
    await until(() => rig.calls.length === 1)
    rig.rt.publish({ type: 'approval.requested', runId: run.handle.runId, chatId: run.handle.chatId, approval: { id: 'appr_9' } as any })
    expect(parsed(await first).status).toBe('awaiting_approval')
    rig.rt.stop(run.handle.runId)
    const r = await rig.client.callTool({ name: 'acira_await_approval', arguments: { approvalId: 'appr_9' } })
    expect(r.isError).toBe(true)
    expect(parsed(r).code).toBe('cancelled')
  })
})

describe('sessions', () => {
  it('terminating the MCP session (DELETE) ends the external run; the time-boxed lease stays until it expires', async () => {
    const rig = await setup({ holdMs: 3000 })
    const first = rig.client.callTool({ name: 'snapshot', arguments: {} })
    await grant(rig)
    await first
    expect(rig.ep.status().sessions).toHaveLength(1)
    await (rig.client.transport as StreamableHTTPClientTransport).terminateSession()
    await until(() => rig.ep.status().sessions.length === 0)
    const run = await runOf(rig)
    // RULED 13 Dec 2026 (the team): one task per grant: a reconnect under a live lease reuses its run. The session closing no longer ends the run while the lease is live; the run ends with the lease.
    await new Promise((r) => setTimeout(r, 50))
    expect(run.ended).toBeFalsy()
    expect(rig.ep.leases.listActive()).toHaveLength(1)
    rig.ep.leases.revoke(rig.ep.leases.listActive()[0]!.pairingId, 'revoked')
    await until(() => run.ended)
    expect(run.ended).toBe('ended')
    expect(rig.rt.events.some((e) => e.type === 'external.session' && (e as any).state === 'ended')).toBe(true)
  })

  it('a client that vanishes without DELETE is swept after 30 min of silence', async () => {
    let now = 1_000_000
    const store = memoryStore()
    const rt = createLocalRuntime({ store })
    const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, ports: [0], clock: { now: () => now } })
    const port = await ep.start()
    const { token } = ep.pair('Codex')
    const c = new Client({ name: 'codex', version: '1' })
    await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + port + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
    await c.listTools()
    expect(ep.status().sessions).toHaveLength(1)
    now += 29 * 60_000
    await ep.sweepIdle()
    expect(ep.status().sessions).toHaveLength(1)
    now += 2 * 60_000
    await ep.sweepIdle()
    expect(ep.status().sessions).toHaveLength(0)
    await c.close().catch(() => undefined)
    await ep.dispose()
  })

  it('revoking the pairing ends its sessions at once', async () => {
    const rig = await setup({ holdMs: 3000 })
    const first = rig.client.callTool({ name: 'snapshot', arguments: {} })
    await grant(rig)
    await first
    await rig.ep.revoke(rig.pair.id)
    expect(rig.ep.status().sessions).toHaveLength(0)
    expect(rig.ep.leases.listActive()).toHaveLength(0)
    await expect(rig.client.callTool({ name: 'snapshot', arguments: {} })).rejects.toBeTruthy()
  })

  it('an "Other" pairing is labelled with the MCP client name', async () => {
    const rig = await setup({ pairLabel: 'Other', clientName: 'my-agent', holdMs: 3000 })
    const first = rig.client.callTool({ name: 'snapshot', arguments: {} })
    await grant(rig)
    await first
    const run = await runOf(rig)
    expect(run.input?.title).toBe('External - my-agent')
  })

  it('a thrown dispatcher error becomes an internal error with unknown delivery, never a crash', async () => {
    const rig = await setup({ holdMs: 3000, dispatch: async () => { throw new Error('boom with secret sk-123') } })
    const first = rig.client.callTool({ name: 'act', arguments: {} })
    await grant(rig)
    const r = await first
    const body = parsed(r)
    expect(body.code).toBe('internal')
    expect(body.delivery).toBe('unknown')
    expect(text(r)).not.toContain('sk-123')
  })
})
