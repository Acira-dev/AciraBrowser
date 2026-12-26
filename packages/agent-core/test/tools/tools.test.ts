import { afterEach, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import type { AciraTool, ToolErr } from '../../src/contracts'
import { browserTools, createBrowserTools, toToolErr } from '../../src/tools'
import { makeGate } from '../../src/tools/common'
import { parseWebUrl } from '../../src/tools/url'
import { AbortedError, CdpToolError } from '../../src/cdp/errors'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const byName = (name: string): AciraTool => {
  const t = createBrowserTools().find((x) => x.name === name)
  if (!t) throw new Error(`no tool ${name}`)
  return t
}

const hosts: Array<ReturnType<typeof makeHost>> = []
function newHost(opts: Parameters<typeof makeHost>[0]) {
  const h = makeHost(opts)
  hosts.push(h)
  return h
}
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

describe('tool surface (security)', () => {
  test('exactly the intended tools; no evaluate/run-JS/raw-CDP tool', () => {
    const names = createBrowserTools().map((t) => t.name).sort()
    expect(names).toEqual(
      ['act', 'bookmarks_search', 'diff', 'dismiss_consent', 'download', 'find_elements', 'grep', 'grid_read', 'grid_write', 'handle_dialog', 'history_search', 'navigate', 'read', 'screenshot', 'search', 'snapshot', 'tabs', 'upload', 'wait'].sort(),
    )
    for (const forbidden of ['evaluate', 'run', 'cdp', 'js', 'eval', 'execute']) {
      expect(names).not.toContain(forbidden)
    }
    expect(browserTools.map((t) => t.name).sort()).toEqual(names)
  })

  test('every schema is strict: unknown keys are rejected', () => {
    for (const t of createBrowserTools()) {
      const sample: Record<string, unknown> = t.name === 'tabs' ? { action: 'list' } : t.name === 'wait' ? { for: 'time' } : t.name === 'act' ? { kind: 'scroll', direction: 'down' } : t.name === 'upload' ? { ref: 'e1', files: ['/a'] } : t.name === 'download' ? { ref: 'e1' } : t.name === 'grep' ? { pattern: 'x' } : {}
      expect(() => t.inputSchema.parse({ ...sample, evaluate: 'alert(1)' }), t.name).toThrow()
    }
  })

  test('act has no coordinate-only variants', () => {
    const schema = byName('act').inputSchema
    for (const kind of ['click_at', 'type_at', 'hover_at', 'drag_at']) {
      expect(() => schema.parse({ kind, ref: 'e1' })).toThrow()
    }
    for (const coords of [{ x: 1, y: 2 }, { startX: 1 }, { x: 10 }]) {
      expect(() => schema.parse({ kind: 'click', ref: 'e1', ...coords })).toThrow()
    }
    expect(schema.parse({ kind: 'click', ref: 'e1' })).toMatchObject({ kind: 'click', ref: 'e1' })
    // refs must look like snapshot refs, not selectors or coordinates.
    expect(() => schema.parse({ kind: 'click', ref: '#buy' })).toThrow()
    expect(() => schema.parse({ kind: 'click', ref: '100,200' })).toThrow()
  })

  test('effects: observation tools are read, mutating tools are write', () => {
    const effect = Object.fromEntries(createBrowserTools().map((t) => [t.name, t.effect]))
    for (const n of ['snapshot', 'diff', 'read', 'grep', 'screenshot', 'wait']) expect(effect[n]).toBe('read')
    for (const n of ['act', 'navigate', 'tabs', 'upload', 'download']) expect(effect[n]).toBe('write')
  })
})

describe('parseWebUrl', () => {
  test('accepts http(s) and resolves relative URLs', () => {
    expect(parseWebUrl('https://a.test/x?y=1').href).toBe('https://a.test/x?y=1')
    expect(parseWebUrl('/b', 'https://a.test/x').href).toBe('https://a.test/b')
  })
  test.each(['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'chrome://settings', 'about:blank', 'view-source:https://a.test', 'blob:https://a.test/1', 'ftp://a.test', 'acira://settings', 'devtools://devtools/bundled/x'])(
    'refuses %s',
    (url) => {
      expect(() => parseWebUrl(url)).toThrow(CdpToolError)
      try {
        parseWebUrl(url)
      } catch (e) {
        expect((e as CdpToolError).code).toBe('blocked_by_policy')
      }
    },
  )
  test('refuses embedded credentials and garbage', () => {
    expect(() => parseWebUrl('https://user:pw@a.test/')).toThrow(/credentials/)
    expect(() => parseWebUrl('not a url')).toThrow(/valid URL/)
  })
})

describe('gate + error mapping', () => {
  test('gate counts effectful dispatches only and aborts after Stop', () => {
    const ctl = new AbortController()
    const g = makeGate(ctl.signal)
    g.gate('check')
    expect(g.writes()).toBe(0)
    g.gate()
    g.gate('write')
    expect(g.writes()).toBe(2)
    ctl.abort()
    expect(() => g.gate()).toThrow(AbortedError)
    expect(() => g.gate('check')).toThrow(AbortedError)
    expect(g.writes()).toBe(2)
  })

  test('delivery: not_sent when nothing was dispatched, unknown when a write may have landed', () => {
    const pre = toToolErr(new AbortedError(), { writes: 0 }) as ToolErr
    expect(pre).toMatchObject({ code: 'cancelled', delivery: 'not_sent' })
    const mid = toToolErr(new AbortedError(), { writes: 3 }) as ToolErr
    expect(mid).toMatchObject({ code: 'cancelled', delivery: 'unknown' })
    expect(toToolErr(new CdpToolError('element_not_interactable', 'x'), { writes: 0 })).toMatchObject({ code: 'element_not_interactable', delivery: 'not_sent' })
    expect(toToolErr(new CdpToolError('timeout', 'x', true), { writes: 1 })).toMatchObject({ code: 'timeout', delivery: 'unknown', retryable: true })
    expect(toToolErr(new Error('CDP command Input.dispatchMouseEvent did not answer within 8000 ms'), { writes: 1 })).toMatchObject({ code: 'timeout' })
    // reads can never have changed the page
    expect(toToolErr(new Error('boom'), { writes: 5, effect: 'read' })).toMatchObject({ delivery: 'not_sent' })
  })
})

describe('tabs', () => {
  const setup = () => {
    const host = newHost({
      tabs: [
        tab('t1', { claim: { runId: 'run1', workerId: 'w1', mode: 'borrowed' }, title: 'Mine' }),
        tab('t2', { profileId: 'p-other', title: 'Not mine' }),
      ],
    })
    const ctx = makeCtx(host, ['t1'])
    return { host, ctx }
  }

  test('list shows only usable tabs (no leak of the others)', async () => {
    const { ctx } = setup()
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'list' })
    const facts = await tool.facts(ctx, args)
    expect(facts).toMatchObject({ kind: 'tabs', effect: 'read' })
    const r = await tool.run(ctx, args, facts)
    expect(r.ok && JSON.stringify(r.data)).toContain('t1')
    expect(r.ok && JSON.stringify(r.data)).not.toContain('t2')
    expect(r.ok && JSON.stringify(r.data)).not.toContain('Not mine')
  })

  test('open: http(s) only, claimed as owned, opened in the task\'s profile in the background', async () => {
    const { host, ctx } = setup()
    ctx.userMessages = () => ['Open https://shop.test/cart'] // the person's own address: opened as today (a non-typed one starts blank, see the next test)
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'open', url: 'https://shop.test/cart' })
    const facts = await tool.facts(ctx, args)
    expect(facts).toMatchObject({ kind: 'tab_open', destinationUrl: 'https://shop.test/cart', profileId: 'p-home' })
    const r = await tool.run(ctx, args, facts)
    expect(r.ok).toBe(true)
    const open = host.calls.find((c) => c.fn === 'openTab')!.args[0] as any
    expect(open).toMatchObject({ url: 'https://shop.test/cart', profileId: 'p-home', background: true, afterTabId: 't1' })
    expect([...ctx.claims.values()]).toContain('owned')

    const bad = await tool.run(ctx, tool.inputSchema.parse({ action: 'open', url: 'javascript:alert(1)' }), facts)
    expect(bad).toMatchObject({ ok: false, code: 'blocked_by_policy', delivery: 'not_sent' })
    expect(host.calls.filter((c) => c.fn === 'openTab')).toHaveLength(1)
  })

  test('open of an address the person did not type starts blank and enters the page from its own document (R101 P3)', async () => {
    const { host, ctx } = setup()
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'open', url: 'https://shop.test/cart/add?id=5' })
    const r = await tool.run(ctx, args, await tool.facts(ctx, args))
    expect(r.ok).toBe(true)
    expect((host.calls.find((c) => c.fn === 'openTab')!.args[0] as any).url).toBe('about:blank')
    const sent = [...host.transports.values()].flatMap((t) => t.calls).filter((c) => c.method === 'Runtime.evaluate' && /location.(assign|replace)/.test(String((c.params as any)?.expression)))
    expect(sent).toHaveLength(1)
    expect(String((sent[0]!.params as any).expression)).toContain('/*acira:agent-navigation*/')
    expect(String((sent[0]!.params as any).expression)).toContain('https://shop.test/cart/add?id=5')
    expect(host.transports.get('t1')?.methods().includes('Page.navigate') ?? false).toBe(false)
  })

  test('open of an address the person did not type: a browser that refuses the blank tab opens the address as before; Stop and other errors stay errors (R101 land4)', async () => {
    const { host, ctx } = setup()
    const real = host.openTab.bind(host)
    const blankRefusal = Object.assign(new Error('New tab destination requests an unsupported protocol'), { code: 'navigation_failed' })
    ;(host as any).openTab = async (o: { url: string; profileId: string; background: boolean; afterTabId?: string }) => {
      if (o.url === 'about:blank') {
        host.calls.push({ fn: 'openTab', args: [o] })
        throw blankRefusal
      }
      return real(o)
    }
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'open', url: 'https://shop.test/cart/add?id=5' })
    const r = await tool.run(ctx, args, await tool.facts(ctx, args))
    // RULED 29 Nov 2026 by the team: a host that cannot hold a tab opens a person-written address directly (the typed-address path); only a not-written address fails.
    expect(r).toMatchObject({ ok: false })
    expect(host.calls.filter((c) => c.fn === 'openTab').map((c) => (c.args[0] as any).url)).toEqual(['about:blank'])
    expect([...ctx.claims.values()]).not.toContain('owned')
    // any other refusal is not swallowed
    let attempts = 0
    ;(host as any).openTab = async () => {
      attempts++
      throw Object.assign(new Error('too many tabs'), { code: 'budget_exceeded' })
    }
    expect(await tool.run(ctx, args, await tool.facts(ctx, args))).toMatchObject({ ok: false })
    expect(attempts).toBe(1)
  })

  test('open ALWAYS uses the home profile: owning a Work-profile tab does not move new tabs into Work', async () => {
    const host = newHost({
      tabs: [
        tab('tw', { profileId: 'p-work', claim: { runId: 'run1', workerId: 'w1', mode: 'owned' } }),
        tab('th', { profileId: 'p-home' }),
      ],
    })
    const ctx = makeCtx(host, ['tw'])
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'open', url: 'https://news.test/' })
    const facts = await tool.facts(ctx, args)
    expect(facts.profileId).toBe('p-home')
    const r = await tool.run(ctx, args, facts)
    expect(r.ok).toBe(true)
    expect((host.calls.find((c) => c.fn === 'openTab')!.args[0] as any).profileId).toBe('p-home')
    // no home-profile tab of the run to sit next to: no afterTabId (it must not point at the Work tab)
    expect((host.calls.find((c) => c.fn === 'openTab')!.args[0] as any).afterTabId).toBeUndefined()
  })

  test('the runtime-declared home profile wins over the active window; restricted profiles are never used', async () => {
    const host = newHost({ tabs: [tab('t1', { claim: { runId: 'run1', workerId: 'w1', mode: 'borrowed' } })] })
    ;(host as any).listProfiles = async () => [
      { profileId: 'p-home', name: 'Home', isDefault: true, restricted: false },
      { profileId: 'p-run-home', name: 'RunHome', isDefault: false, restricted: false },
      { profileId: 'p-tor', name: 'Tor', isDefault: false, restricted: true },
    ]
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'open', url: 'https://a.test/' })
    const declared = { ...makeCtx(host, ['t1']), homeProfileId: 'p-run-home' }
    expect((await tool.facts(declared, args)).profileId).toBe('p-run-home')
    const restricted = { ...makeCtx(host, ['t1']), homeProfileId: 'p-tor' }
    expect((await tool.facts(restricted, args)).profileId).toBe('p-home') // falls back to the active (non-restricted) window profile
  })

  test('the tool has no profile argument: another account is not reachable through tabs open', () => {
    const tool = byName('tabs')
    expect(() => tool.inputSchema.parse({ action: 'open', url: 'https://a.test/', profile: 'p-work' })).toThrow()
    expect(() => tool.inputSchema.parse({ action: 'open', url: 'https://a.test/', profileId: 'p-work' })).toThrow()
  })

  test('open never picks a restricted profile when no task tab exists', async () => {
    const host = newHost({ tabs: [] })
    const ctx = makeCtx(host, [])
    const tool = byName('tabs')
    const args = tool.inputSchema.parse({ action: 'open', url: 'https://a.test/' })
    const facts = await tool.facts(ctx, args)
    expect(facts.profileId).toBe('p-home')
  })

  test('close: refuses a borrowed tab, releases the lease and closes an owned one', async () => {
    const { host, ctx } = setup()
    const tool = byName('tabs')
    const closeBorrowed = tool.inputSchema.parse({ action: 'close', tab: 't1' })
    const r1 = await tool.run(ctx, closeBorrowed, await tool.facts(ctx, closeBorrowed))
    expect(r1).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(host.calls.some((c) => c.fn === 'closeTab')).toBe(false)

    host.tabs.set('t9', tab('t9', { claim: { runId: 'run1', workerId: 'w1', mode: 'owned' } }))
    ctx.claims.set('t9', 'owned')
    const closeOwned = tool.inputSchema.parse({ action: 'close', tab: 't9' })
    const r2 = await tool.run(ctx, closeOwned, await tool.facts(ctx, closeOwned))
    expect(r2.ok).toBe(true)
    expect(host.calls.some((c) => c.fn === 'closeTab' && c.args[0] === 't9')).toBe(true)
  })

  test('switch/close of a tab outside the task => page_not_in_task (facts throws)', async () => {
    const { ctx } = setup()
    const tool = byName('tabs')
    // RULED (3c2533705 PAR1 U1, stricter): a helper (this ctx is worker w1) is refused a switch BEFORE the tab is even looked at; the lead (root) still gets page_not_in_task for a tab outside the task.
    await expect(tool.facts(ctx, tool.inputSchema.parse({ action: 'switch', tab: 't2' }))).rejects.toMatchObject({ code: 'blocked_by_policy' })
    await expect(tool.facts({ ...ctx, workerId: 'root' }, tool.inputSchema.parse({ action: 'switch', tab: 't2' }))).rejects.toMatchObject({ code: 'page_not_in_task' })
    await expect(tool.facts(ctx, tool.inputSchema.parse({ action: 'close', tab: 't2' }))).rejects.toMatchObject({ code: 'page_not_in_task' })
  })
})

