// EXEC5a item 7 in a REAL Chromium: the row a control belongs to: read in a table and in a virtualized list, remembered when judged, refused when another item sits under the same element,
// shown in the receipt clipped and masked.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { readRowContext, rememberRow, rowKey, rowReceipt, takeRememberedRow } from '../../src/cdp/row-context'
import { realChromium, type RealChromium } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
beforeAll(async () => {
  chrome = await realChromium()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
})
const run = (name: string, fn: () => Promise<void>, timeout = 30_000) =>
  test(name, async (ctx) => {
    if (!chrome) return ctx.skip()
    await fn()
  }, timeout)
const enc = (html: string): string => `data:text/html,${encodeURIComponent(html)}`

const TABLE = `<table><tbody>
<tr><td>Invoice 1041</td><td>Acme Ltd</td><td>412.00</td><td><button id=d1>Delete</button></td></tr>
<tr><td>Invoice 1042</td><td>Globex</td><td>99.00</td><td><button id=d2>Delete</button></td></tr></tbody></table><button id=lone>Save</button>
<ul id=v><li><span>Row A</span> <button id=va>Open</button></li><li><span>Row B</span> <button id=vb>Open</button></li></ul>`

describe('EXEC5a 7: row context', () => {
  run('a control in a table row or a list item reports its row text; a control outside any row reports none', async () => {
    const p = await chrome!.open(enc(TABLE))
    const sess = p.api
    expect((await readRowContext(sess, await p.node('#d2')))?.text).toContain('Invoice 1042 Globex 99.00')
    expect((await readRowContext(sess, await p.node('#vb')))?.text).toContain('Row B')
    expect(await readRowContext(sess, await p.node('#lone'))).toBeUndefined()
    await p.close()
  })
  run('a virtualized list that puts another item under the same element is detected: the remembered row differs from the live one', async () => {
    const p = await chrome!.open(enc(TABLE))
    const id = await p.node('#va')
    const before = await readRowContext(p.api, id)
    rememberRow('t1', 'e5', id, before)
    await p.evaluate("document.querySelector('#v li span').textContent='Row Z (recycled)'") // the same DOM node now shows another item
    const now = await readRowContext(p.api, id)
    const expected = takeRememberedRow('t1', 'e5', id)
    expect(expected).toBeDefined()
    expect(expected).not.toBe(rowKey(now!.text))
    expect(takeRememberedRow('t1', 'e5', id)).toBeUndefined() // consumed: a second run is judged again
    await p.close()
  })
  run('the first judgement wins: a re-check after an approval does not refresh the remembered row; relative times are not part of the identity', async () => {
    rememberRow('t2', 'e1', 7, { text: 'Invoice 1042 Globex 3 min ago', tag: 'tr' })
    rememberRow('t2', 'e1', 7, { text: 'Invoice 9999 Other', tag: 'tr' })
    expect(takeRememberedRow('t2', 'e1', 7)).toBe(rowKey('Invoice 1042 Globex 9 minutes ago'))
  })
  run('the receipt is clipped, scrubbed, hidden for a card-looking number and absent when the run holds vault-filled values', async () => {
    expect(rowReceipt({ text: 'Invoice 1042 Globex', tag: 'tr' }, { hide: false })).toBe('Row: "Invoice 1042 Globex".')
    expect(rowReceipt({ text: 'Card 4111 1111 1111 1111 expires 12/30', tag: 'tr' }, { hide: false })).toBe('Row: (text hidden).')
    expect(rowReceipt({ text: 'Token SECRETVALUE', tag: 'tr' }, { hide: false, scrub: (t) => t.replace('SECRETVALUE', '[x]') })).toBe('Row: (text hidden).')
    expect(rowReceipt({ text: 'Invoice 1042', tag: 'tr' }, { hide: true })).toBe('')
    expect(rowReceipt({ text: 'x'.repeat(300), tag: 'tr' }, { hide: false }).length).toBeLessThan(120)
  })
})
