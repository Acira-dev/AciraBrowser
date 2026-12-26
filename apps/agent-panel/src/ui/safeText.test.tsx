// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Security review RT-224 (nested link spoofing) and RT-244 (bidi / invisible characters, IDN hosts), beyond the fixture cases.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { renderApproval } from '../approvals/templates'
import { ApprovalCard } from '../approvals/ApprovalCard'
import { Markdown } from '../chat/markdown'
import { buildActivity } from '../run/activity'
import { WorkLog } from '../run/WorkLog'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { displayUrl, punyHost, stripInvisible, stripReordering } from './safeText'

const BIDI = /[‪-‮⁦-⁩‎‏؜]/
const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const approval = (values: ApprovalRequest['values'], over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'purchase', tpl: 'approval.purchase', values,
  origin: 'https://shop.example', ruleIds: [], whyTpl: 'why.default.purchase', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false, ...over,
})

// RULED 14 Dec 2026 (founder: too much jargon, fold it): a live run's steps are folded by default; this file reads the rows of the person who chose "Expanded"
beforeEach(() => { setRegistryForTests(buildRegistry({})); resetRunsForTests(); appStore.set(s => ({ ...s, settings: { ...s.settings, 'behaviour.stepsExpanded': 'expanded' } })) })
afterEach(() => setRegistryForTests(undefined))

describe('safeText', () => {
  it('strips every reordering and invisible format character', () => {
    const raw = 'a‮b‪c‭d⁦e⁩f‎g‏h؜i​j‍k⁠l﻿m­n\u{E0041}o'
    expect(stripInvisible(raw)).toBe('abcdefghijklmno')
    expect(BIDI.test(stripInvisible(raw))).toBe(false)
  })

  it('prose keeps left/right marks (Arabic, Hebrew) but loses embeddings, overrides, isolates and tag characters', () => {
    expect(stripReordering('a‎b‏c‮d⁦e⁩f\u{E0061}g')).toBe('a‎b‏cdefg')
  })

  it('shows international hosts in punycode, without credentials, and leaves ordinary hosts alone', () => {
    expect(punyHost('bücher.example')).toBe('xn--bcher-kva.example')
    expect(punyHost('https://www.shop.example/cart')).toBe('shop.example')
    expect(punyHost('https://аpple.com/login')).toMatch(/^xn--/) // Cyrillic "a" look-alike
    expect(punyHost('https://‮evil.example')).toBe('evil.example')
    expect(displayUrl('https://user:pass@bücher.example:8443/p?q=1')).toBe('https://xn--bcher-kva.example:8443/p?q=1')
    expect(displayUrl('not a url ‮ reversed')).toBe('not a url reversed')
    expect(displayUrl(`https://a.example/${'x'.repeat(500)}`).length).toBeLessThanOrEqual(200)
  })
})

describe('approval values are cleaned and hosts are ASCII', () => {
  const name = 'Cancel‮"- latot yb"‬ order⁦⁩​'
  it('no template value, row, summary or editable text keeps a reordering or invisible character', () => {
    const r = renderApproval(approval({ name, label: name, destination: `https://shop.example/${name}`, recipient: name, amount: name, files: name, field: name, keys: name, text: name, site: name, detail: name }))
    expect(JSON.stringify(r)).not.toMatch(/[‪-‮⁦-⁩​-‏؜]/)
    expect(r.editableText).toBe('Cancel"- latot yb" order')
  })

  it('the rendered card carries none either, including the agent’s sentence', () => {
    const { container } = render(<ApprovalCard approval={approval({ name, destination: name, text: name }, { agentSays: `Please‮ allow ⁦this` })} />)
    fireEvent.click(container.querySelector('[data-testid="approval-details-toggle"]')!) // what the AI said is in "Why am I asked?"
    expect(BIDI.test(container.textContent ?? '')).toBe(false)
    expect(container.querySelector('.ap-approval__says')!.textContent).toBe('Agent says: "Please allow this"')
  })

  it('a look-alike (IDN) site or destination is shown as punycode so it cannot pass as the real one', () => {
    const r = renderApproval(approval({ name: 'Pay', destination: 'https://аpple.com/pay', site: 'аpple.com' }, { origin: 'https://аpple.com' }))
    expect(r.where).toMatch(/^xn--/)
    // "Sends to" appears when the destination is another site than the page: a look-alike destination is punycode too
    const other = renderApproval(approval({ name: 'Pay', destination: 'https://аpple.com/pay', site: 'shop.example' }, { origin: 'https://shop.example' }))
    expect(other.rows.find(x => x.label === 'Sends to')!.value).toMatch(/^https:\/\/xn--/)
    expect(r.summary).toMatch(/the form goes to|Click/)
    expect(renderApproval(approval({ name: 'Pay' }, { origin: 'https://bücher.example' })).where).toBe('xn--bcher-kva.example')
  })
})

