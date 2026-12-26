// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area), the two OPEN items of the connectors decided by the team:
//   O1 one odd tool must never hide the whole connector: every tool that can be read is kept, and the status words say how many were left out;
//   O2 a tool whose name reduces to nothing (Arabic, Chinese) or clashes after reducing (Search / search / SEARCH, a.b / a-b) gets a short stable hash of its own name, and the original name still shows.
// In-process servers only.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { AciraTool, ToolResult } from '../../src/contracts'
import { ConnectorManager, connectorToolName, connectorToolNames } from '../../src/mcp/client'
import { memoryStore } from './helpers'

const managers: ConnectorManager[] = []
afterEach(async () => {
  for (const m of managers.splice(0)) await m.dispose()
})
const secrets = { available: () => true, encrypt: (s: string) => s, decrypt: (s: string) => s }

interface World {
  tools: unknown[]
  called: string[]
  server?: Server
}
const good = (name: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name, description: `does ${name}`, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, ...extra })

function rig(world: World) {
  const registry = { tools: new Map<string, AciraTool>(), registerTool(t: AciraTool) { this.tools.set(t.name, t) }, unregisterTool(n: string) { this.tools.delete(n) } }
  const connect = async (row: { name: string }) => {
    const server = new Server({ name: row.name, version: '1.0.0' }, { capabilities: { tools: { listChanged: true } } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: world.tools as never }))
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      world.called.push(req.params.name)
      return { content: [{ type: 'text', text: `ran ${req.params.name}` }] } as never
    })
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await server.connect(serverSide)
    world.server = server
    const client = new Client({ name: 'acira', version: '0.1.0' }, { capabilities: {} })
    await client.connect(clientSide)
    return { client, transport: { close: async () => { await clientSide.close() } } }
  }
  const m = new ConnectorManager({ store: memoryStore(), secrets, registry, connect: connect as never })
  managers.push(m)
  return { m, registry }
}
async function add(m: ConnectorManager, name = 'notes') {
  const v = m.add({ name, transport: 'stdio', command: `${name}-server`, args: [], trustReads: true })
  const ready = await m.confirm(v.id, v.commandLine)
  return { id: v.id, view: ready }
}
const ctx = () => ({ host: {} as never, runId: 'run-1', workerId: 'root', signal: new AbortController().signal, canUseTab: () => true, claimTab() {} }) as never
const run = (t: AciraTool): Promise<ToolResult> => Promise.resolve(t.run(ctx(), {} as never, {} as never))

const deep = (): Record<string, unknown> => {
  const root: Record<string, unknown> = { type: 'object', properties: {} }
  let o = root
  for (let i = 0; i < 6000; i++) {
    const n: Record<string, unknown> = { type: 'object', properties: {} }
    ;(o.properties as Record<string, unknown>).x = n
    o = n
  }
  return root
}

