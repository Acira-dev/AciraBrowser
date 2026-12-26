// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec 2026 (design audit, group P): "Your AI" in the message box: it stays inside the chat, its names are read, and the keyboard and a double click do what they do on the two other sheets. The real layout is measured in a browser.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiPicker, nameAndNote } from '@browser/features/agent-ui/AiPicker'
import { Composer } from './Composer'

const css = readFileSync(resolve(process.cwd(), '../../src/features/agent-ui/parts.css'), 'utf8').replace(/\r\n/g, '\n')
const rule = (selector: string): string => { const at = css.indexOf(`\n${selector} {`); return at < 0 ? '' : css.slice(at, css.indexOf('}', at)) }
const NAMES = ['GPT-6', 'GPT-6 mini', 'GPT-5.5', 'o5', 'a-very-long-model-name:24b-instruct-q8_0-extended-context']
const others = [{ key: 'k1', title: 'Codex', mark: 'openai', model: 'GPT-6', state: 'ready', current: true }, { key: 'k2', title: 'Claude (your plan)', mark: 'anthropic', model: 'Sonnet', state: 'ready', current: false }] as never
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const soon = () => act(async () => { await new Promise(r => setTimeout(r, 60)) })
function box(over: Partial<Parameters<typeof AiPicker>[0]> = {}, busy = false) {
  const none = () => undefined, manage = vi.fn()
  const view = render(<div className="app"><button data-testid="outside">outside</button><Composer value="" onChange={none} busy={busy} onSubmit={none} onStop={none} tabs={[]} attached={[]} onToggleTab={none} skills={[]} onPickSkill={none} onClearTag={none} onClearSkill={none}
    aiButton={p => <button type="button" data-testid="ai" onClick={() => p.onToggle()}>GPT-5.5</button>}
    aiSheet={p => <AiPicker current={{ key: 'k1', title: 'Codex', mark: 'openai', models: NAMES.map(name => ({ id: name, name })) as never, modelId: 'GPT-5.5' }} others={others} onModel={none} onEffort={none} onFast={none} onAi={none} onAdd={none} onManage={manage} onPlan={none} onBack={p.onBack} {...over} />} /></div>)
  const q = <T extends HTMLElement>(s: string) => view.container.querySelector<T>(s)!
  return { ...view, q, manage, key: view.getByTestId('ai'), sheet: () => q('[data-sheet="ai"]') }
}

describe('the names of the models', () => {
  it('a row keeps the height of its words in a list that scrolls, and a model is one line (they were squeezed to 32 px and printed over each other)', () => {
    expect(rule('.au-sheet--list')).toContain('grid-auto-rows: max-content'); expect(rule('.au-models__list .au-item__words')).toContain('white-space: nowrap')
  })
  it('a name that is cut is whole in the tooltip, one that is there in full says nothing twice', () => {
    const b = box(); fireEvent.click(b.key); const [short, long] = [NAMES[0]!, NAMES[4]!].map(n => b.q(`[data-model-id="${n}"]`)); Object.defineProperty(long!.querySelector('.au-item__words')!, 'scrollWidth', { value: 400 })
    fireEvent.pointerEnter(short!); fireEvent.pointerEnter(long!); expect(short!.title).toBe(''); expect(long!.title).toBe(NAMES[4])
  })
})

