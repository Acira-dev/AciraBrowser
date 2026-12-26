// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B4: what the phone PAGE draws (not only what the PC sends): the Send click's message, the delete's object and a connector call's items are on the card, and a card that cannot
// hold a material fact whole offers no Allow, on any phone.
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MATERIAL_KEYS } from '../../phone/templates'

let hello: unknown
vi.mock('../../phone/link', () => ({
  Connection: class {
    constructor(private readonly options: { onFrame(event: string, data: unknown, via: string): void }) {}
    start() { this.options.onFrame('hello', hello, 'relay') }
    stop() {}
    request() { return Promise.resolve({ status: 200, body: {} }) }
  },
  createLanLink: () => null,
  createRelayLink: () => null,
  isLanHost: () => false,
  parseRelayHint: () => null,
}))

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem('acira.phone.k', 'A'.repeat(43))
  localStorage.setItem('acira.phone.d', 'device-12345')
  document.body.innerHTML = '<div id="app"></div>'
  location.hash = ''
})

/** The nine rows a Send click carries before its message: more than the card's room for "other" details. */
const clickRows = { tool: 'act', kind: 'click', role: 'button', name: 'Send', label: 'Send', page: 'https://x.test', site: 'https://x.test', url: 'https://x.test/p', worker: 'Acira' }
const approval = (values: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: 'a1', runId: 'r1', digest: 'd', actionClass: 'submit_form', tpl: 'approval.submit_form', whyTpl: '', values: { ...clickRows, ...values }, origin: 'https://x.test',
  profile: { label: 'Work', name: 'Work' }, notInRequest: false, choices: ['allow_once', 'deny'], ...over,
})
async function draw(card: unknown): Promise<{ text: string; buttons: string[] }> {
  hello = { pending: [card], runs: [], full: true }
  await import('../../phone/main')
  await new Promise((r) => setTimeout(r, 0))
  return { text: document.body.textContent ?? '', buttons: [...document.querySelectorAll('button')].map((b) => b.textContent ?? '') }
}

describe('the phone page', () => {
  it('draws the message of a Send click, and offers Allow when the card is whole', async () => {
    const page = await draw(approval({ message: 'Meet at five by the north door.' }))
    expect(page.text).toContain('Meet at five by the north door.')
    expect(page.buttons).toContain('Allow once')
  })

  it('draws what a delete applies to and what a connected-app call is about', async () => {
    const page = await draw(approval({ objectState: 'read', object: 'Quarterly plan', objectCount: 1, items: '“Roadmap”', itemCount: 1 }))
    expect(page.text).toContain('Quarterly plan')
    expect(page.text).toContain('Roadmap')
  })

  const cut: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['a message that is only its beginning and end', { message: 'start', messageEnd: 'end', messageHidden: 900 }, {}],
    ['items left out', { items: 'one', itemCount: 9, itemMore: 8 }, {}],
    ['more objects than are named', { objectState: 'read', object: 'one', objectCount: 4 }, {}],
    ['a message nobody could read', { messageUnread: true }, {}],
    ['a copy the PC did not put together', { argAll: 'a: 1' }, {}],
    ['the PC saying its copy is not whole', { text: 'hello' }, { onComputerOnly: true }],
  ]
  for (const [what, values, over] of cut) {
    it(`offers no Allow for ${what}, even to a phone with full approval; Deny stays`, async () => {
      const page = await draw(approval(values, over))
      expect(page.buttons).not.toContain('Allow once')
      expect(page.buttons).toContain('Deny')
      expect(page.text).toContain('Approve this one on your computer.')
    })
  }

  it('holds the same list of material facts as the PC', () => {
    const server = createRequire(import.meta.url)('../../../../desktop/agent/phone-server.cjs') as { MATERIAL_KEYS: string[] }
    expect([...MATERIAL_KEYS]).toEqual(server.MATERIAL_KEYS)
  })
})
