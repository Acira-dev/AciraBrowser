// SPDX-License-Identifier: AGPL-3.0-only
// Dogfood round 4 (E): plain words, no stale tab ids, help only for real blockers, no unrequested opt-in ticks, no tool jargon in the banner.
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../src/agent'
import { looksTechnical, PLAIN_PROBLEM, plainReason, toChatError } from '../../src/providers/chat-error'

const tools = ['tabs', 'snapshot', 'act', 'upload', 'request_user_help', 'list_saved_cards', 'fill_saved_card', 'list_saved_logins', 'fill_saved_login', 'propose_task_rules']

describe('system prompt: dogfood rules (standard and compact)', () => {
  for (const compact of [false, true]) {
    const label = compact ? 'compact' : 'standard'
    const prompt = buildSystemPrompt({ mode: 'agent', compact, toolNames: tools, currentTab: { tabId: 'tab-now', title: 'Shop', url: 'https://shop.test/' }, taskTabIds: ['tab-now', 'tab-2'] })

    it(`${label}: tool words, ids and error codes never go to the person; the model fixes its own inputs`, () => {
      expect(prompt).toContain('Never mention tool names, parameter names, ids')
      expect(prompt).toContain('never ask the person for one')
      expect(prompt).toContain('fix it yourself')
    })

    it(`${label}: a tab id from an earlier message is stale; the tabs usable now are listed`, () => {
      expect(prompt).toContain('An id from an earlier message of this conversation is stale')
      expect(prompt).toContain('Tabs this task can use right now: tab-now, tab-2')
    })

    it(`${label}: help only for a real blocker, never for a step the agent can do itself`, () => {
      expect(prompt).toContain('only for a real blocker that only the person can clear')
      expect(prompt).toContain('Never ask for help for a step you can do yourself')
    })

    it(`${label}: optional consent boxes are never ticked unless asked`, () => {
      // N-05: optional marketing / newsletter / data-sharing boxes are never ticked unasked, but a REQUIRED terms box is part of the sign-up the person asked for
      expect(prompt).toContain('Never tick or switch on optional marketing, newsletter, product-update or data-sharing boxes unless they asked for that')
      expect(prompt).toContain('A box the page REQUIRES to continue (accept the terms) may be ticked')
      expect(prompt).toContain('Acira asks them to confirm each such tick')
      expect(prompt).not.toMatch(/do not accept terms/i)
    })

    // OFFICE-A cause 1 (deliberate change of the old rule): a connector is an option, never a precondition. With the app not connected the agent works in the person's own signed-in tab
    // right away; it never refuses, never sends the person to a Connect card and never mentions connectors in its answer.
    it(`${label}: a connected app's tools may be used; an app that is not connected is worked in the signed-in tab, never refused and never a Connect card`, () => {
      expect(prompt).toContain("you may use them. If they are not, do the task in the person's own tab of that site right away")
      expect(prompt).toContain("Never refuse because an app is 'not connected'")
      expect(prompt).toContain('never mention connectors or a Connect card in your answer')
      expect(prompt).not.toContain('tell them to use the Connect card in the panel')
      expect(prompt).not.toContain('do not log in through its web page')
    })

    it(`${label}: attached files are uploaded with the upload tool (not a help request); a form is checked for every requested field`, () => {
      expect(prompt).toContain('use the upload tool with the file, never request_user_help for that')
      expect(prompt).toContain('check that every field the person asked for is filled')
      expect(buildSystemPrompt({ mode: 'agent', compact, toolNames: ['tabs', 'snapshot'] })).not.toContain('use the upload tool')
    })

    it(`${label}: the saved-card chain is spelled out, with the id never asked of the person`, () => {
      expect(prompt).toContain('call list_saved_cards, then fill_saved_card')
      expect(prompt).toContain('never something to ask the person for')
    })
  }

  it('without tabs the context says to open one, and no stale-id list is invented', () => {
    const p = buildSystemPrompt({ mode: 'agent', toolNames: tools })
    expect(p).toContain('No tab is open for this task yet')
  })

  it('without the card tool the card line is absent', () => {
    expect(buildSystemPrompt({ mode: 'agent', toolNames: ['tabs', 'snapshot'] })).not.toContain('fill_saved_card for the card')
  })
})

describe('developer-speak never reaches the chat banner', () => {
  it('recognises parameter / schema / validation text', () => {
    for (const t of [
      'The fill_saved_card tool requires the itemId parameter, please provide the itemId',
      'Invalid input for tool fill_saved_card: Type validation failed',
      'No such tool: foo',
      'TypeError: Cannot read properties of undefined',
      '{"error":"bad"}',
    ]) expect(looksTechnical(t), t).toBe(true)
    for (const t of ['The model took too long to answer.', 'Boom.', 'The page did not load.']) expect(looksTechnical(t), t).toBe(false)
  })

  it('plainReason keeps plain text and replaces developer text with one plain sentence', () => {
    expect(plainReason(new Error('The page did not load.'))).toBe('The page did not load.')
    expect(plainReason(new Error('Invalid input for tool fill_saved_card: itemId required'))).toBe(PLAIN_PROBLEM)
    expect(plainReason(new Error('x'.repeat(500)))).toBe(PLAIN_PROBLEM)
    expect(plainReason(undefined)).toBe(PLAIN_PROBLEM)
    expect(PLAIN_PROBLEM).not.toMatch(/tool|parameter|itemId|schema/i)
  })

  it('an unknown error with developer text becomes the plain sentence; the raw text stays in details', () => {
    const e = toChatError(new Error('Invalid input for tool fill_saved_card: Type validation failed: itemId'))
    expect(e.message).toBe(PLAIN_PROBLEM)
    expect(e.details).toContain('Type validation failed')
    expect(toChatError(new Error('Something odd')).message).toBe('Something odd')
  })

  it('a secret in the error is scrubbed before anything else', () => {
    expect(plainReason(new Error('bad key sk-live-12345 rejected'), { secrets: ['sk-live-12345'] })).not.toContain('sk-live-12345')
  })
})