describe('scoping on page tools', () => {
  test.each([
    ['snapshot', {}],
    ['diff', {}],
    ['read', {}],
    ['grep', { pattern: 'x' }],
    ['screenshot', {}],
    ['wait', { for: 'time' }],
    ['navigate', { url: 'https://a.test/' }],
    ['act', { kind: 'scroll', direction: 'down' }],
    ['upload', { ref: 'e1', files: ['/tmp/a.txt'] }],
    ['download', { ref: 'e1' }],
  ])('%s on an unclaimed tab => page_not_in_task before any CDP', async (name, extra) => {
    const host = newHost({ tabs: [tab('t1'), tab('t2')] })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName(name)
    await expect(tool.facts(ctx, tool.inputSchema.parse({ tab: 't2', ...extra }))).rejects.toMatchObject({ code: 'page_not_in_task' })
    expect(host.calls.some((c) => c.fn === 'acquireCdp')).toBe(false)
  })

  test('no tab argument + several tabs => invalid_args; exactly one => used', async () => {
    const host = newHost({ tabs: [tab('t1'), tab('t2')] })
    const tool = byName('snapshot')
    await expect(tool.facts(makeCtx(host, ['t1', 't2']), {})).rejects.toMatchObject({ code: 'invalid_args' })
    const facts = await tool.facts(makeCtx(host, ['t1']), {})
    expect(facts.tabId).toBe('t1')
  })
})