describe('the sheet and the chat', () => {
  it('is never taller than the chat: the models give way first, down to three rows, then what stands under the head scrolls; the way back stands outside of it', () => {
    expect(rule('.au-ai > .au-ai__view')).toContain('max-height: calc(var(--au-room, 9999px) + var(--au-more, 9999px))'); expect(rule('.au-ai__body')).toMatch(/flex: 0 1 auto;.*min-height: 0; overflow-y: auto/)
    expect(rule('.au-ai__body > .au-models')).toContain('min-height: var(--least, 108px)'); expect(rule(".ap-composer [data-sheet='ai']")).toContain('--au-others')
    const b = box({}, true); fireEvent.click(b.key); const body = b.q('.au-ai__body')
    expect(body.previousElementSibling!.querySelector('[data-back]') ?? body.previousElementSibling!.matches('.au-head')).toBeTruthy(); expect(body.querySelector('.au-head')).toBeNull(); for (const s of ['.au-ring', '.au-models', '.au-sheet']) expect(body.querySelector(s), s).toBeTruthy()
    expect(b.q('.au-models').style.getPropertyValue('--least')).toBe('108px'); expect(b.sheet().dataset.keep).toBe('true') // Stop stands under it
  })
  it('the model in use is in sight in a list that shows only a part of them', () => {
    const real = HTMLElement.prototype.getBoundingClientRect; const sizes = { scrollHeight: 339, clientHeight: 108 }
    for (const [k, v] of Object.entries(sizes)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get(this: HTMLElement) { return this.matches('.au-models__list') ? v : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return 32 } })
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) { return ({ top: this.matches('[aria-checked="true"].au-item') ? 300 : 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect }
    try { const b = box(); fireEvent.click(b.key); expect(b.q('.au-models__list').scrollTop).toBe(300 - 38) } finally { HTMLElement.prototype.getBoundingClientRect = real; for (const k of ['scrollHeight', 'clientHeight', 'offsetHeight']) delete (HTMLElement.prototype as never as Record<string, unknown>)[k] }
  })
})

describe('the AIs beside the one in use', () => {
  it('only the logo is smaller, the name keeps its 12 px and the second ink (the whole key was scaled: 6.5 px)', () => {
    expect(rule('.au-ring__ai')).not.toMatch(/scale|opacity/); expect(rule('.au-ring__mark')).toMatch(/scale: calc\(1 - min\(var\(--e\), 1\) \* \.46\)/); expect(rule('.au-ring__name')).toContain('font: 500 12px/16px'); expect(rule('.au-ring__name')).not.toContain('scale')
  })
  it('in the full chat the one after next has its name too, and its logo is as clear as the next one; not in the side chat, nor where the ring is too narrow for it', () => {
    const wide = /@container au-ring \(min-width: (\d+)px\) \{\n([\s\S]*?)\n\}/.exec(css); expect(wide).toBeTruthy(); const [, from, rules] = wide!
    expect(rule(".ap-app[data-surface='page'] .au-ring")).toContain('container: au-ring / inline-size')
    // 208 px from the middle, 38 px of name beyond that, and the last 5 % of the ring fade out
    expect(Number(from) / 2 - Number(from) * .05).toBeGreaterThanOrEqual(208 + 38)
    for (const line of rules!.split('\n')) expect(line).toContain(".ap-app[data-surface='page'] .au-ring__")
    const shown = (part: string, e: number): number => { const sum = new RegExp(`\\.au-ring__${part} \\{ opacity: ([^;]+);`).exec(rules!)![1]!.replaceAll('var(--e)', String(e)).replaceAll('calc', '').replaceAll('min', 'Math.min'); return Math.max(0, Math.min(1, Number(new Function(`return ${sum}`)()))) }
    expect([0, 1, 2, 3].map(e => shown('name', e))).toEqual([1, 1, 1, 0]); expect([0, 1, 2, 3].map(e => shown('mark', e))).toEqual([1, .7, .7, 0])
    expect(rule('.au-ring__name')).toContain('opacity: calc(2 - var(--e))') // the side chat: none
  })
})

describe('the name of the AI in use', () => {
  it('ends in three dots and leaves its arrow standing; the words under it are never a piece of the name', () => {
    expect(rule('.au-ring__word')).toContain('text-overflow: ellipsis'); expect(rule('.au-ring__more')).toContain('flex: none')
    const b = box(); fireEvent.click(b.key); const name = b.q('.au-ring__ai[aria-checked="true"] > .au-ring__name'); expect([...name.children].map(n => n.classList[0])).toEqual(['au-ring__word', expect.any(String)]); expect(name.lastElementChild!.matches('.au-ring__more')).toBe(true)
    expect(nameAndNote('Any OpenAI-compatible address (with headers) (API key)')).toEqual(['Any OpenAI-compatible address (with headers)', 'API key']); expect(nameAndNote('Claude (your plan)')).toEqual(['Claude', 'your plan']); expect(nameAndNote('Codex')).toEqual(['Codex', ''])
  })
})

