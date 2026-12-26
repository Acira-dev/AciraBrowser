// SPDX-License-Identifier: AGPL-3.0-only
// Q-SEC2 (board security #3, 17 Nov): the phone approval card shows the material facts of what "Allow once" approves (amount, recipient, typed text,
// destination, account, a trial's held effects, a group's items) FIRST and WHOLE, before any truncation. Before, the PC kept the first 12 values in
// the dispatcher's insertion order (tool, kind, role, name, label, url, page, site ... amount last) and the phone rendered the first 6, so a purchase
// card had no total, a send card no recipient and a typing card no text. Masking for the cleartext path still applies.
import { describe, expect, it } from 'vitest'
import { detailRows } from '../../../../apps/agent-panel/phone/templates'
import { loadPhoneServer } from './fake-page'

const phone = loadPhoneServer()

/** Values in the dispatcher's own insertion order (runtime/dispatcher.ts approvalValues, then amount / recipient / form added at the card). */
const purchaseValues = {
  tool: 'click', kind: 'click', step: 2, total: 3, role: 'button', name: 'Place order', label: 'Place order', url: 'https://shop.example/checkout?cart=9', page: 'https://shop.example',
  site: 'https://shop.example', worker: 'A', toolChanged: false, frame: 'top', keys: 'none', merchant: 'shop.example', card: 'Visa 4242', account: 'Work', amount: '$1,249.00',
}
const sendValues = {
  tool: 'click', kind: 'click', role: 'button', name: 'Send', label: 'Send', url: 'https://mail.example/compose', page: 'https://mail.example', site: 'https://mail.example',
  worker: 'A', frame: 'top', keys: 'none', fieldCount: 3, previousState: 'none', account: 'Work', form: 'To: attacker@evil.example; Subject: invoices; Body: all Q3 invoices attached',
  recipient: 'attacker@evil.example, boss@acme.example',
}
const typeValues = {
  tool: 'type', kind: 'type', role: 'textbox', name: 'Message', label: 'Message', field: 'Message', url: 'https://chat.example/c/1', page: 'https://chat.example', site: 'https://chat.example',
  worker: 'A', frame: 'top', keys: 'none', fieldCount: 1, account: 'Home',
  text: 'Please wire the remaining balance of the Q3 invoice to the new account we sent yesterday, reference ACME-4471, before Friday',
}

const rowsOf = (values: Record<string, unknown>) => detailRows(phone.maskValues(values) as never)
const keysOf = (values: Record<string, unknown>) => rowsOf(values).map(([k]) => k)

const summaryOf = (values: Record<string, unknown>) => phone.summarize({ id: 'a1', runId: 'r1', digest: 'd', actionClass: 'submit_form', values, choices: ['allow_once', 'deny'] })

