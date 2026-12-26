// SPDX-License-Identifier: AGPL-3.0-only
// R1-ACTSAFE: the person's OWN coding agent (Codex / Claude Code as the chat's AI) can use a saved login or card like Acira's own agent: the vault tools are listed and
// callable for a hosted run with `own`, and for nobody else. (Real Codex run, 23 Nov: "pay with my saved Fixture Visa" ended "I can't access the saved card through
// the available tools": the hosted agent was never offered list_saved_cards / fill_saved_card, so the purchase could not be paid.)
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { McpEndpoint } from '../../src/mcp/server'
import type { RunHandle } from '../../src/mcp/ports'
import { FAKE_TOOLS, fakeTool, memoryStore } from './helpers'

const rigs: Array<{ client: Client; ep: McpEndpoint }> = []
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.client.close().catch(() => undefined)
    await r.ep.dispose()
  }
})

const VAULT = [fakeTool('list_saved_cards'), fakeTool('fill_saved_card', 'write'), fakeTool('fill_saved_login', 'write')]

async function rig(kind: 'own-hosted' | 'hosted-without-own' | 'plain-external') {
  const store = memoryStore()
  const dispatched: string[] = []
  const rt = createLocalRuntime({ store, dispatch: async (c) => ({ ok: true, delivery: 'done', data: { text: `plain ${c.tool}` } }) })
  const ep = new McpEndpoint({ store, runtime: rt, tools: () => FAKE_TOOLS, hostedTools: () => VAULT, ports: [0], holdMs: 3000 })
  const port = await ep.start()
  const { pairing, token } = ep.pair('Codex', { hosted: kind !== 'plain-external' })
  if (kind !== 'plain-external') {
    const handle: RunHandle = {
      runId: 'run_hosted',
      chatId: 'chat_hosted',
      signal: new AbortController().signal,
      dispatch: async (c) => {
        dispatched.push(c.tool)
        return { ok: true, delivery: 'done', data: { text: `hosted ${c.tool}` } }
      },
      end: async () => undefined,
    }
    ep.gateway.registerHosted(pairing.id, handle, { check: () => undefined, onBlocked: () => undefined, ...(kind === 'own-hosted' ? { own: { allowsActions: () => true } } : {}) })
  }
  const client = new Client({ name: 'codex', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  rigs.push({ client, ep })
  return { client, dispatched }
}

describe('saved login / card tools for the person\'s own hosted agent', () => {
  it('lists them and runs them through the hosted run (the same dispatcher as every other call)', async () => {
    const { client, dispatched } = await rig('own-hosted')
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['tabs', 'act', 'list_saved_cards', 'fill_saved_card', 'fill_saved_login']))
    const r: any = await client.callTool({ name: 'list_saved_cards', arguments: {} })
    expect(r.isError).toBeFalsy()
    expect(dispatched).toEqual(['list_saved_cards'])
  })

  it('a hosted agent that is not the person\'s own (no `own`: a lease stands in front of it) is not offered them and cannot call them', async () => {
    const { client, dispatched } = await rig('hosted-without-own')
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('list_saved_cards')
    const r: any = await client.callTool({ name: 'fill_saved_card', arguments: {} })
    expect(r.isError).toBe(true)
    expect(dispatched).toEqual([])
  })

  it('an ordinary outside MCP client is never offered them and cannot call them', async () => {
    const { client } = await rig('plain-external')
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).not.toEqual(expect.arrayContaining(['list_saved_cards']))
    expect(names).not.toContain('fill_saved_card')
    const r: any = await client.callTool({ name: 'fill_saved_card', arguments: {} })
    expect(r.isError).toBe(true)
    expect(JSON.stringify(r.content)).toMatch(/Unknown tool/)
  })
})
