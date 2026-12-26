import { afterEach, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { createBrowserTools } from '../../src/tools'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!
const hosts: Array<ReturnType<typeof makeHost>> = []
afterEach(() => {
  for (const h of hosts.splice(0)) disposePageSessions(h)
})

const tabClosedError = () => Object.assign(new Error('The debugger session ended: the tab was closed.'), { code: 'tab_closed' })

/**
 * A page where clicking works end to end. `onRelease` runs when the click's mouseReleased arrives (the moment the click is
 * "in flight"); `breakAfter` decides what every later CDP call does.
 */
function clickable(opts: { onRelease?: (host: ReturnType<typeof makeHost>) => void; afterRelease?: (method: string) => unknown }) {
  let released = false
  const host: ReturnType<typeof makeHost> = makeHost({
    tabs: [tab('t1')],
    acquire: () =>
      new FakeTransport(
        pageResponder((method, params) => {
          if (released && !method.startsWith('Input.')) {
            const out = opts.afterRelease?.(method)
            if (out !== undefined) return out
          }
          if (method === 'DOM.resolveNode') return { object: { objectId: 'o1' } }
          if (method === 'DOM.getContentQuads') return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] }
          if (method === 'Input.dispatchMouseEvent') {
            if (params?.type === 'mouseReleased') {
              released = true
              opts.onRelease?.(host)
            }
            return {}
          }
          if (method === 'Runtime.callFunctionOn') {
            const decl = String(params?.functionDeclaration ?? '')
            if (decl.includes('sliceMs')) return { result: { value: { ok: true, waited: 0 } } }
            if (decl.includes('readOnly')) return { result: { value: { tag: 'button', type: '', disabled: false, readOnly: false, editable: false } } }
            if (decl.includes('formAction')) {
              return { result: { value: { tag: 'button', type: 'button', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', title: '', inputMode: '', labelsText: '', roleAttr: '', isEditable: false } } }
            }
            if (decl.includes('elementFromPoint')) return { result: { value: { ok: true } } }
            if (decl.includes('isConnected')) return { result: { value: true } }
            if (decl.includes('MutationObserver')) return { result: { value: 50 } }
            return { result: { value: undefined } }
          }
          if (method === 'Runtime.evaluate' && String(params?.expression) === 'document') return { result: { objectId: 'doc1' } }
          return undefined
        }),
      ),
  })
  hosts.push(host)
  return host
}

async function clickBuyNow(host: ReturnType<typeof makeHost>, extra: Record<string, unknown> = {}) {
  const ctx = makeCtx(host, ['t1'])
  const snap = tool('snapshot')
  await snap.run(ctx, { tab: 't1' }, await snap.facts(ctx, { tab: 't1' }))
  const act = tool('act')
  const args = act.inputSchema.parse({ tab: 't1', kind: 'click', ref: 'e1', ...extra })
  return act.run(ctx, args, await act.facts(ctx, args))
}

describe('a tab that disappears while an action is in flight', () => {
  test('control: the click works end to end in this fake', async () => {
    const host = clickable({})
    const r = await clickBuyNow(host)
    expect(r).toMatchObject({ ok: true, delivery: 'done' })
  })

  test('tab closed after the click was sent and the page change cannot be read => delivery unknown, not ok/done', async () => {
    const host = clickable({
      onRelease: (h) => {
        h.tabs.delete('t1')
      },
      afterRelease: () => tabClosedError(),
    })
    const r = await clickBuyNow(host)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.delivery).toBe('unknown')
      expect(r.message).toMatch(/tab was closed/)
      expect(r.message).toMatch(/may or may not have taken effect/)
      expect(r.retryable).toBe(false)
    }
  })

  test('same with diff:none (nothing is read afterwards, but the tab is gone)', async () => {
    const host = clickable({ onRelease: (h) => void h.tabs.delete('t1') })
    const r = await clickBuyNow(host, { diff: 'none' })
    expect(r).toMatchObject({ ok: false, delivery: 'unknown' })
  })

  test('the tab_closed error code alone is enough (host still lists the tab for a moment)', async () => {
    const host = clickable({ afterRelease: () => tabClosedError() })
    const r = await clickBuyNow(host)
    expect(r).toMatchObject({ ok: false, delivery: 'unknown' })
  })

  test('a generic failure to read the diff after a delivered click stays ok/done with the note (the click did happen)', async () => {
    const host = clickable({ afterRelease: (method) => (method.startsWith('Accessibility.') ? new Error('Accessibility tree unavailable') : undefined) })
    const r = await clickBuyNow(host)
    expect(r).toMatchObject({ ok: true, delivery: 'done' })
    if (r.ok) expect(String((r.data as { diff?: string }).diff)).toMatch(/could not read the page change/)
  })
})