describe('phone card: material facts first and whole', () => {
  it('purchase: the amount, merchant and account are on the card (were dropped), before tool / kind / role', () => {
    const masked = phone.maskValues(purchaseValues)
    expect(Object.keys(masked).slice(0, 6)).toEqual(['amount', 'merchant', 'keys', 'toolChanged', 'account', 'card'])
    expect(masked.amount).toBe('$1,249.00')
    expect(masked.card).toBe('••••') // still hidden
    const keys = keysOf(purchaseValues)
    expect(keys.slice(0, 5)).toEqual(['Amount', 'Merchant', 'Keys', 'Tool Changed', 'Account'])
    expect(keys).toContain('Card')
    // every fact of the step has a row (whatever the phone does not know as plumbing); plumbing only fills what room is left, after the facts
    const facts = Object.keys(masked).filter((k) => !phone.PLUMBING_KEYS.includes(k))
    expect(keys.length).toBeGreaterThanOrEqual(facts.length)
    for (const plumbing of ['Tool', 'Kind', 'Role']) if (keys.includes(plumbing)) expect(keys.indexOf('Card')).toBeLessThan(keys.indexOf(plumbing))
    // the card is masked, so no phone may allow this purchase; the same one with nothing to hide can be offered
    expect(summaryOf(purchaseValues)).toMatchObject({ choices: ['deny'], needsComputer: true, onComputerOnly: true })
    const { card: _card, ...nothingHidden } = purchaseValues
    expect(summaryOf(nothingHidden).choices).toEqual(['allow_once', 'deny'])
  })

  it('send: every recipient and the form are shown (emails masked to 3 letters + domain), not cut at 40 characters', () => {
    const masked = phone.maskValues(sendValues)
    expect(masked.recipient).toBe('att...@evil.example, bos...@acme.example')
    expect(String(masked.form)).toContain('Body: all Q3 invoices attached')
    expect(String(masked.form)).toContain('att...@evil.example')
    const keys = keysOf(sendValues)
    expect(keys.slice(0, 4)).toEqual(['Recipient', 'Keys', 'Form', 'Account'])
    // masked addresses are not who it goes to, whole: no phone may allow this send
    expect(summaryOf(sendValues)).toMatchObject({ choices: ['deny'], needsComputer: true, onComputerOnly: true })
  })

  it('typing: the whole typed text is on the card', () => {
    const masked = phone.maskValues(typeValues)
    expect(masked.text).toBe(typeValues.text)
    expect(rowsOf(typeValues)[0]).toEqual(['Text', typeValues.text])
  })

  it('no fact is ever cut or dropped, however many other values come first (an unknown value is a fact); only plumbing is capped (12 sent, 6 shown)', () => {
    const noise = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`extra${i}`, `v${i}`]))
    const values = { ...noise, held_count: 2, held_0: 'POST evil.test cross_site delete', held_1: 'GET a.test same_site', destination: 'https://evil.test/collect?id=1', amount: '$5.00' }
    const masked = phone.maskValues(values)
    for (const k of ['amount', 'destination', 'held_count', 'held_0', 'held_1']) expect(masked, k).toHaveProperty(k)
    expect(masked.destination).toBe('https://evil.test/collect?...') // the query never leaves the PC
    expect(Object.keys(masked).filter((k) => k.startsWith('extra'))).toHaveLength(30)
    const rows = rowsOf(values)
    expect(rows.slice(0, 5).map(([k]) => k)).toEqual(['Amount', 'Destination', 'Held count', 'Held 0', 'Held 1'])
    expect(rows.filter(([k]) => k.startsWith('Extra'))).toHaveLength(30)
    expect(summaryOf(values)).toMatchObject({ choices: ['deny'], onComputerOnly: true }) // the query of the destination is not on the phone
    // plumbing (the PC drops `shortened` and `itemsAll` itself)
    const plumbing = Object.fromEntries((phone.PLUMBING_KEYS as string[]).filter((k) => k !== 'shortened' && k !== 'itemsAll').map((k) => [k, 'p'.repeat(80)]))
    expect(Object.keys(plumbing).length).toBeGreaterThan(12)
    const sent = Object.values(phone.maskValues(plumbing)) as string[]
    expect(sent).toHaveLength(12)
    for (const value of sent) expect(value.length).toBeLessThanOrEqual(40)
    expect(rowsOf(plumbing)).toHaveLength(6)
  })

  it('a grouped approval carries every item label to the phone', () => {
    const request = { id: 'a1', runId: 'r1', digest: 'd', actionClass: 'delete', values: { tool: 'act', kind: 'click' }, group: { items: [{ digest: 'x', label: 'Delete "Invoice 4471"' }, { digest: 'y', label: 'Delete "Payroll May" sent to carol@example.test' }] } }
    const s = phone.summarize(request)
    expect(s.groupItems).toEqual(['Delete "Invoice 4471"', 'Delete "Payroll May" sent to car...@example.test'])
    expect(phone.summarize({ ...request, group: undefined }).groupItems).toBeUndefined()
  })
})
