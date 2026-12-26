// SPDX-License-Identifier: AGPL-3.0-only
// Q-SEC (product board #3): a quarantine card about a control Acira can't identify used to say "Use a button Acira can't identify" in its header while
// the body named it ("Use "Next page""). The header now names the same control; without a label it keeps the generic title.
import { describe, expect, it } from 'vitest'
import { renderApproval } from './templates'

describe('unidentified control: header and body name the same control', () => {
  it('with a label: header "Press "<label>"", body keeps the "can\'t tell what it does" line', () => {
    const r = renderApproval({ tpl: 'approval.unknown', actionClass: 'unknown', values: { label: 'Next page' }, origin: 'https://shop.test' })
    expect(r.title).toBe('Press “Next page”')
    expect(r.summary).toContain('“Next page”')
    expect(r.summary).toMatch(/can.t tell what it does/)
  })

  it('the held-request card (egress sentinel) no longer titles itself by the pressed control: it says who contacts where (R101 CARD5, see below)', () => {
    const r = renderApproval({ tpl: 'approval.egress_held', actionClass: 'unknown', values: { label: 'Go', method: 'POST', host: 'evil.test' }, origin: 'https://evil.test' })
    expect(r.title).toBe('Let this page contact evil.test?')
    expect(r.summary).toContain('after pressing “Go”')
  })

  it('without a label: the generic title, never a quoted placeholder', () => {
    const r = renderApproval({ tpl: 'approval.unknown', actionClass: 'unknown', values: {}, origin: 'https://shop.test' })
    expect(r.title).toMatch(/can.t identify/)
    expect(r.title).not.toContain('""')
  })
})

// R101 CARD5 (real eBay / Best Buy / newegg): the held request of a page was titled "Use a button Acira can't identify" or "Press “Go”" although what is known is the page, what was just done and where the
// request goes. It now says exactly that, never "a control it cannot identify".
describe('R101 CARD5: the held request of a page says what is known', () => {
  const held = (values: Record<string, string | number | boolean>) => renderApproval({ tpl: 'approval.egress_held', actionClass: 'unknown', values, origin: 'https://cas.avalon.perfdrive.com' })
  it('names the page, what the agent had just pressed, where the request goes and the kind of request', () => {
    const r = held({ site: 'www.ebay.com', host: 'cas.avalon.perfdrive.com', method: 'POST', label: 'Search', reason: 'unseen_cross_site_unsafe' })
    expect(r.title).toBe('Let ebay.com contact cas.avalon.perfdrive.com?')
    expect(r.summary).toBe('While working on ebay.com after pressing “Search”, the page sent a POST request to cas.avalon.perfdrive.com, a site this task does not use. Acira could not show that it carries nothing from other sites, so it is held until you decide.')
    expect(r.sendsTo).toBe('cas.avalon.perfdrive.com')
    expect(`${r.title} ${r.summary}`).not.toMatch(/identify|can.t tell|cannot tell/i)
  })
  it('without a page or a pressed control it still says what is known (this page, the destination), never a quoted placeholder', () => {
    const r = held({ host: 'cdn.example', method: 'get' })
    expect(r.title).toBe('Let this page contact cdn.example?')
    expect(r.summary).toMatch(/^While working on this page, the page sent a GET request to cdn\.example/)
    expect(r.summary).not.toContain('“”')
  })
  it('a page-supplied label cannot break the sentence: invisible and over-long text is cut', () => {
    const r = held({ site: 'shop.test', host: 'x.test', method: 'POST', label: `Go${String.fromCharCode(0x200b)}${'x'.repeat(200)}` })
    expect(r.summary.length).toBeLessThan(420)
    expect(r.summary).not.toContain(String.fromCharCode(0x200b))
  })
  it('the held late effect of an input is NOT this card: it keeps being decided as the submit it is', () => {
    const r = renderApproval({ tpl: 'approval.egress_held', actionClass: 'submit_form', values: { host: 'x.test', method: 'POST', site: 'shop.test' }, origin: 'https://x.test' })
    expect(r.title).not.toMatch(/contact/)
  })
})
