import { afterEach, describe, expect, test } from 'vitest'
import { findSensitiveValueNodes } from '../../src/cdp/field-redact'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { createProtocolApi } from '../../src/cdp/protocol'
import type { AXNode } from '../../src/cdp/snapshot/ax-types'
import { RefMap } from '../../src/cdp/snapshot/refs'
import { renderSnapshot } from '../../src/cdp/snapshot/render'
import { createBrowserTools, setTextScrubber } from '../../src/tools'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const attrs = (over: Record<string, unknown> = {}) => ({
  tag: 'input',
  type: 'text',
  autocomplete: '',
  id: '',
  name: '',
  placeholder: '',
  ariaLabel: '',
  labelsText: '',
  roleAttr: '',
  isEditable: false,
  ...over,
})

const ax = (nodeId: string, role: string, name: string, backendDOMNodeId: number, value?: string, childIds?: string[]): AXNode =>
  ({
    nodeId,
    role: { type: 'role', value: role },
    name: { type: 'computedString', value: name },
    backendDOMNodeId,
    ...(value !== undefined ? { value: { type: 'string', value } } : {}),
    ...(childIds ? { childIds } : {}),
  }) as AXNode

const tree = (): AXNode[] => [
  { nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, childIds: ['2', '3', '4', '5', '6'] } as AXNode,
  ax('2', 'textbox', 'Full name', 11, 'Ada Lovelace'),
  ax('3', 'textbox', 'Card number', 12, '4111111111111111'),
  ax('4', 'textbox', 'Password', 13, '••••••'),
  ax('5', 'textbox', 'Code', 14, '918273'),
  ax('6', 'textbox', 'Notes', 15, ''),
]

/** DOM answers for the nodes above, keyed by backendNodeId. */
const ATTRS: Record<number, ReturnType<typeof attrs>> = {
  11: attrs({ name: 'fullname' }),
  12: attrs({ name: 'cardnumber', autocomplete: 'cc-number' }),
  13: attrs({ type: 'password', name: 'password' }),
  14: attrs({ name: 'otp', autocomplete: 'one-time-code' }),
  15: attrs({ name: 'notes' }),
}

function domResponder(extra?: (method: string, params: any, sid?: string) => unknown) {
  return pageResponder((method, rawParams, sid) => {
    const params: any = rawParams ?? {}
    const o = extra?.(method, params, sid)
    if (o !== undefined) return o
    if (method === 'Accessibility.getFullAXTree') return { nodes: tree() }
    if (method === 'DOM.resolveNode') return { object: { objectId: `o${params.backendNodeId}` } }
    if (method === 'Runtime.callFunctionOn' && /autocomplete/.test(String(params.functionDeclaration))) {
      return { result: { value: ATTRS[Number(String(params.objectId).slice(1))] } }
    }
    return undefined
  })
}

const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) {
    setTextScrubber(h, undefined)
    disposePageSessions(h)
  }
})
const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!

describe('sensitive field values never leave through the snapshot', () => {
  test('renderSnapshot prints [hidden] for the nodes it is told to hide, the value otherwise', () => {
    const { text } = renderSnapshot(tree(), { refs: new RefMap(), hiddenValues: new Set([12, 13]) })
    expect(text).toContain('textbox "Full name" [ref=e1]: "Ada Lovelace"')
    expect(text).toContain('textbox "Card number" [ref=e2]: "[hidden]"')
    expect(text).toContain('textbox "Password" [ref=e3]: "[hidden]"')
    expect(text).not.toContain('4111')
  })

  test('findSensitiveValueNodes: password, card, OTP fields are hidden; ordinary and empty fields are not', async () => {
    const t = new FakeTransport(domResponder())
    const hidden = await findSensitiveValueNodes(createProtocolApi(t), tree())
    expect([...hidden].sort()).toEqual([12, 13, 14])
    // only nodes that HAVE a value are even looked at
    expect(t.calls.filter((c) => c.method === 'DOM.resolveNode').map((c) => (c.params as any).backendNodeId).sort()).toEqual([11, 12, 13, 14])
  })

  test('a field that cannot be inspected is hidden (fail closed)', async () => {
    const t = new FakeTransport((m) => (m === 'DOM.resolveNode' ? new Error('No node with given id') : {}))
    const hidden = await findSensitiveValueNodes(createProtocolApi(t), tree())
    expect([...hidden].sort()).toEqual([11, 12, 13, 14])
  })

  test('snapshot output: card/password/OTP values are [hidden], the name stays', async () => {
    const host = makeHost({ tabs: [tab('t1')], acquire: () => new FakeTransport(domResponder()) })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const r = await tool('snapshot').run(ctx, { tab: 't1' }, await tool('snapshot').facts(ctx, { tab: 't1' }))
    expect(r.ok).toBe(true)
    const text = (r as any).data.text as string
    expect(text).toContain('"Ada Lovelace"')
    expect(text).not.toMatch(/4111|918273|•/)
    expect(text.match(/\[hidden\]/g)).toHaveLength(3)
  })

  test('grep over the ax tree cannot be used as an oracle for hidden values', async () => {
    const host = makeHost({ tabs: [tab('t1')], acquire: () => new FakeTransport(domResponder()) })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const grep = tool('grep')
    const run = async (pattern: string) => {
      const args = grep.inputSchema.parse({ tab: 't1', pattern, over: 'ax' })
      return (await grep.run(ctx, args, await grep.facts(ctx, args))) as any
    }
    for (const probe of ['4111', '^4', '[0-9]{16}', '9182', '918273', '411+1', 'cardnumber|4111']) {
      const r = await run(probe)
      expect(r.ok, probe).toBe(true)
      expect(r.data.count, `probe ${probe} must not match the card/OTP value`).toBe(0)
    }
    // ... while the same grep still finds non-sensitive values and the field itself by name
    expect((await run('Lovelace')).data.count).toBe(1)
    const byName = await run('Card number')
    expect(byName.data.count).toBe(1)
    expect(byName.data.text).toContain('[hidden]')
    expect(byName.data.text).not.toContain('4111')
  })

  test('a diff after the value appeared (e.g. vault fill) never shows it', async () => {
    let axCalls = 0
    const empty = (): AXNode[] => tree().map((n) => (n.backendDOMNodeId === 12 || n.backendDOMNodeId === 14 ? ax(n.nodeId, 'textbox', String(n.name?.value), n.backendDOMNodeId as number, '') : n))
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () =>
        new FakeTransport(
          domResponder((m) => {
            if (m === 'Accessibility.getFullAXTree') return { nodes: ++axCalls === 1 ? empty() : tree() }
            return undefined
          }),
        ),
    })
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const snap = tool('snapshot')
    await snap.run(ctx, { tab: 't1' }, await snap.facts(ctx, { tab: 't1' }))
    const diff = tool('diff')
    const r = (await diff.run(ctx, { tab: 't1' }, await diff.facts(ctx, { tab: 't1' }))) as any
    expect(r.ok).toBe(true)
    expect(r.data.changed).toBe(true)
    expect(r.data.text).toContain('[hidden]')
    expect(JSON.stringify(r)).not.toMatch(/4111|918273/)
  })
})

