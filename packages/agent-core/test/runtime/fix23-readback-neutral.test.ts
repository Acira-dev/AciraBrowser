// SPDX-License-Identifier: AGPL-3.0-only
// FIX23 item 3 (a): after a payment / send step that completed ("done"), whose result page CHANGED to a response of the same site that the agent then read, with nothing in it that says "not yet" or "failed", the line under
// the answer must not claim a doubt it has no basis for ("The agent could not tell from the page whether the order went through. Check ..."). It says what Acira saw (no confirmation wording on the page), and still does not certify
// the site's outcome. The real doubt stays "could not tell" for: no change of page, nothing read after it, a "not yet" page, and (handled elsewhere) a step that did not complete.
import { describe, expect, it } from 'vitest'
import { AnswerProvenance, afterTextOfDiff } from '../../src/runtime/answer-inspector'
import { sayEnglish } from '../../src/say'

const FORM = 'https://httpbin.org/forms/post'
const RESP = 'https://httpbin.org/post'
const changed = (body: string, from = FORM, to = RESP): string => `URL changed (${from} -> ${to}); the content below is the new page's snapshot, not an in-page diff.\n${body}`
// what the site's response page showed: an echo of the form, no word of confirmation
const ECHO = '{ "form": { "custname": "Test Person", "comments": "hello", "size": "large" } }'
const ids = (p: AnswerProvenance): string[] => (p.inspect({ runId: 'r', answer: 'Submitted the form successfully.', userMessages: [] })?.says ?? []).map((s) => s.id)
const words = (p: AnswerProvenance): string[] => (p.inspect({ runId: 'r', answer: 'Submitted the form successfully.', userMessages: [] })?.says ?? []).map((s) => sayEnglish(s))

describe('FIX23 item 3: the line under the answer after a step that worked', () => {
  it('the step completed, the page changed to a same-site response, the agent read it, nothing says failure: no "could not tell" (what Acira saw, no success claim)', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'pay', { text: afterTextOfDiff(changed(ECHO)), site: 'httpbin.org' })
    p.notePage('r', ECHO, RESP)
    expect(ids(p)).toEqual(['say.readback.none_pay'])
    expect(words(p).join(' ')).not.toMatch(/could not tell|Check httpbin/i)
    expect(words(p).join(' ')).not.toMatch(/went through|confirmed|success/i)
  })

  it('the same for a send', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'send', { text: afterTextOfDiff(changed(ECHO, 'https://mail.example/compose', 'https://mail.example/sent')), site: 'mail.example' })
    p.notePage('r', ECHO, 'https://mail.example/sent')
    expect(ids(p)).toEqual(['say.readback.none_send'])
  })

  it('NEG: the page did not change (no response to read): still "could not tell"', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'pay', { text: '', site: 'httpbin.org' })
    p.notePage('r', ECHO, FORM)
    expect(ids(p)).toEqual(['say.readback.unsure_pay'])
  })

  it('NEG: the page changed but the agent never read it afterwards: still "could not tell"', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'pay', { text: afterTextOfDiff(changed(ECHO)), site: 'httpbin.org' })
    expect(ids(p)).toEqual(['say.readback.unsure_pay'])
  })

  it('NEG: a page that says the outcome is open ("pending", "awaiting") or shows an error state: still "could not tell"', () => {
    for (const body of ['Your payment is pending. Awaiting authorization.', 'Something went wrong. Please try again later.', 'Invalid request: the form could not be processed.']) {
      const p = new AnswerProvenance()
      p.markWrite('r', 'pay', { text: afterTextOfDiff(changed(ECHO)), site: 'httpbin.org' })
      p.notePage('r', body, RESP)
      expect(ids(p), body).not.toContain('say.readback.none_pay')
      expect(ids(p), body).toHaveLength(1)
    }
  })

  it('NEG: the page that was read belongs to ANOTHER site: still "could not tell"', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'pay', { text: afterTextOfDiff(changed(ECHO)), site: 'httpbin.org' })
    p.notePage('r', ECHO, 'https://elsewhere.example/post')
    expect(ids(p)).toEqual(['say.readback.unsure_pay'])
  })

  it('NEG: the response page says the step failed: the failure line, as before', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'pay', { text: afterTextOfDiff(changed(ECHO)), site: 'httpbin.org' })
    p.notePage('r', 'Payment failed. Your card was declined.', RESP)
    expect(ids(p)).toEqual(['say.readback.failed'])
  })

  it('a confirmation on the page keeps its own line (unchanged)', () => {
    const p = new AnswerProvenance()
    p.markWrite('r', 'pay', { text: afterTextOfDiff(changed('Order #70411 placed. Total charged $49.00')), site: 'httpbin.org' })
    expect(ids(p)).toEqual(['say.readback.pay_both'])
  })
})