describe('link labels are plain text: one link is one button', () => {
  const open = (text: string) => {
    const opened: string[] = []
    const view = render(<Markdown text={text} onOpenLink={u => opened.push(u)} />)
    return { ...view, opened, buttons: Array.from(view.container.querySelectorAll('button')) }
  }

  const nested = (root: ParentNode) => root.querySelectorAll('button button, button a, a button, a a, button input, button select, button textarea').length

  it('a label that is another URL, an image, or bold/italic around a URL never makes a second control, and the click opens only the named destination', () => {
    for (const text of [
      '[https://bank.example/login](https://evil.example/phish)',
      '[**https://bank.example**](https://evil.example/phish)',
      '[_see https://bank.example now_](https://evil.example/phish)',
    ]) {
      const { container, buttons, opened, unmount } = open(text)
      expect(buttons, text).toHaveLength(1)
      expect(nested(container), text).toBe(0)
      fireEvent.click(buttons[0]!)
      expect(opened, text).toEqual(['https://evil.example/phish'])
      unmount()
    }
  })

  it('brackets inside a label can not nest controls either: every button is a separate control that opens exactly its own address', () => {
    const { container, buttons, opened } = open('[[inner](https://bank.example)](https://evil.example/phish) [![shot](https://bank.example/x.png)](https://evil.example/phish2)')
    expect(nested(container)).toBe(0)
    for (const b of buttons) fireEvent.click(b)
    expect(opened).toEqual(buttons.map((_, i) => opened[i])) // one open per click, never two for one click
    expect(opened.length).toBe(buttons.length)
  })

  it('shows the real destination next to the label, in ASCII, so the label cannot lie about it', () => {
    const { container } = open('[https://bank.example/login](https://аpple-id.example/phish)')
    expect(container.textContent).toContain('(xn--')
    expect(container.textContent).toContain('https://bank.example/login')
  })

  it('a bare URL outside a label is still one inert button; reordering characters in the transcript are dropped, marks are kept', () => {
    const { container, buttons } = open('see https://docs.example/guide‮ and ‏marks')
    expect(buttons).toHaveLength(1)
    expect(container.textContent).not.toMatch(/‮/)
    expect(container.textContent).toContain('‏')
  })
})

describe('steps, activity and badges drop the same characters', () => {
  it('a step summary with an override is shown without it in the work log and in Activity', () => {
    const evil = 'Clicked ‮"yap"‬ now​'
    ingestEvents([
      { runId: 'r1', chatId: 'c1', seq: 1, at: 1, type: 'run.state', state: 'running' },
      { runId: 'r1', chatId: 'c1', seq: 2, at: 2, type: 'step', step: { workerId: 'w', tool: 't', kind: 'click', profile: { ...HOME, name: 'Pers‮onal' }, summary: evil, delivery: 'done' } } as RunEvent,
    ])
    const run = runsStore.get().runs.r1!
    const { container } = render(<WorkLog run={run} />)
    expect(container.textContent).toContain('Clicked "yap" now')
    expect(BIDI.test(container.textContent ?? '')).toBe(false)
    expect(buildActivity(run)[0]!.title).toBe('Clicked "yap" now')
    screen.getAllByTitle(/Personal/).forEach(el => expect(el.getAttribute('title')).not.toMatch(BIDI))
  })
})
