// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The core's sentences in the person's language (R101 UI-9): `sayText` words an id with its parameters (data, nested sentences, lists) through the browser's catalogs, a control's role becomes the
// language's plain noun, and anything the panel cannot word (an old row without an id, an id it does not know, a nested sentence it does not know) shows the English the core wrote beside it.
import { afterEach, describe, expect, it } from 'vitest'
import { applyPanelLanguage, currentLocale, sayText, tr } from './tr'
import { stepWords } from '../run/format'
import { reasonText } from '../approvals/reasons'
import { describeRuleSentence } from '../features/rules/model'

const wait = async (lang: string) => {
  applyPanelLanguage(lang)
  for (let i = 0; i < 50 && currentLocale() !== lang; i++) await new Promise((r) => setTimeout(r, 20))
  expect(currentLocale()).toBe(lang)
}
afterEach(async () => { await wait('en') })

const click = { id: 'say.step.click', p: { el: { id: 'say.el.named', p: { role: 'button', name: 'Pay now' } } } }

describe('sayText', () => {
  it('says an id with its parameters, nested sentences and lists in the catalog’s language', async () => {
    expect(sayText(click, 'Clicked button “Pay now”')).toBe('Clicked button “Pay now”')
    await wait('de')
    const german = sayText(click, 'Clicked button “Pay now”')
    expect(german).not.toBe('Clicked button “Pay now”')
    expect(german).toContain('Pay now')
    // the control's role is the language's own noun, not the English one from the page's accessibility tree
    expect(german).toContain(tr('ax.role.button'))
    expect(sayText({ id: 'say.act.asked_you', p: { what: [{ id: 'say.act.purchase.wanted' }, '€352', { id: 'say.act.at', p: { merchant: 'shop.example' } }] } }, 'x')).toBe(tr('say.act.asked_you', { what: `${tr('say.act.purchase.wanted')} €352 ${tr('say.act.at', { merchant: 'shop.example' })}` }))
  })
  it('falls back to the English beside the id when it cannot word it', async () => {
    await wait('de')
    expect(sayText(undefined, 'Looked at the page')).toBe('Looked at the page')
    expect(sayText({ id: 'say.not.a.message' }, 'English text')).toBe('English text')
    expect(sayText({ id: 'say.step.click', p: { el: { id: 'say.not.a.message' } } }, 'English text')).toBe('English text')
  })
  it('keeps English’s own plain nouns for a step in the work log, and words it in another language', async () => {
    const step = { summary: 'Clicked button “Pay now”', say: click }
    expect(stepWords(step)).toBe('Clicked the “Pay now” button')
    await wait('fr')
    expect(stepWords(step)).toBe(tr('say.step.click', { el: tr('say.el.named', { role: tr('ax.role.button'), name: 'Pay now' }) }))
    expect(stepWords({ summary: 'Clicked button “Pay now”' })).toBe('Clicked the “Pay now” button')
  })
  it('words the approval reasons the core shares, and the Rules page’s rule sentence, in the person’s language', async () => {
    expect(reasonText('why.read_only')).toBe('This chat is Read only, so the agent cannot change anything.')
    expect(describeRuleSentence({ scope: 'website', origin: 'https://shop.example', actionClass: 'send_message', decision: 'block' })).toBe('Block sending messages on shop.example')
    await wait('de')
    expect(reasonText('why.read_only')).toBe(tr('say.why.read_only'))
    expect(reasonText('why.read_only')).not.toBe('This chat is Read only, so the agent cannot change anything.')
    const sentence = describeRuleSentence({ scope: 'website', origin: 'https://shop.example', actionClass: 'send_message', decision: 'block' })
    expect(sentence).not.toBe('Block sending messages on shop.example')
    expect(sentence).toContain('shop.example')
  })
})

describe('the Rules form inside the Backtest draft', () => {
  it('is in the person’s language: every label, hint and button is a catalog message', async () => {
    const { render, screen, fireEvent, cleanup } = await import('@testing-library/react')
    const { createElement } = await import('react')
    const { ListForm } = await import('../features/rules/AddRule')
    await wait('de')
    const view = render(createElement(ListForm, { defaults: [], rules: [], profiles: undefined, onSave: () => undefined, onCancel: () => undefined, effect: false, submitLabel: tr('bt.addToTest') }))
    expect(screen.getByRole('form', { name: tr('rl.f.aria') })).toBeInTheDocument()
    for (const id of ['rl.f.readOnly', 'rl.f.readOnlyHint', 'rl.f.website', 'rl.f.kind', 'rl.f.pages', 'rl.f.path'] as const) expect(view.container).toHaveTextContent(tr(id))
    expect(view.container).toHaveTextContent(tr('say.rule.everything'))
    expect(view.container).toHaveTextContent(tr('rl.f.wholeSite'))
    expect(view.container).toHaveTextContent(tr('rl.f.helpSub', { host: tr('rl.f.thisSite'), example: 'shop.example' }))
    expect(screen.getByRole('button', { name: tr('bt.addToTest') })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: tr('dialog.cancel') })).toBeInTheDocument()
    // the decision control and the problems are in the language too
    for (const id of ['permission.allow', 'site.ask', 'permission.block'] as const) expect(screen.getByRole('radio', { name: tr(id) })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: tr('bt.addToTest') }))
    expect(await screen.findByText(tr('rl.f.errSite'))).toBeInTheDocument()
    expect(view.container).not.toHaveTextContent('Kind of action')
    expect(view.container).not.toHaveTextContent('Type a website')
    cleanup()
  })
})