describe('navigate', () => {
  test('facts expose the destination even for blocked schemes (so policy can see them); run refuses', async () => {
    const host = newHost({ tabs: [tab('t1')] })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('navigate')
    for (const url of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,x']) {
      const args = tool.inputSchema.parse({ tab: 't1', url })
      const facts = await tool.facts(ctx, args)
      expect(facts).toMatchObject({ kind: 'navigate', effect: 'write', destinationUrl: url })
      const r = await tool.run(ctx, args, facts)
      expect(r).toMatchObject({ ok: false, code: 'blocked_by_policy', delivery: 'not_sent' })
    }
    expect(host.transports.get('t1')?.methods().includes('Page.navigate') ?? false).toBe(false)
  })

  test('relative URLs resolve against the tab URL in facts', async () => {
    const host = newHost({ tabs: [tab('t1', { url: 'https://a.test/dir/page' })] })
    const tool = byName('navigate')
    const facts = await tool.facts(makeCtx(host, ['t1']), tool.inputSchema.parse({ tab: 't1', url: '../x' }))
    expect(facts.destinationUrl).toBe('https://a.test/x')
  })

  test('Chrome navigation errors become navigation_failed', async () => {
    const host = newHost({
      tabs: [tab('t1')],
      acquire: () => new FakeTransport(pageResponder((m) => (m === 'Page.navigate' ? { errorText: 'net::ERR_NAME_NOT_RESOLVED' } : undefined))),
    })
    const ctx = makeCtx(host, ['t1'])
    ctx.userMessages = () => ['go to https://nope.invalid/'] // typed by the person: Page.navigate, whose error text is the failure
    const tool = byName('navigate')
    const args = tool.inputSchema.parse({ tab: 't1', url: 'https://nope.invalid/' })
    const r = await tool.run(ctx, args, await tool.facts(ctx, args))
    expect(r).toMatchObject({ ok: false, code: 'navigation_failed' })
  })

  test('R101 P3: an address the person did not type is entered from the page (location.assign), a typed one with Page.navigate', async () => {
    const calls = async (typed: boolean) => {
      const host = newHost({ tabs: [tab('t1')], acquire: () => new FakeTransport(pageResponder()) })
      const ctx = makeCtx(host, ['t1'])
      if (typed) ctx.userMessages = () => ['please open https://other.test/page?x=1']
      const tool = byName('navigate')
      const args = tool.inputSchema.parse({ tab: 't1', url: 'https://other.test/page?x=1' })
      await tool.run(ctx, args, await tool.facts(ctx, args))
      return host.transports.get('t1')!.calls
    }
    const lifted = await calls(false)
    expect(lifted.some((c) => c.method === 'Page.navigate')).toBe(false)
    expect(lifted.some((c) => c.method === 'Runtime.evaluate' && String((c.params as any).expression).includes('location.assign("https://other.test/page?x=1")'))).toBe(true)
    const typed = await calls(true)
    expect(typed.some((c) => c.method === 'Page.navigate')).toBe(true)
    expect(typed.some((c) => c.method === 'Runtime.evaluate' && String((c.params as any).expression).includes('location.assign'))).toBe(false)
  })

  test('back/forward facts carry the history entry URL', async () => {
    const host = newHost({
      tabs: [tab('t1', { url: 'https://a.test/two' })],
      acquire: () =>
        new FakeTransport(
          pageResponder((m) =>
            m === 'Page.getNavigationHistory'
              ? { currentIndex: 1, entries: [{ id: 1, url: 'https://a.test/one' }, { id: 2, url: 'https://a.test/two' }, { id: 3, url: 'https://a.test/three' }] }
              : undefined,
          ),
        ),
    })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('navigate')
    expect((await tool.facts(ctx, tool.inputSchema.parse({ tab: 't1', action: 'back' }))).destinationUrl).toBe('https://a.test/one')
    expect((await tool.facts(ctx, tool.inputSchema.parse({ tab: 't1', action: 'forward' }))).destinationUrl).toBe('https://a.test/three')
  })
})