describe('the keyboard', () => {
  it('opened with a key: the model in use has it, the arrows walk, Tab stays in the box (with Stop), Escape gives it back to the AI\'s name', async () => {
    const b = box({}, true); b.key.focus(); fireEvent.keyDown(b.key, { key: 'Enter' }); fireEvent.click(b.key); await soon()
    expect(document.activeElement).toBe(b.q('[data-model-id="GPT-5.5"]')); fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' }); expect(document.activeElement).toBe(b.q('[data-model-id="o5"]'))
    const rows = [...b.sheet().querySelectorAll<HTMLElement>('.au-ai__body > .au-sheet .au-item')]; rows[0]!.focus(); fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' }); expect(document.activeElement).toBe(rows[1])
    const stop = b.q('.ap-composer__keep button'); stop.focus(); fireEvent.keyDown(stop, { key: 'Tab' }); const first = document.activeElement as HTMLElement; expect(first.closest('.au-head')).toBeTruthy()
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true }); expect(document.activeElement).toBe(stop)
    fireEvent.keyDown(first, { key: 'Escape' }); await soon(); expect(b.sheet()).toBeNull(); expect(document.activeElement).toBe(b.key)
  })
  it('the ring round the AI in use is as wide as its logo and name, in the same place, never as wide as the key: that is wider than the way to the next AI', () => {
    const way = Number(/var\(--d\) \* (\d+)px/.exec(rule('.au-ring__ai'))![1]), key = Number(/width: (\d+)px/.exec(rule('.au-ring__ai'))![1]), name = Number(/max-width: (\d+)px/.exec(rule(".au-ring__ai:not([aria-checked='true']) > .au-ring__name"))![1])
    expect(key / 2 + 4).toBeGreaterThan(way - name / 2) // why it needs its own width: the line would stand on a full name beside it
    const own = rule('.au-ring:not([data-one]) > .au-ring__ai:focus-visible'); expect(own).toContain('width: max-content'); expect(own).toContain('margin: 0'); expect(own).toContain('translate: -50%')
  })
  it('opened with the pointer: the sheet itself has it, no row wears the ring; the first arrow goes to the AI in use', async () => {
    const b = box(); fireEvent.click(b.key); await soon(); expect(document.activeElement).toBe(b.sheet()); fireEvent.keyDown(b.sheet(), { key: 'ArrowDown' }); expect(document.activeElement).toBe(b.q('.au-ring__ai[aria-checked="true"]'))
  })
})

describe('a double click on the AI\'s name', () => {
  const press = (el: Element, x: number, y: number) => { const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }); Object.defineProperty(e, 'pointerType', { value: 'mouse' }); act(() => { el.dispatchEvent(e) }); return e }
  const last = (b: ReturnType<typeof box>) => [...b.sheet().querySelectorAll('.au-item')].at(-1)!
  it('closes the sheet it opened; the row that came under the pointer is not pressed, nor lit before the pointer has moved', async () => {
    const b = box(); press(b.key, 100, 660); expect(b.sheet().dataset.still).toBe(''); const row = last(b)
    press(row, 101, 660); expect(b.sheet()).toBeNull(); fireEvent.click(b.key, { detail: 2 }); expect(b.sheet()).toBeNull(); expect(b.manage).not.toHaveBeenCalled(); expect(css).toContain('[data-still] .au-item.au-item:hover { background: none; }')
    fireEvent.click(b.key); expect(b.sheet()).toBeTruthy() // the next one opens it again
  })
  it('a press somewhere else, or after the pointer has moved, chooses at once', () => {
    const b = box(); press(b.key, 100, 660); act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, clientY: 640 })) }); expect(b.sheet().dataset.still).toBeUndefined()
    press(last(b), 100, 660); fireEvent.click(last(b)); expect(b.manage).toHaveBeenCalledTimes(1)
  })
})
