// SPDX-License-Identifier: AGPL-3.0-only
// R101 S2 (M3): a connector tool's name identifies one (server, tool) pair. The separator cannot hide in a server name; when two tools still get the same
// name (old rows; two connectors with the same name) the older keeps it, the later is refused and listed on its connector row, and
// nothing is ever registered over another tool.
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type { AciraTool, SecretBox } from '../../src/contracts'
import { ConnectorManager, connectorToolName, serverSlug } from '../../src/mcp/client'
import { memoryStore } from './helpers'

const managers: ConnectorManager[] = []
afterEach(async () => {
  for (const m of managers.splice(0)) await m.dispose()
})
const secrets: SecretBox = { available: () => true, encrypt: (p) => `enc:${p}`, decrypt: (c) => c.slice(4) }

const hashOf = (command: string): string => createHash('sha256').update(JSON.stringify({ t: 'stdio', u: '', c: command, a: [], e: [], h: [] })).digest('hex')
const meta = (name: string) => ({ name, description: `${name} tool`, inputSchema: { type: 'object' as const, properties: {} } })

function setup(foreign: string[] = []) {
  const store = memoryStore()
  const registered = new Map<string, AciraTool>()
  const taken = new Set(foreign)
  const m = new ConnectorManager({
    store,
    secrets,
    registry: {
      registerTool: (t, o) => {
        if ((registered.has(t.name) || taken.has(t.name)) && !o?.replace) throw new Error(`Tool "${t.name}" is already registered`)
        registered.set(t.name, t)
      },
      unregisterTool: (n) => void registered.delete(n),
    },
  })
  managers.push(m)
  const addRow = (id: string, name: string, createdAt: number, tools: string[], extra: Record<string, unknown> = {}): void => {
    let t = store.tables.get('connectors')
    if (!t) store.tables.set('connectors', (t = new Map()))
    t.set(id, { id, name, transport: 'stdio', command: 'x', args: [], trustReads: false, enabled: true, createdAt, confirmedHash: hashOf('x'), tools: tools.map(meta), toolsAt: Date.now(), ...extra })
  }
  return { m, store, registered, addRow }
}

describe('the separator is unambiguous', () => {
  it('the two names of the reproduction no longer meet', () => {
    expect(connectorToolName('crm__contacts', 'delete')).not.toBe(connectorToolName('crm', 'contacts__delete'))
    expect(connectorToolName('crm__contacts', 'delete')).toBe('crm_contacts__delete')
    expect(connectorToolName('crm', 'contacts__delete')).toBe('crm__contacts__delete')
  })
  it('a server part never holds the separator or ends with an underscore, and the first __ of a name is the separator', () => {
    const servers = ['crm', 'crm__contacts', '_a', 'a_', '__', 'a___b', 'x__', '__x__y__', 'Mail  Server', 'a.b_c', 'ünï', '']
    const tools = ['delete', 'contacts__delete', '_x', 'x_', '__', 'a___b', 'T', '']
    for (const s of servers) {
      expect(serverSlug(s)).not.toMatch(/__/)
      expect(serverSlug(s)).not.toMatch(/^_|_$/)
      for (const t of tools) {
        const name = connectorToolName(s, t)
        if (name.length < 64) expect(name.slice(0, name.indexOf('__'))).toBe(serverSlug(s))
      }
    }
    const seen = new Map<string, string>()
    for (const s of servers.map(serverSlug)) {
      for (const t of tools) {
        const name = connectorToolName(s, t)
        const pair = `${s}|${t}`
        const slugT = t.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x'
        const key = `${s}|${slugT}`
        const prior = seen.get(name)
        if (prior && prior !== key) throw new Error(`${pair} meets ${prior} at ${name}`)
        seen.set(name, key)
      }
    }
  })
  it('a connector added under a name with the separator is stored without it', () => {
    const { m } = setup()
    expect(m.add({ name: 'crm__contacts', transport: 'stdio', command: 'x', args: [] }).name).toBe('crm_contacts')
  })
})