describe('screenshot', () => {
  test('uses host.captureTab with masking on and returns JPEG base64', async () => {
    const host = newHost({ tabs: [tab('t1')], captured: new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]) })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('screenshot')
    const args = tool.inputSchema.parse({ tab: 't1', quality: 50 })
    const r = await tool.run(ctx, args, await tool.facts(ctx, args))
    expect(r.ok).toBe(true)
    if (r.ok) {
      const data = r.data as { image: { mediaType: string; base64: string } }
      expect(data.image.mediaType).toBe('image/jpeg')
      expect(Buffer.from(data.image.base64, 'base64')[0]).toBe(0xff)
    }
    expect(host.calls.find((c) => c.fn === 'captureTab')!.args).toEqual(['t1', { quality: 50, mask: true }])
    // and never via a raw CDP screenshot
    expect(host.transports.size).toBe(0)
  })

  test('an empty capture is an error, not a blank image', async () => {
    const host = newHost({ tabs: [tab('t1')], captured: new Uint8Array() })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('screenshot')
    const r = await tool.run(ctx, {}, await tool.facts(ctx, { tab: 't1' }))
    expect(r).toMatchObject({ ok: false })
  })
})

describe('snapshot / grep over a scripted page', () => {
  test('snapshot returns raw page text with refs (no envelope: the dispatcher adds it)', async () => {
    const host = newHost({ tabs: [tab('t1')] })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('snapshot')
    const r = await tool.run(ctx, { tab: 't1' }, await tool.facts(ctx, { tab: 't1' }))
    expect(r.ok).toBe(true)
    if (r.ok) {
      const text = (r.data as { text: string }).text
      expect(text).toContain('button "Buy now" [ref=e1]')
      expect(text).not.toContain('UNTRUSTED')
    }
  })

  test('act facts on a ref resolve role/name/backendNodeId from CDP; stale refs are not_sent errors', async () => {
    const host = newHost({
      tabs: [tab('t1')],
      acquire: () =>
        new FakeTransport(
          pageResponder((method) => {
            if (method === 'DOM.resolveNode') return { object: { objectId: 'obj1' } }
            if (method === 'Runtime.callFunctionOn')
              return {
                result: {
                  value: {
                    tag: 'button', type: 'submit', autocomplete: '', id: 'buy', name: '', placeholder: '', ariaLabel: '', title: '', inputMode: '', labelsText: '', roleAttr: '', isEditable: false,
                    formAction: 'https://pay.test/charge', formMethod: 'post', frameUrl: 'https://example.com/', rect: { x: 1, y: 2, width: 3, height: 4 }, nearbyText: 'Buy now | total 10 EUR',
                  },
                },
              }
            return undefined
          }),
        ),
    })
    const ctx = makeCtx(host, ['t1'])
    const snap = byName('snapshot')
    await snap.run(ctx, { tab: 't1' }, await snap.facts(ctx, { tab: 't1' }))
    const act = byName('act')
    const args = act.inputSchema.parse({ tab: 't1', kind: 'click', ref: 'e1' })
    const facts = await act.facts(ctx, args)
    expect(facts).toMatchObject({ tool: 'act', kind: 'click', effect: 'write', tabId: 't1', profileId: 'p-home', origin: 'https://example.com' })
    expect(facts.target).toMatchObject({
      ref: 'e1', role: 'button', name: 'Buy now', tagName: 'button', inputType: 'submit', backendNodeId: 11,
      formAction: 'https://pay.test/charge', formMethod: 'post', isCredentialField: false, isPaymentField: false, isOtpField: false,
      frameUrl: 'https://example.com/', documentId: 'main:L1',
    })

    await expect(act.facts(ctx, act.inputSchema.parse({ tab: 't1', kind: 'click', ref: 'e99' }))).rejects.toMatchObject({ code: 'stale_ref' })
  })

  test('run() with a signal aborted after facts => cancelled, not_sent, and nothing dispatched', async () => {
    const transport = new FakeTransport(
      pageResponder((method) => {
        if (method === 'DOM.resolveNode') return { object: { objectId: 'obj1' } }
        if (method === 'Runtime.callFunctionOn') return { result: { value: { tag: 'button', type: '', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', title: '', inputMode: '', labelsText: '', roleAttr: '', isEditable: false } } }
        return undefined
      }),
    )
    const host = newHost({ tabs: [tab('t1')], acquire: () => transport })
    const live = makeCtx(host, ['t1'])
    const snap = byName('snapshot')
    await snap.run(live, { tab: 't1' }, await snap.facts(live, { tab: 't1' }))
    const act = byName('act')
    const args = act.inputSchema.parse({ tab: 't1', kind: 'click', ref: 'e1' })
    const facts = await act.facts(live, args)
    const ctl = new AbortController()
    ctl.abort()
    const r = await act.run(makeCtx(host, ['t1'], { signal: ctl.signal }), args, facts)
    expect(r).toMatchObject({ ok: false, code: 'cancelled', delivery: 'not_sent' })
    expect(transport.methods().filter((m) => m.startsWith('Input.'))).toEqual([])
  })

  test('act argument validation happens in facts (nothing reaches CDP)', async () => {
    const host = newHost({ tabs: [tab('t1')] })
    const ctx = makeCtx(host, ['t1'])
    const act = byName('act')
    const bad = [
      { kind: 'click' },
      { kind: 'type', ref: 'e1' },
      { kind: 'fill', ref: 'e1' },
      { kind: 'fill', ref: 'e1', text: 'a', fields: [{ ref: 'e2', text: 'b' }] },
      { kind: 'select', ref: 'e1' },
      { kind: 'press' },
      { kind: 'press', key: 'NotAKey' },
      { kind: 'scroll' },
      { kind: 'drag', ref: 'e1' },
    ]
    for (const args of bad) {
      await expect(act.facts(ctx, act.inputSchema.parse({ tab: 't1', ...args })), JSON.stringify(args)).rejects.toMatchObject({ code: 'invalid_args' })
    }
    expect(host.calls.some((c) => c.fn === 'acquireCdp')).toBe(false)
  })

  test('grep: invalid regex is invalid_args; matches keep refs', async () => {
    const host = newHost({ tabs: [tab('t1')] })
    const ctx = makeCtx(host, ['t1'])
    const grep = byName('grep')
    const bad = await grep.run(ctx, { tab: 't1', pattern: '(', over: 'ax' }, await grep.facts(ctx, { tab: 't1', pattern: '(' }))
    expect(bad).toMatchObject({ ok: false, code: 'invalid_args' })
    const args = grep.inputSchema.parse({ tab: 't1', pattern: 'buy' })
    const r = await grep.run(ctx, args, await grep.facts(ctx, args))
    expect(r.ok && (r.data as { text: string }).text).toContain('[ref=e1]')
  })
})

describe('upload / download guards', () => {
  test('upload rejects relative paths in facts', async () => {
    const host = newHost({ tabs: [tab('t1')] })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('upload')
    const snap = byName('snapshot')
    await snap.run(ctx, { tab: 't1' }, await snap.facts(ctx, { tab: 't1' }))
    // facts resolves the ref first; a button ref is fine to resolve, the path check is what must fire.
    await expect(tool.facts(ctx, tool.inputSchema.parse({ tab: 't1', ref: 'e1', files: ['relative/file.txt'] }))).rejects.toThrow()
  })

  test('R1-WEBLANG download by address: the browser saves the file (a PDF opened as a page is never a download), the answer names it', async () => {
    const host = newHost({ tabs: [tab('t1')] }) as ReturnType<typeof makeHost> & { downloadUrl?: (t: string, u: string) => Promise<unknown> }
    const asked: string[][] = []
    host.downloadUrl = async (t, u) => (asked.push([t, u]), { ok: true, filename: 'dummy.pdf' })
    const ctx = makeCtx(host, ['t1'])
    const tool = byName('download')
    const args = tool.inputSchema.parse({ tab: 't1', url: 'https://a.test/files/dummy.pdf' })
    const res = (await tool.run(ctx, args, await tool.facts(ctx, args))) as { ok: boolean; data?: { text: string; started: boolean; filename?: string } }
    expect(res.ok).toBe(true)
    expect(res.data?.started).toBe(true)
    expect(res.data?.filename).toBe('dummy.pdf')
    expect(res.data?.text).toContain('dummy.pdf')
    expect(res.data?.text).toMatch(/Downloads/)
    expect(asked).toEqual([['t1', 'https://a.test/files/dummy.pdf']])
    // the tab was NOT navigated to the file (that would show the PDF viewer and download nothing)
    expect([...host.transports.values()].flatMap((t) => t.calls).filter((c) => c.method === 'Page.navigate')).toHaveLength(0)
  })

  test('R1-WEBLANG download by address: a refused or never-started download is an honest failure, not a success', async () => {
    for (const why of ['blocked', 'not_started'] as const) {
      const host = newHost({ tabs: [tab('t1')] }) as ReturnType<typeof makeHost> & { downloadUrl?: (t: string, u: string) => Promise<unknown> }
      host.downloadUrl = async () => ({ ok: false, why })
      const ctx = makeCtx(host, ['t1'])
      const tool = byName('download')
      const args = tool.inputSchema.parse({ tab: 't1', url: 'https://a.test/setup.msi' })
      const res = (await tool.run(ctx, args, await tool.facts(ctx, args))) as { ok: boolean; code?: string; message?: string }
      expect(res.ok).toBe(false)
      expect(res.code).toBe(why === 'blocked' ? 'blocked_by_policy' : 'navigation_failed')
      // DL1: what the model is told to say is plain: nothing was saved, and why (no jargon word for the person)
      if (why === 'blocked') expect(res.message).toMatch(/not saved/)
    }
  })

  // DL2: a question at the file event is a flow: the call waits for the person's answer, starts the same address once more on Allow, and reports the real end
  const askedHost = (answers: Array<'allowed' | 'denied' | 'timeout' | 'stopped' | 'never'>, started: string[] = []) => {
    const host = newHost({ tabs: [tab('t1')] }) as ReturnType<typeof makeHost> & { downloadUrl?: (t: string, u: string) => Promise<unknown> }
    let n = 0
    host.downloadUrl = async (_t, u) => {
      started.push(u)
      const a = answers[n++]
      if (a === undefined) return { ok: true, filename: 'dummy.pdf' }
      return { ok: false, why: 'asked', ask: a === 'never' ? new Promise(() => {}) : Promise.resolve(a) }
    }
    return host
  }
  const runDownload = async (host: ReturnType<typeof askedHost>, signal?: AbortSignal) => {
    const ctx = makeCtx(host, ['t1'], signal ? { signal } : {})
    const tool = byName('download')
    const args = tool.inputSchema.parse({ tab: 't1', url: 'https://a.test/files/dummy.pdf' })
    return (await tool.run(ctx, args, await tool.facts(ctx, args))) as { ok: boolean; code?: string; message?: string; data?: { text: string; started: boolean; filename?: string } }
  }
  test('DL2: Allow: the same address is started once more and the answer names the saved file', async () => {
    const started: string[] = []
    const res = await runDownload(askedHost(['allowed'], started))
    expect(started).toEqual(['https://a.test/files/dummy.pdf', 'https://a.test/files/dummy.pdf'])
    expect(res.ok).toBe(true)
    expect(res.data?.started).toBe(true)
    expect(res.data?.filename).toBe('dummy.pdf')
    expect(res.data?.text).toMatch(/Downloads/)
  })
  test('DL2: Deny / time-out: nothing is saved, no second start, the answer says so plainly', async () => {
    for (const a of ['denied', 'timeout'] as const) {
      const started: string[] = []
      const res = await runDownload(askedHost([a], started))
      expect(started).toHaveLength(1)
      expect(res.ok).toBe(false)
      expect(res.code).toBe('denied_by_user')
      expect(res.message).toMatch(a === 'denied' ? /said no/ : /not answered in time/)
      expect(res.message).toMatch(/nothing was saved/)
    }
  })
  test('DL2: Stop while the question is open (the answer ends stopped, or the tool signal aborts): cancelled, nothing saved, no retry', async () => {
    const started: string[] = []
    expect((await runDownload(askedHost(['stopped'], started))).code).toBe('cancelled')
    const ac = new AbortController()
    const p = runDownload(askedHost(['never'], started), ac.signal)
    await new Promise((r) => setTimeout(r, 30))
    ac.abort()
    expect((await p).code).toBe('cancelled')
    expect(started).toHaveLength(2)
  })
  test('DL2: a file that changed after the answer asks again; at most two rounds, then it is refused (nothing saved)', async () => {
    const started: string[] = []
    const again = await runDownload(askedHost(['allowed', 'allowed'], started))
    expect(again.ok).toBe(true)
    expect(started).toHaveLength(3)
    const started2: string[] = []
    const res = await runDownload(askedHost(['allowed', 'allowed', 'allowed'], started2))
    expect(res.ok).toBe(false)
    expect(res.code).toBe('blocked_by_policy')
    expect(started2).toHaveLength(3)
  })

  test('download requires exactly one of ref or url', () => {
    const tool = byName('download')
    expect(() => tool.inputSchema.parse({ tab: 't1' })).toThrow()
    expect(() => tool.inputSchema.parse({ tab: 't1', ref: 'e1', url: 'https://a.test/f' })).toThrow()
    expect(tool.inputSchema.parse({ tab: 't1', url: 'https://a.test/f' })).toBeTruthy()
  })
})
