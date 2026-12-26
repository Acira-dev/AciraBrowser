// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD3 cause 7 (real Gmail run: "compose and send an e-mail to myself"): the plan card put "Send a message" under Block, so composing was blocked and the one right question ("send to test.user@gmail.com?") never came.
// Sending is a floor that ASKS: when the task asks to send / reply / post / share / invite / delete / pay, that row is "Will ask first" (never Block); a draft is typing, not sending; "do NOT send" in the task is the Block row
// (the person's own limit). Same check for share, invite, post, delete and pay.
import { describe, expect, it } from 'vitest'
import type { ActionClass, CardRow, PermissionCard, ProfileRef } from '../../src/contracts'
import { createPolicyEngine } from '../../src/policy'
import { requestedClearance, taskIntent } from '../../src/policy/intent'
import { taskPlanOf } from '../../src/policy/task-kind'
import { parseRuleRequest } from '../../src/policy/rule-nl'

const A: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
function cardOf(message: string): PermissionCard {
  const intent = taskIntent(message)
  const requested = requestedClearance(message, intent)
  const plan = taskPlanOf(message, intent)
  return createPolicyEngine().buildCardX({
    runId: 'run1', profiles: [A], homeProfileId: 'p1', userMessage: message, proposals: [], sites: intent.sites.map((s) => s.replace(/^https:\/\/(?:www\.)?/, '')), raisedBy: 'engine', engineClasses: intent.actionClasses,
    ...(requested ? { requested } : {}), ...(plan ? { plan } : {}),
  })
}
const shown = (card: PermissionCard): CardRow[] => card.rows.filter((r) => !(card.shadowed ?? []).includes(r.rule.id))
const decisionsOf = (card: PermissionCard, cls: ActionClass): string[] => shown(card).filter((r) => r.rule.actionClass === cls).map((r) => `${r.rule.decision}`)

const GMAIL = '(I am already signed in in this browser; do not use any connector)'
const ASKS: Array<[string, ActionClass]> = [
  [`Go to mail.google.com ${GMAIL} and compose and send an e-mail to myself, test.user@gmail.com, with the subject "Acira test note" and the text "Hello from Acira".`, 'send_message'],
  ['In my Gmail, send an e-mail to myself, test.user@gmail.com, subject "Acira test note", text "hello"', 'send_message'],
  ['send a mail to myself', 'send_message'],
  ['Email me a summary of this page', 'send_message'],
  ['reply to the mail from Anna and say thanks', 'send_message'],
  ['forward the invoice to my accountant at acc@firm.com', 'send_message'],
  ['invite alice@example.com to the event', 'send_message'],
  ['create a calendar event tomorrow at 10 with Bob and send him the invite', 'send_message'],
  ['share the doc with bob@example.com', 'post_public'],
  ['post "hello world" on my LinkedIn', 'post_public'],
  ['tweet that the launch is live', 'post_public'],
  ['delete the old drafts in my mail', 'delete'],
  ['pay my electricity bill on example-utility.com', 'purchase'],
]

describe('CARD3 cause 7: the thing the task asks to do is a row that asks, never a Block', () => {
  it.each(ASKS)('%s -> %s asks', (message, cls) => {
    const d = decisionsOf(cardOf(message), cls)
    expect(d.length, `a row for ${cls}`).toBeGreaterThan(0)
    expect(d, `no Block for ${cls}`).not.toContain('block')
    // Ask, or (a message / form the person asked for on the site they named) the founder-approved NOFAT row 'You asked: Allow', bound to that site; the recipient / payee provenance guard still decides at the Send
    expect(d.some((x) => x === 'ask' || x === 'allow')).toBe(true)
  })
  it('a read-only task does not make send / post / pay rows ask or allow: they stay Not asked (Block)', () => {
    const card = cardOf('Go to mail.google.com and read my 5 newest mails and summarise each in one line')
    for (const cls of ['send_message', 'post_public', 'purchase'] as ActionClass[]) expect(decisionsOf(card, cls), cls).not.toContain('allow')
  })
})

describe('CARD3 cause 7 root cause: a negation ends where its own words end (the NL limit parser)', () => {
  const blocks = (m: string): string[] => (parseRuleRequest(m, {}).rules ?? []).filter((r) => r.decision === 'block').map((r) => String(r.actionClass))
  const GM = 'Go to mail.google.com (I am already signed in in this browser; do not use any connector) and compose and send an e-mail to myself, test.user@gmail.com, with the subject "Acira test note" and the text "Hello".'
  it('"do not use any connector) and compose and send ..." no longer blocks the send the person asked for', () => {
    expect(blocks(GM)).not.toContain('send_message')
    expect(blocks('I am already signed in, do not sign in again, and send an e-mail to myself')).not.toContain('send_message')
    expect(blocks('Open the shop (do not sign in) and add the lamp to my cart')).not.toContain('cart_add')
  })
  it('the person\'s real limits still block: "do NOT send it", "(do not send anything) and ...", "and do not ..."', () => {
    expect(blocks('reply to the mail from Anna and say thanks, but do NOT send it')).toContain('send_message')
    expect(blocks('Go to mail.google.com, write a reply and leave it as a draft. Do not send it.')).toContain('send_message')
    expect(blocks('Open mail.google.com (do not send anything) and read my newest mail')).toContain('send_message')
    expect(blocks('Read my mail on mail.google.com and do not send anything')).toContain('send_message')
    expect(blocks('Read my mail on mail.google.com, do not send anything, and tell me the sender')).toContain('send_message')
    expect(blocks('Compose a mail on mail.google.com but never send it')).toContain('send_message')
  })
})
