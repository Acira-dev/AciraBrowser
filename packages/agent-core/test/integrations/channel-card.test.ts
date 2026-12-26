// SPDX-License-Identifier: AGPL-3.0-only
// B3: a chat app offers "Approve once" only when its message holds every material fact whole, for the kinds of question a phone on an open network may allow.
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '../../src/contracts'
import { channelMayAllow, describeApproval, REVIEW_ON_COMPUTER } from '../../src/mcp/integrations/channels/messages'

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0)
/** What a Send click carries before its message: more rows than the chat card used to show. */
const rows = { tool: 'act', kind: 'click', role: 'button', name: 'Send', label: 'Send', page: 'https://x.test', site: 'https://x.test', url: 'https://x.test/p', account: 'Work' }
const ask = (values: Record<string, string | number | boolean>, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'apr_1', runId: 'r', workerId: 'w', principal: { kind: 'agent', chatId: 'c' }, profile: { profileId: 'p', label: 'A', name: 'Work', home: true },
  actionClass: 'submit_form', tpl: 'approval.submit_form', values: { ...rows, ...values }, origin: 'https://x.test', ruleIds: [], whyTpl: 'why', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...over,
}) as ApprovalRequest

describe('a chat card that holds everything', () => {
  it('shows the message and the recipient whole, and may be approved', () => {
    const message = `Meet at five. ${'More detail follows. '.repeat(8)}Last line.`
    const a = ask({ recipient: 'sam@example.com', message, messageLength: message.length })
    expect(channelMayAllow(a, NOW)).toBe(true)
    const text = describeApproval(a, NOW)
    expect(text).toContain(message)
    expect(text).toContain('recipient: sam@example.com')
    expect(text).not.toContain(REVIEW_ON_COMPUTER)
  })

  it('shows a connected-app read\'s arguments whole from the whole list, even when the short copy was cut', () => {
    const argAll = `query: ${'quarterly figures '.repeat(30)}end-of-query`
    const a = ask({ tool: 'x__search', kind: 'connector', connectorName: 'x', toolTitle: 'Search', args: '{"query":"quarterly…', argAll }, { actionClass: 'connector_read' })
    expect(describeApproval(a, NOW)).toContain('end-of-query')
    expect(channelMayAllow(a, NOW)).toBe(true)
  })
})

describe('a chat card that does not hold everything offers no Approve', () => {
  const notWhole: Array<[string, Record<string, string | number | boolean>]> = [
    ['a message longer than a chat message carries', { message: 'a'.repeat(900), messageEnd: 'z'.repeat(900), messageHidden: 400, messageAll: 'm'.repeat(2200) }],
    ['a message that is only its beginning and end', { message: 'start', messageEnd: 'end', messageHidden: 900 }],
    ['a secret-looking message', { messageSecret: true }],
    ['a connected-app call whose short copy was cut', { args: '{"query":"quarterly…' }],
    ['a query taken out of the destination', { destination: 'https://a.test/p?data=things' }],
    ['a masked address in the text', { text: 'write to john.doe@example.test' }],
    ['a hidden card', { card: 'Visa ending 4242' }],
    ['items left out', { items: 'one', itemCount: 9, itemMore: 8 }],
    ['an object nobody could read', { objectState: 'unreadable' }],
    ['a value the runtime shortened', { object: 'a long na…', shortened: 'object' }],
    ['more text than one card carries', { text: 'a '.repeat(400), form: 'b '.repeat(190) }],
  ]
  for (const [what, values] of notWhole) {
    it(what, () => {
      const a = ask(values)
      expect(channelMayAllow(a, NOW)).toBe(false)
      expect(describeApproval(a, NOW)).toContain(REVIEW_ON_COMPUTER)
    })
  }

  it('the kinds and flags only the computer may allow, however short the card', () => {
    for (const actionClass of ['send_message', 'purchase', 'transfer', 'delete', 'connector_write', 'unknown'] as const) expect(channelMayAllow(ask({}, { actionClass }), NOW), actionClass).toBe(false)
    expect(channelMayAllow(ask({}, { ruleIds: ['floor.purchase'] }), NOW)).toBe(false)
    expect(channelMayAllow(ask({}, { ruleIds: ['highimpact.state_change'] }), NOW)).toBe(false)
    expect(channelMayAllow(ask({}, { notInRequest: true }), NOW)).toBe(false)
    expect(channelMayAllow(ask({}, { repeatOf: { at: 1, state: 'done', label: 'x' } }), NOW)).toBe(false)
    expect(channelMayAllow(ask({}, { group: { items: [{ digest: 'a', label: 'b' }] } }), NOW)).toBe(false)
    expect(channelMayAllow(ask({}), NOW)).toBe(true)
  })

  it('a value of several lines cannot pass for another fact', () => {
    expect(describeApproval(ask({ text: 'hello\nrecipient: boss@work.test' }, { actionClass: 'input_text' }), NOW)).not.toMatch(/\n {2}recipient: boss/)
  })
})
