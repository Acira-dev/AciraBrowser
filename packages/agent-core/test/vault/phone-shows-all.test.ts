// SPDX-License-Identifier: AGPL-3.0-only
// The phone shows what "Allow once" approves. It gets every field of a fill and every argument of a connected-app call; when it cannot show something whole, only the computer may Allow it.

import { describe, expect, it } from 'vitest'
import { loadPhoneServer } from './fake-page'

const phone = loadPhoneServer()
const approval = (values: Record<string, unknown>, actionClass = 'input_text') => ({ id: 'appr-1', runId: 'run-1', actionClass, tpl: `approval.${actionClass}`, values, origin: 'https://shop.test', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false })

describe('the phone card', () => {
  it('a short step can still be allowed on the phone', () => {
    const s = phone.summarize(approval({ kind: 'type', text: 'hello' }))
    expect(s.choices).toEqual(['allow_once', 'deny'])
    expect(s.needsComputer).toBeUndefined()
  })

  it('lists every value of a fill of several fields and every argument of a connected-app call, masked as before', () => {
    const fill = phone.summarize(approval({ kind: 'fill', fieldList: JSON.stringify([['Email', 'mallory@evil.example'], ['Note', 'two\nCc: boss']]) }))
    expect(fill.values.text).toBe('Email: "mal...@evil.example"\nNote: "two\\nCc: boss"')
    expect(fill.values.fieldList).toBeUndefined()
    const call = phone.summarize(approval({ kind: 'connector', args: '{"a":1…', argAll: 'a: 1\nzz_last: the end' }, 'connector_read'))
    expect(call.values.args).toBe('a: 1\nzz_last: the end')
    expect(call.values.argAll).toBeUndefined()
  })

  it('carries the message of a Send click, what a delete applies to and a connected-app call\'s items whole, among the material facts', () => {
    const noise = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`other${i}`, 'x']))
    const s = phone.summarize(approval({ ...noise, message: `Meet at five. ${'More detail. '.repeat(10)}`, objectState: 'read', object: 'Quarterly plan\nBudget', objectCount: 2, items: '“Roadmap”', itemCount: 1 }, 'submit_form'))
    expect(s.values.message).toBe(`Meet at five. ${'More detail. '.repeat(10)}`)
    expect(s.values.object).toBe('Quarterly plan\nBudget')
    expect(s.values.items).toBe('“Roadmap”')
    expect(s.choices).toEqual(['allow_once', 'deny'])
  })

  const notWhole: Array<[string, Record<string, unknown>]> = [
    ['a message longer than the card carries', { message: 'start', messageEnd: 'end', messageHidden: 3000, messageAll: 'a '.repeat(2000) }],
    ['a message that is only its beginning and end', { message: 'start', messageEnd: 'end', messageHidden: 3000 }],
    ['a secret-looking message', { messageSecret: true }],
    ['a message nobody could read', { messageUnread: true }],
    ['a form whose every field is longer than the card', { form: 'a: b…', formAll: 'field: value\n'.repeat(60) }],
    ['items left out', { items: 'one', itemCount: 9, itemMore: 8 }],
    ['more objects than are named', { objectState: 'read', object: 'one', objectCount: 4 }],
    ['an object nobody could read', { objectState: 'unreadable' }],
    ['a value the runtime shortened', { object: 'a long na…', shortened: 'object' }],
    ['a field name the runtime shortened', { fieldList: JSON.stringify([['A', 'b']]), shortened: 'fieldList' }],
    ['a query taken out of the destination', { destination: 'https://a.test/p?data=secret-things' }],
    ['a fragment taken out of an address in the text', { text: 'open https://a.test/p#payload now' }],
    ['a long path shortened in an argument', { argAll: `url: https://a.test/${'p'.repeat(120)}` }],
    ['a query taken out of a filled field', { fieldList: JSON.stringify([['Link', 'https://a.test/?k=v']]) }],
    ['a masked recipient', { recipient: 'john.doe@example.test' }],
    ['a masked number', { text: 'wire to 123456789012' }],
    ['a hidden card', { card: 'Visa ending 4242' }],
  ]
  for (const [what, values] of notWhole) {
    it(`offers no Allow on any phone for ${what}`, () => {
      const s = phone.summarize(approval(values, 'submit_form'))
      expect(s.choices).toEqual(['deny'])
      expect(s.needsComputer).toBe(true)
      expect(s.onComputerOnly).toBe(true)
      expect(s.values.shortened).toBeUndefined()
    })
  }

  it('does not offer Allow for a grouped yes with an item it cannot show whole', () => {
    const s = phone.summarize({ ...approval({}, 'delete'), group: { items: [{ digest: 'a', label: 'Delete mail from john.doe@example.test' }] } })
    expect(s.choices).toEqual(['deny'])
  })

  it('never offers Allow for a step it cannot show whole, whatever the kind of step', () => {
    for (const values of [{ text: 'a '.repeat(600) }, { fieldList: JSON.stringify([['A', 'a '.repeat(300)], ['B', 'b']]) }, { argAll: `k: ${'v '.repeat(600)}` }, { form: 'f '.repeat(300) }]) {
      const s = phone.summarize(approval(values))
      expect(s.choices).toEqual(['deny'])
      expect(s.needsComputer).toBe(true)
    }
  })
})