describe('a name two tools would share', () => {
  it('older rows that still meet: the older connector keeps the name, the later one is refused and told', () => {
    const { m, registered, addRow } = setup()
    addRow('c_new', 'a_b', 2000, ['delete', 'list'])
    addRow('c_old', 'a__b', 1000, ['delete'])
    const names = m.tools().map((t) => t.name).sort()
    expect(names).toEqual(['a_b__delete', 'a_b__list'])
    const owner = m.tools().find((t) => t.name === 'a_b__delete') as AciraTool
    return owner.facts({ host: {} as any, runId: 'r', workerId: 'w', signal: new AbortController().signal, canUseTab: () => true, claimTab() {} }, {}).then((f) => {
      expect(f.connector?.server).toBe('a__b') // the older row's own identity
      m.syncTools()
      expect([...registered.keys()].sort()).toEqual(names)
      const views = m.list()
      expect(views.find((v) => v.id === 'c_new')?.nameClashes).toEqual(['delete'])
      expect(views.find((v) => v.id === 'c_old')?.nameClashes).toEqual([])
    })
  })
  it('is the same on every start, whatever order the rows are stored in', () => {
    for (const order of [['c1', 'c2'], ['c2', 'c1']]) {
      const { m, addRow } = setup()
      for (const id of order) addRow(id, id === 'c1' ? 'a__b' : 'a_b', id === 'c1' ? 1 : 2, ['t'])
      expect(m.tools().map((t) => t.name)).toEqual(['a_b__t'])
      expect(m.list().find((v) => v.id === 'c2')?.nameClashes).toEqual(['t'])
    }
  })
  it('two tools of one server whose names differ only in case or punctuation: O2 (coordinator, 18 Dec) tells them apart with a short hash of their own names, so none is refused; the plain one keeps the plain name', () => {
    const { m, addRow } = setup()
    addRow('c1', 'files', 1, ['Read', 'read', 'read.file', 'read-file'])
    const names = m.tools().map((t) => t.name).sort()
    expect(names).toHaveLength(4)
    expect(names).toContain('files__read')
    expect(names).toContain('files__read-file')
    expect(names.filter((n) => /^files__read-[0-9a-f]{6}$/.test(n))).toHaveLength(1)
    expect(names.filter((n) => /^files__read-file-[0-9a-f]{6}$/.test(n))).toHaveLength(1)
    expect(m.list()[0]?.nameClashes).toEqual([])
  })
  it('the later one gets the name when the older connector is switched off or removed', () => {
    const { m, registered, addRow, store } = setup()
    addRow('c_old', 'a__b', 1, ['t'])
    addRow('c_new', 'a_b', 2, ['t'])
    m.syncTools()
    expect(registered.size).toBe(1)
    store.tables.get('connectors')?.set('c_old', { ...store.tables.get('connectors')?.get('c_old'), enabled: false })
    m.syncTools()
    expect(registered.size).toBe(1)
    expect(m.list().find((v) => v.id === 'c_new')?.nameClashes).toEqual([])
  })
})

describe('nothing is registered over another tool', () => {
  it('a name another tool already holds stays with it; the connector tool is refused and listed', () => {
    const { m, registered, addRow } = setup(['files__read'])
    addRow('c1', 'files', 1, ['read', 'write'])
    m.syncTools()
    expect([...registered.keys()]).toEqual(['files__write'])
    expect(m.list()[0]?.nameClashes).toEqual(['read'])
  })
  it('its own tool is still replaced when the server changes it (a reload)', () => {
    const { m, registered, addRow, store } = setup()
    addRow('c1', 'files', 1, ['read'])
    m.syncTools()
    const before = registered.get('files__read')
    store.tables.get('connectors')?.set('c1', { ...store.tables.get('connectors')?.get('c1'), tools: [{ ...meta('read'), description: 'changed' }] })
    m.syncTools()
    expect(registered.get('files__read')).not.toBe(before)
    expect(registered.get('files__read')?.description).toContain('changed')
  })
})

describe('the rug-pull pin follows the (connector, tool) pair', () => {
  it('a tool with the same name under another connector never inherits the pin of the first', async () => {
    const { m, addRow } = setup()
    const pins = { tools: { delete: { hash: 'h-of-the-older-one', description: 'old' } } }
    addRow('c_old', 'a__b', 1, ['delete'], { pins })
    addRow('c_new', 'a_b', 2, ['delete'])
    const t = m.tools().find((x) => x.name === 'a_b__delete') as AciraTool
    const f = await t.facts({ host: {} as any, runId: 'r', workerId: 'w', signal: new AbortController().signal, canUseTab: () => true, claimTab() {} }, {})
    expect(f.connector?.server).toBe('a__b')
    expect(f.connector?.pinnedHash).toBe('h-of-the-older-one') // the older row's pin, the older row's tool: never the later row's
    // the refused row has no tool by that name at all, so it has nothing that could ask for or borrow a pin
    expect(m.tools().filter((x) => x.name === 'a_b__delete')).toHaveLength(1)
  })
})
