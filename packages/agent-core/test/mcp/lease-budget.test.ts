// SPDX-License-Identifier: AGPL-3.0-only
// Q-SEC2 (board security #7, 17 Nov): an external agent's call and time limits hold per LEASE. Before, every new MCP session under the same lease
// started its own run with a fresh budget (150 calls, 25 minutes), so reconnecting reset the caps; an `act` batch also took one slot of the per-minute
// rate however many steps it ran. Real MCP client (SDK) against the real HTTP server, with a controlled clock.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { DispatchFn } from '../../src/contracts'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { McpEndpoint } from '../../src/mcp/server'
import { MCP_LEASE_LIMITS } from '../../src/mcp/gateway'
import { RUNTIME_LIMITS } from '../../src/runtime/budget'
import { FAKE_TOOLS, memoryStore, until } from './helpers'

const text = (r: any): string => (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? '').join('')
const parsed = (r: any): any => JSON.parse(text(r))

const closers: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => undefined)
})

async function rig() {
  const clock = { t: 1_800_000_000_000 }
  const store = memoryStore()
  const calls: string[] = []
  const dispatch: DispatchFn = async (c) => {
    calls.push(c.tool)
    return { ok: true, delivery: 'done', data: { text: `ran ${c.tool}` } }
  }
  const rt = createLocalRuntime({ store, dispatch })
  const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, ports: [0], holdMs: 3000, clock: { now: () => clock.t } })
  const port = await ep.start()
  closers.push(() => ep.dispose())
  const { token } = ep.pair('Codex')
  const connect = async (name: string) => {
    const c = new Client({ name, version: '1' })
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    closers.push(() => c.close())
    return c
  }
  const grantFirst = async (c: Client) => {
    const first = c.callTool({ name: 'snapshot', arguments: {} })
    const p = await until(() => ep.leases.listPending()[0])
    ep.leases.answer({ requestId: p.requestId, approve: true, origins: ['https://example.com'], allowActions: true, durationMs: 4 * 60 * 60_000 })
    return first
  }
  /** n ordinary calls, keeping under the per-minute rate (the clock moves on a minute every 50 calls). */
  const callN = async (c: Client, n: number) => {
    const out: any[] = []
    for (let i = 0; i < n; i++) {
      if (i > 0 && i % 50 === 0) clock.t += 61_000
      out.push(await c.callTool({ name: 'snapshot', arguments: {} }))
    }
    clock.t += 61_000
    return out
  }
  return { ep, rt, clock, calls, connect, grantFirst, callN }
}

describe('MCP limits per lease, not per session', () => {
  it(`${MCP_LEASE_LIMITS.maxToolCalls} calls across reconnects, then budget_exceeded for every later session of that lease`, async () => {
    const r = await rig()
    const c1 = await r.connect('codex')
    expect((await r.grantFirst(c1)).isError).toBeFalsy() // call 1
    expect((await r.callN(c1, 79)).every((x) => !x.isError)).toBe(true) // 80
    await c1.close()
    const c2 = await r.connect('codex') // a reconnect: new session, SAME run, SAME lease
    expect((await r.callN(c2, 70)).every((x) => !x.isError)).toBe(true) // 150
    const over = await c2.callTool({ name: 'snapshot', arguments: {} })
    expect(over.isError).toBe(true)
    expect(parsed(over).code).toBe('budget_exceeded')
    expect(parsed(over).message).toContain('across all its sessions')
    await c2.close()
    const c3 = await r.connect('codex')
    r.clock.t += 61_000
    expect(parsed(await c3.callTool({ name: 'snapshot', arguments: {} })).code).toBe('budget_exceeded')
    expect(r.calls).toHaveLength(150)
    // RULED 13 Dec 2026 (the team): one task per grant: a reconnect under a live lease reuses its run (same run id); the budget is the lease's, so it is not reset by a reconnect
    expect([...r.rt.runs.values()].length).toBe(1)
  }, 60_000)

  it('the 25-minute limit runs from the lease\'s first call; a new session after it gets nothing', async () => {
    const r = await rig()
    const c1 = await r.connect('codex')
    await r.grantFirst(c1)
    await c1.close()
    r.clock.t += RUNTIME_LIMITS.maxWallMs + 1000
    const c2 = await r.connect('codex')
    const out = await c2.callTool({ name: 'snapshot', arguments: {} })
    expect(parsed(out).code).toBe('budget_exceeded')
    expect(parsed(out).message).toContain('minutes')
    expect(r.calls).toHaveLength(1)
  }, 30_000)

  it('every step of an act batch counts, against the lease total and the per-minute rate', async () => {
    const r = await rig()
    const c1 = await r.connect('codex')
    await r.grantFirst(c1) // 1 slot of the minute
    r.clock.t += 61_000
    const steps = Array.from({ length: 12 }, () => ({ kind: 'scroll' as const, direction: 'down' as const }))
    for (let i = 0; i < 5; i++) expect((await c1.callTool({ name: 'act', arguments: { steps } })).isError, `batch ${i}`).toBeFalsy() // 60 slots this minute
    const over = await c1.callTool({ name: 'act', arguments: { steps } })
    expect(parsed(over).code).toBe('budget_exceeded')
  }, 30_000)
})
