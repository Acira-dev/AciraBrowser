// SPDX-License-Identifier: AGPL-3.0-only
// ACP efficiency: a looking-only tool (snapshot, diff, screenshot, read, grep) that gives the SAME answer three times in a row gets a short note of Acira's own, in a separate block, saying what to do
// instead (a hosted Claude Code once took 56 identical snapshots of one page until the step budget was gone). Nothing is blocked; a different answer, a different call or an acting call starts again.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { McpEndpoint } from '../../src/mcp/server'
import { FAKE_TOOLS, memoryStore } from './helpers'

const rigs: Array<{ client: Client; ep: McpEndpoint }> = []
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.client.close().catch(() => undefined)
    await r.ep.dispose()
  }
})
const blocks = (r: any): string[] => (r.content as Array<{ text?: string }>).map((c) => c.text ?? '')

async function rig(answer: (tool: string, n: number) => string) {
  const store = memoryStore()
  const seen = new Map<string, number>()
  const rt = createLocalRuntime({
    store,
    dispatch: async (c) => {
      const n = (seen.get(c.tool) ?? 0) + 1
      seen.set(c.tool, n)
      return { ok: true, delivery: 'done', data: { text: answer(c.tool, n) } }
    },
  })
  const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, ports: [0], holdMs: 3000 })
  const port = await ep.start()
  const { token } = ep.pair('Claude Code')
  const client = new Client({ name: 'claude-code', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  rigs.push({ client, ep })
  // the lease card of the first call, answered like the person would (a read-only lease for the site)
  const first = client.callTool({ name: 'snapshot', arguments: {} })
  const pend = await new Promise<ReturnType<typeof ep.leases.listPending>[number]>((resolve, reject) => {
    const t0 = Date.now()
    const tick = (): void => {
      const p = ep.leases.listPending()[0]
      if (p) return resolve(p)
      if (Date.now() - t0 > 3000) return reject(new Error('no lease card'))
      setTimeout(tick, 10)
    }
    tick()
  })
  ep.leases.answer({ pairingId: pend.pairingId, approve: true, origins: ['https://example.com'], allowActions: true, durationMs: 10 * 60_000 })
  return { client, first: await first }
}

describe('repeat note for looking-only tools', () => {
  it('the third identical snapshot answer in a row carries the note; the first two are untouched; the note is a separate block and the page text is unchanged', async () => {
    const r = await rig(() => '[UNTRUSTED origin=https://example.com] outline of the page')
    expect(blocks(r.first)).toEqual(['[UNTRUSTED origin=https://example.com] outline of the page']) // #1 (the call that raised the lease card)
    const second = await r.client.callTool({ name: 'snapshot', arguments: {} })
    expect(blocks(second)).toHaveLength(1) // #2
    const third = await r.client.callTool({ name: 'snapshot', arguments: {} })
    expect(blocks(third)).toHaveLength(2) // #3
    expect(blocks(third)[0]).toBe('[UNTRUSTED origin=https://example.com] outline of the page')
    expect(blocks(third)[1]).toMatch(/^Acira note: this is the same "snapshot" answer, unchanged, 3 times in a row\./)
    expect(blocks(third)[1]).toMatch(/call "read"/)
    expect(blocks(third)[1]).not.toContain('UNTRUSTED') // Acira's own words, never inside the page's text
    const fourth = await r.client.callTool({ name: 'snapshot', arguments: {} })
    expect(blocks(fourth)[1]).toMatch(/4 times in a row/)
  })

  it('a different answer, a different call or an acting call starts the count again (a page that really changes is never nagged)', async () => {
    const r = await rig((tool, n) => (tool === 'snapshot' && n === 3 ? 'the page changed' : 'same'))
    await r.client.callTool({ name: 'snapshot', arguments: {} }) // #2 same
    const changed = await r.client.callTool({ name: 'snapshot', arguments: {} }) // #3 differs
    expect(blocks(changed)).toEqual(['the page changed'])
    const a = await r.client.callTool({ name: 'snapshot', arguments: {} }) // #4: same as ... a new answer ('same') again counts as 1
    expect(blocks(a)).toHaveLength(1)
    await r.client.callTool({ name: 'snapshot', arguments: {} }) // #5
    await r.client.callTool({ name: 'act', arguments: {} }) // an acting call in between
    const afterAct = await r.client.callTool({ name: 'snapshot', arguments: {} }) // #6: the count restarted at the act
    expect(blocks(afterAct)).toHaveLength(1)
    // different arguments are a different call
    const g1 = await r.client.callTool({ name: 'read', arguments: { tab: 'a' } })
    const g2 = await r.client.callTool({ name: 'read', arguments: { tab: 'b' } })
    const g3 = await r.client.callTool({ name: 'read', arguments: { tab: 'a' } })
    for (const g of [g1, g2, g3]) expect(blocks(g)).toHaveLength(1)
  })

  it('read gets the generic note (there is no "read instead" for read)', async () => {
    const r = await rig(() => 'page text')
    await r.client.callTool({ name: 'read', arguments: {} })
    await r.client.callTool({ name: 'read', arguments: {} })
    const third = await r.client.callTool({ name: 'read', arguments: {} })
    expect(blocks(third)[1]).toMatch(/^Acira note: this is the same "read" answer, unchanged, 3 times in a row\. Asking again will not give a different answer\./)
  })
})
