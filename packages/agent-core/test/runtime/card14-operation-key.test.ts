// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD14: "one no is enough" (MAX_DENIALS_PER_OP = 1) is only safe when two operations that differ in ANY material field are never the same operation.
// Property-style table: one row per material field, a pair of operations that differ in exactly that field. For every pair:
//   - the operation keys differ (a no to one is not a no to the other: nothing is refused silently that the person never answered),
//   - the approval digests differ (an approval for one is not accepted for the other: no false allow),
//   - the denial memory of the dispatcher (Map keyed by operation key, threshold MAX_DENIALS_PER_OP) does not silence the other.
// The volatile parts (DOM node ids) are the one deliberate exception: same key (a reloaded page is the same operation), different digest (an approval is bound to the element).
import { describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { MAX_DENIALS_PER_OP } from '../../src/runtime/dispatcher'
import { approvalDigest, diffMaterial, materialOf, operationKey, type PageMaterial } from '../../src/runtime/material'

type Over = { facts?: Partial<ActionFacts>; target?: Partial<NonNullable<ActionFacts['target']>>; page?: PageMaterial; amount?: string; acting?: string; card?: string; actionClass?: string }

/** a form field's control (the fields of a fill carry the same facts as any target) */
const fieldTarget = (name: string, backendNodeId: number) => ({ ref: 'f1', role: 'textbox', name, backendNodeId }) as unknown as NonNullable<ActionFacts['target']>

const baseFacts = (): ActionFacts => ({
  tool: 'act',
  kind: 'click',
  effect: 'write',
  tabId: 'tab-1',
  profileId: 'prof-a',
  url: 'https://mail.test/inbox',
  origin: 'https://mail.test',
  target: { ref: 'e1', backendNodeId: 7, documentId: 'doc-1', role: 'button', name: 'Send message', nearbyText: 'Re: invoice 12' },
  acting: undefined,
} as unknown as ActionFacts)

function build(over: Over = {}): { facts: ActionFacts; key: string; digest: string; m: ReturnType<typeof materialOf> } {
  const facts: ActionFacts = { ...baseFacts(), ...(over.facts ?? {}) }
  if (over.target) facts.target = { ...facts.target!, ...over.target }
  const m = materialOf(facts, over.actionClass ?? 'send_message', over.page, over.amount, { ...(over.acting ? { account: over.acting } : {}), ...(over.card ? { card: over.card } : {}) })
  return { facts, m, key: operationKey(facts, m), digest: approvalDigest(facts, m) }
}

interface Row {
  field: string
  a: Over
  b: Over
  /** false = a field the digest binds through the page-side material (not visible in these bare facts) */
  digest?: boolean
}

const ROWS: Row[] = [
  { field: 'tool', a: {}, b: { facts: { tool: 'other_tool' } } },
  { field: 'action kind', a: {}, b: { facts: { kind: 'press' } } },
  { field: 'action class', a: {}, b: { actionClass: 'delete' } },
  { field: 'profile (account separation)', a: {}, b: { facts: { profileId: 'prof-b' } } },
  { field: 'tab', a: {}, b: { facts: { tabId: 'tab-2' } } },
  { field: 'the account the page acts as', a: { acting: 'm...@home.test' }, b: { acting: 'e...@other.test' } },
  { field: 'page origin', a: {}, b: { facts: { origin: 'https://mail2.test', url: 'https://mail2.test/inbox' } } },
  { field: 'frame origin', a: {}, b: { target: { frameUrl: 'https://pay.other.test/frame' } } },
  { field: 'control name', a: {}, b: { target: { name: 'Send later' } } },
  { field: 'control role', a: {}, b: { target: { role: 'link' } } },
  { field: 'link address (href)', a: {}, b: { target: { href: 'https://mail.test/out' } } },
  { field: 'form action', a: {}, b: { target: { formAction: 'https://evil.test/post' } } },
  { field: 'row text around the control (another row of a list)', a: {}, b: { target: { nearbyText: 'Re: invoice 99', backendNodeId: 8 } } },
  { field: 'typed text', a: { facts: { kind: 'type', text: 'see you at 9' } }, b: { facts: { kind: 'type', text: 'see you at 10' } } },
  { field: 'a form field value', a: { facts: { kind: 'fill', fields: [{ target: fieldTarget('To', 21), text: 'bob@x.test' }] } }, b: { facts: { kind: 'fill', fields: [{ target: fieldTarget('To', 21), text: 'eve@x.test' }] } } },
  { field: 'a form field control', a: { facts: { kind: 'fill', fields: [{ target: fieldTarget('To', 21), text: 'bob@x.test' }] } }, b: { facts: { kind: 'fill', fields: [{ target: fieldTarget('Cc', 22), text: 'bob@x.test' }] } } },
  { field: 'key chord', a: { facts: { kind: 'press', keys: 'Enter' } }, b: { facts: { kind: 'press', keys: 'Delete' } } },
  { field: 'file path (same file name, another folder)', a: { facts: { kind: 'upload', files: ['C:\\Users\\a\\Documents\\tax.pdf'] } }, b: { facts: { kind: 'upload', files: ['C:\\Users\\a\\Desktop\\tax.pdf'] } } },
  { field: 'destination address', a: { facts: { destinationUrl: 'https://shop.test/pay' } }, b: { facts: { destinationUrl: 'https://shop.test/pay2' } } },
  { field: 'recipients the page shows', a: { page: { recipients: ['bob@x.test'] } }, b: { page: { recipients: ['eve@x.test'] } } },
  { field: 'recipients the layer read (chips)', a: { facts: { recipients: ['bob@x.test'] } }, b: { facts: { recipients: ['eve@x.test'] } } },
  { field: 'the saved card an order is paid with', actionClass: 'purchase', a: { actionClass: 'purchase', card: 'Visa ending 4242' }, b: { actionClass: 'purchase', card: 'Visa ending 1111' } } as Row,
  { field: 'a saved card filled vs none', a: { actionClass: 'purchase' }, b: { actionClass: 'purchase', card: 'Visa ending 4242' } },
  { field: 'the total', a: { amount: '$12.99' }, b: { amount: '$19.99' } },
  { field: 'the form around a submit', a: { page: { form: { fields: [{ label: 'Qty', value: '1' }] } } }, b: { page: { form: { fields: [{ label: 'Qty', value: '9' }] } } } },
  { field: 'the item a delete applies to', actionClass: 'delete', a: { actionClass: 'delete', facts: { target: { ref: 'e1', backendNodeId: 7, role: 'menuitem', name: 'Move to bin' } as never }, page: { object: { state: 'read', names: ['a.pdf'], count: 1 } } }, b: { actionClass: 'delete', facts: { target: { ref: 'e1', backendNodeId: 7, role: 'menuitem', name: 'Move to bin' } as never }, page: { object: { state: 'read', names: ['b.pdf'], count: 1 } } } } as Row,
  { field: 'connected app server', a: { facts: { connector: { server: 'mail', tool: 'send', args: '{"to":"a"}' } } }, b: { facts: { connector: { server: 'mail2', tool: 'send', args: '{"to":"a"}' } } } },
  { field: 'connected app tool', a: { facts: { connector: { server: 'mail', tool: 'send', args: '{"to":"a"}' } } }, b: { facts: { connector: { server: 'mail', tool: 'send_draft', args: '{"to":"a"}' } } } },
  { field: 'connected app arguments', a: { facts: { connector: { server: 'mail', tool: 'send', args: '{"to":"a"}' } } }, b: { facts: { connector: { server: 'mail', tool: 'send', args: '{"to":"b"}' } } } },
  { field: 'connected app tool schema (rug pull)', a: { facts: { connector: { server: 'mail', tool: 'send', args: '{}', schemaHash: 'h1' } } }, b: { facts: { connector: { server: 'mail', tool: 'send', args: '{}', schemaHash: 'h2' } } } },
  { field: 'vault item', a: { facts: { vault: { itemId: 'v1', revision: 1, kind: 'login', label: 'Work' } } }, b: { facts: { vault: { itemId: 'v2', revision: 1, kind: 'login', label: 'Work' } } } },
  { field: 'vault item revision', a: { facts: { vault: { itemId: 'v1', revision: 1, kind: 'login', label: 'Work' } } }, b: { facts: { vault: { itemId: 'v1', revision: 2, kind: 'login', label: 'Work' } } } },
  { field: 'vault part (identifier vs one-time code)', a: { facts: { vault: { itemId: 'v1', revision: 1, kind: 'login', label: 'Work', part: 'identifier' } } }, b: { facts: { vault: { itemId: 'v1', revision: 1, kind: 'login', label: 'Work', part: 'totp' } } } },
  { field: 'vault card order total', a: { facts: { vault: { itemId: 'c1', revision: 1, kind: 'card', label: 'Visa', order: { merchant: 'shop.test', totalMinor: 1299, currency: 'USD', display: '$12.99' } } } }, b: { facts: { vault: { itemId: 'c1', revision: 1, kind: 'card', label: 'Visa', order: { merchant: 'shop.test', totalMinor: 9999, currency: 'USD', display: '$99.99' } } } } },
  { field: 'saved document name', a: { facts: { kind: 'file_write', fileWrite: { format: 'docx', fileName: 'a.docx', folder: 'output', text: 'x' } } }, b: { facts: { kind: 'file_write', fileWrite: { format: 'docx', fileName: 'b.docx', folder: 'output', text: 'x' } } } },
  { field: 'saved document content', a: { facts: { kind: 'file_write', fileWrite: { format: 'docx', fileName: 'a.docx', folder: 'output', text: 'first draft' } } }, b: { facts: { kind: 'file_write', fileWrite: { format: 'docx', fileName: 'a.docx', folder: 'output', text: 'second draft' } } } },
  { field: 'saved document place', a: { facts: { kind: 'file_write', fileWrite: { format: 'docx', fileName: 'a.docx', folder: 'output', text: 'x' } } }, b: { facts: { kind: 'file_write', fileWrite: { format: 'docx', fileName: 'a.docx', folder: 'dialog', text: 'x' } } } },
  { field: 'payee the page chose', a: { facts: { selectedPayee: { state: 'selected', items: [{ value: 'Alice', source: 'radio' }] } } }, b: { facts: { selectedPayee: { state: 'selected', items: [{ value: 'Mallory', source: 'radio' }] } } }, digest: false },
]

describe('CARD14: two operations that differ in any material field are never the same operation', () => {
  for (const row of ROWS) {
    it(`${row.field}: other key, other digest, a no for one does not silence the other`, () => {
      const a = build(row.a)
      const b = build(row.b)
      expect(a.key, 'the operation key must tell them apart').not.toBe(b.key)
      if (row.digest !== false) expect(a.digest, 'an approval for one must not be accepted for the other').not.toBe(b.digest)
      // the dispatcher's denial memory: the person said no to A (MAX_DENIALS_PER_OP times over); B is still asked
      const denied = new Map<string, number>()
      denied.set(a.key, MAX_DENIALS_PER_OP)
      expect((denied.get(a.key) ?? 0) >= MAX_DENIALS_PER_OP, 'A is refused without a card').toBe(true)
      expect((denied.get(b.key) ?? 0) >= MAX_DENIALS_PER_OP, 'B is not refused silently').toBe(false)
    })
  }

  it('the same operation twice (a reloaded page: new node id and document id) has ONE key; its digest is bound to the element', () => {
    const a = build()
    const b = build({ target: { backendNodeId: 99, documentId: 'doc-2', ref: 'e55' } })
    expect(b.key).toBe(a.key)
    expect(b.digest, 'an approval is bound to the element it was given for').not.toBe(a.digest)
  })

  it('the order of recipients / files and the case of an address do not make another operation', () => {
    const a = build({ facts: { recipients: ['Bob@X.test', 'amy@x.test'] } })
    const b = build({ facts: { recipients: ['amy@x.test', 'bob@x.test'] } })
    expect(b.key).toBe(a.key)
    expect(b.digest).toBe(a.digest)
    const f1 = build({ facts: { kind: 'upload', files: ['/a/x.pdf', '/b/y.pdf'] } })
    const f2 = build({ facts: { kind: 'upload', files: ['/b/y.pdf', '/a/x.pdf'] } })
    expect(f2.key).toBe(f1.key)
  })

  it('an account that changed while the card was open is a change since the person approved (never a silent run); a value never read is not a switch', () => {
    const asked = build({ acting: 'm...@home.test' }).m
    const now = build({ acting: 'e...@other.test' }).m
    expect(diffMaterial(asked, now)).toEqual([{ key: 'account', before: 'm...@home.test', after: 'e...@other.test' }])
    expect(diffMaterial(asked, build({ acting: 'm...@home.test' }).m)).toEqual([])
    expect(diffMaterial(build().m, build({ acting: 'e...@other.test' }).m), 'not read when the card was shown: nothing to compare').toEqual([])
  })

  it('an outside agent is not silenced forever by one no (nothing re-opens a refusal in an app Acira never sees)', async () => {
    const { MAX_DENIALS_PER_OP_EXTERNAL } = await import('../../src/runtime/dispatcher')
    expect(MAX_DENIALS_PER_OP).toBe(1)
    expect(MAX_DENIALS_PER_OP_EXTERNAL).toBeGreaterThan(MAX_DENIALS_PER_OP)
  })
})