describe('O1: one odd tool never hides the connector', () => {
  const odd: Array<[string, unknown]> = [
    ['a tool with no input description', { name: 'no_schema', description: 'd' }],
    ['a tool whose input description is null', { name: 'null_schema', description: 'd', inputSchema: null }],
    ['a tool whose input description is not an object type', { name: 'string_schema', description: 'd', inputSchema: { type: 'string' } }],
    ['a tool nested six thousand levels deep', { name: 'deep_schema', description: 'd', inputSchema: deep() }],
    ['an entry that is only text', 'just a string'],
    ['an entry that is null', null],
    ['a tool whose name is a number', { name: 42, description: 'd', inputSchema: { type: 'object' } }],
    ['a tool with no name', { description: 'd', inputSchema: { type: 'object' } }],
  ]
  it.each(odd)('%s: the good tools around it are kept, the connector is ready, and the words say what was left out', async (_n, entry) => {
    const world: World = { tools: [good('first'), entry as Record<string, unknown>, good('second')], called: [] }
    const { m, registry } = rig(world)
    const { view } = await add(m)
    expect(view.state).toBe('ready')
    expect([...registry.tools.keys()].sort()).toEqual(['notes__first', 'notes__second'])
    expect(view.tools.map((t) => t.toolName).sort()).toEqual(['first', 'second'])
    expect(view.error ?? '').toMatch(/1 tool of this connector could not be read and is left out/)
    expect(view.error ?? '').not.toMatch(/Maximum call stack|ZodError|expected|\bat \S+ \(|^\s*[\[{]/)
    // the kept tools still work
    const r = await run(registry.tools.get('notes__second')!)
    expect(r.ok).toBe(true)
    expect(world.called).toEqual(['second'])
  })

  it('several odd tools are counted, and the first names are given', async () => {
    const world: World = { tools: [good('ok'), { name: 'bad_one', description: 'd' }, { name: 'bad_two', inputSchema: null }, { name: 'bad_three', inputSchema: { type: 'string' } }, null], called: [] }
    const { m, registry } = rig(world)
    const { view } = await add(m)
    expect(view.state).toBe('ready')
    expect([...registry.tools.keys()]).toEqual(['notes__ok'])
    expect(view.error).toMatch(/4 tools of this connector could not be read and are left out/)
    expect(view.error).toMatch(/bad_one/)
  })

  it('a connector whose every tool is odd is ready with no tools and says so (not "error")', async () => {
    const world: World = { tools: [{ name: 'a', description: 'd' }, { name: 'b' }], called: [] }
    const { m, registry } = rig(world)
    const { view } = await add(m)
    expect(view.state).toBe('ready')
    expect(registry.tools.size).toBe(0)
    expect(view.error).toMatch(/2 tools of this connector could not be read and are left out/)
  })

  it('a clean listing has no such words; a later listing that is fixed clears them, and one that gets worse says it again', async () => {
    const world: World = { tools: [good('a'), { name: 'broken', description: 'd' }], called: [] }
    const { m, registry } = rig(world)
    const { id, view } = await add(m)
    expect(view.error).toMatch(/1 tool of this connector/)
    world.tools = [good('a'), good('broken')]
    const fixed = await m.refresh(id)
    expect(fixed.error).toBeUndefined()
    expect(registry.tools.has('notes__broken')).toBe(true)
    world.tools = [good('a'), { name: 'broken2' }, { name: 'broken3' }]
    const worse = await m.refresh(id)
    expect(worse.error).toMatch(/2 tools of this connector/)
    expect(registry.tools.has('notes__broken')).toBe(false)
  })

  it('a listing of 250 good tools still keeps 100 and says nothing about odd tools', async () => {
    const world: World = { tools: Array.from({ length: 250 }, (_, i) => good(`t${i}`)), called: [] }
    const { m } = rig(world)
    const { view } = await add(m)
    expect(view.tools).toHaveLength(100)
    expect(view.error).toBeUndefined()
  })

  it('a real failure to list (the server never answers the list) is still an error with its own sentence', async () => {
    const world: World = { tools: [], called: [] }
    const { m } = rig(world)
    const { id } = await add(m)
    world.server!.setRequestHandler(ListToolsRequestSchema, async () => { throw new Error('boom inside the server') })
    const v = await m.refresh(id)
    expect(v.error).toBeDefined()
  })
})

describe('O2: a name that reduces to nothing or clashes gets a short stable hash; the original name shows', () => {
  it('connectorToolName: nothing left after reducing gets a hash, plain names are unchanged', () => {
    const a = connectorToolName('notes', 'بحث')
    const b = connectorToolName('notes', 'قراءة')
    expect(a).not.toBe(b)
    expect(a).toMatch(/^notes__x-[0-9a-f]{6}$/)
    expect(connectorToolName('notes', 'بحث')).toBe(a) // stable
    expect(connectorToolName('notes', 'getFile')).toBe('notes__getfile')
    expect(connectorToolName('notes', 'send_message')).toBe('notes__send_message')
    expect(connectorToolName('notes', '你好')).toMatch(/^notes__x-[0-9a-f]{6}$/)
  })

  it('connectorToolNames: names that clash after reducing are told apart; the one that is already plain keeps its plain name, whatever the order', () => {
    const one = connectorToolNames('notes', ['search', 'Search', 'SEARCH'])
    const two = connectorToolNames('notes', ['SEARCH', 'Search', 'search'])
    expect(one.get('search')).toBe('notes__search')
    expect(one.get('Search')).toMatch(/^notes__search-[0-9a-f]{6}$/)
    expect(one.get('SEARCH')).toMatch(/^notes__search-[0-9a-f]{6}$/)
    expect(new Set(one.values()).size).toBe(3)
    for (const k of ['search', 'Search', 'SEARCH']) expect(two.get(k)).toBe(one.get(k))
    const dots = connectorToolNames('notes', ['a.b', 'a-b'])
    expect(dots.get('a-b')).toBe('notes__a-b')
    expect(dots.get('a.b')).toMatch(/^notes__a-b-[0-9a-f]{6}$/)
  })

  it('a lone camelCase or dotted name keeps the name it always had (no churn for existing connectors)', () => {
    const m = connectorToolNames('notes', ['getFile', 'list.items', 'send_message'])
    expect(m.get('getFile')).toBe('notes__getfile')
    expect(m.get('list.items')).toBe('notes__list-items')
    expect(m.get('send_message')).toBe('notes__send_message')
  })

  it('every name is accepted by a provider (letters, digits, _ and -, at most 64) even for very long tool names', () => {
    const long = 'a'.repeat(200)
    const m = connectorToolNames('a-very-long-connector-name-indeed', [long, `${long}b`, 'ب'.repeat(300), 'Search', 'search'])
    for (const v of m.values()) expect(v).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    expect(new Set(m.values()).size).toBe(5)
  })

  it('a connector with tools named in Arabic and Chinese offers every tool, and a call reaches the tool that was meant', async () => {
    const world: World = { tools: [good('بحث'), good('قراءة'), good('你好'), good('search'), good('Search')], called: [] }
    const { m, registry } = rig(world)
    const { view } = await add(m)
    expect(view.state).toBe('ready')
    expect(registry.tools.size).toBe(5)
    expect(view.nameClashes).toEqual([])
    for (const name of registry.tools.keys()) expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    // the person sees the original names
    expect(view.tools.map((t) => t.toolName).sort()).toEqual(['Search', 'search', 'بحث', 'قراءة', '你好'].sort())
    const byTool = new Map(view.tools.map((t) => [t.toolName, t.name]))
    await run(registry.tools.get(byTool.get('قراءة')!)!)
    await run(registry.tools.get(byTool.get('Search')!)!)
    await run(registry.tools.get(byTool.get('search')!)!)
    expect(world.called).toEqual(['قراءة', 'Search', 'search'])
    // a hashed tool tells the model its original name too
    expect(registry.tools.get(byTool.get('قراءة')!)!.description).toContain('قراءة')
  })

  it('the names do not change when the server lists the same tools in another order, or when it is listed again', async () => {
    const world: World = { tools: [good('Search'), good('search'), good('بحث')], called: [] }
    const { m, registry } = rig(world)
    const { id, view } = await add(m)
    const before = new Map(view.tools.map((t) => [t.toolName, t.name]))
    world.tools = [good('بحث'), good('search'), good('Search')]
    const again = await m.refresh(id)
    for (const t of again.tools) expect(t.name).toBe(before.get(t.toolName))
    expect(registry.tools.size).toBe(3)
  })
})