describe('registered secrets (ContentGuard.scrub) are removed BEFORE matching', () => {
  const secret = 'S3CR3T-TOKEN-8842'
  const hostWithPageText = () =>
    makeHost({
      tabs: [tab('t1')],
      acquire: () =>
        new FakeTransport(
          domResponder((method, params) =>
            method === 'Runtime.evaluate' && String(params.expression).includes('innerText')
              ? { result: { value: `Your session token is ${secret}\nOrder total 10 EUR` } }
              : undefined,
          ),
        ),
    })

  test('grep over content: a scrubbed secret matches nothing and is absent from the output', async () => {
    const host = hostWithPageText()
    hosts.push(host)
    setTextScrubber(host, (t) => t.split(secret).join('[redacted]'))
    const ctx = makeCtx(host, ['t1'])
    const grep = tool('grep')
    const run = async (pattern: string) => {
      const args = grep.inputSchema.parse({ tab: 't1', pattern, over: 'content' })
      return (await grep.run(ctx, args, await grep.facts(ctx, args))) as any
    }
    for (const probe of ['S3CR3T', '8842', 'TOKEN-88', secret]) expect((await run(probe)).data.count, probe).toBe(0)
    const ok = await run('Order total')
    expect(ok.data.count).toBe(1)
    const around = await run('session token')
    expect(around.data.text).toContain('[redacted]')
    expect(around.data.text).not.toContain(secret)
  })

  test('without a scrubber the text passes through unchanged; a throwing scrubber hides everything', async () => {
    const host = hostWithPageText()
    hosts.push(host)
    const ctx = makeCtx(host, ['t1'])
    const grep = tool('grep')
    const args = grep.inputSchema.parse({ tab: 't1', pattern: 'S3CR3T', over: 'content' })
    expect(((await grep.run(ctx, args, await grep.facts(ctx, args))) as any).data.count).toBe(1)
    setTextScrubber(host, () => {
      throw new Error('guard down')
    })
    const r = (await grep.run(ctx, args, await grep.facts(ctx, args))) as any
    expect(r.data.count).toBe(0)
  })

  test('snapshot, read and navigate outputs are scrubbed too', async () => {
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () =>
        new FakeTransport(
          domResponder((method, params) => {
            if (method === 'Runtime.evaluate' && String(params.expression).includes('innerText')) return { result: { value: `token ${secret}` } }
            if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, childIds: ['2'] }, ax('2', 'button', `Copy ${secret}`, 40)] }
            return undefined
          }),
        ),
    })
    hosts.push(host)
    setTextScrubber(host, (t) => t.split(secret).join('[redacted]'))
    const ctx = makeCtx(host, ['t1'])
    const snap = (await tool('snapshot').run(ctx, { tab: 't1' }, await tool('snapshot').facts(ctx, { tab: 't1' }))) as any
    expect(snap.data.text).toContain('Copy [redacted]')
    expect(snap.data.text).not.toContain(secret)
    const readArgs = tool('read').inputSchema.parse({ tab: 't1', format: 'text' })
    const read = (await tool('read').run(ctx, readArgs, await tool('read').facts(ctx, readArgs))) as any
    expect(read.data.text).toContain('token [redacted]')
    expect(JSON.stringify(read)).not.toContain(secret)
  })
})
