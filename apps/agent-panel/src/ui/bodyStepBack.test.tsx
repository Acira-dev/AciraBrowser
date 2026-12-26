// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// K7 (24 Dec 2026) and build 37: WHAT steps back under WHICH layer. Read from the real sheet laid over the real panel, never from the spelling of a selector: the panel is drawn against the
// scripted backend, a layer is opened the way a person opens it, and then the rules of ui/look.css are laid over the page as it stands (a small cascade over the page's own selector
// matching: of the rules that match, the most specific wins, the later one on a tie). So this holds whether a state reaches the sheet as an attribute, a class or anything else, and it fails
// when a layer stops dimming what lies under it, dims what it should leave alone, or leaves it dimmed after it has closed.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { App } from '../app/App'
import { openComposerSheet } from '../chat/sheetRequest'
import { setIpcForTests } from '../ipc/client'
import { createMockBridge, type MockBridge } from '../ipc/mock'
import { appStore, defaultPrefs, newChat, newChatId } from '../state/app'
import { resetRunsForTests } from '../state/runs'
import { deleteChat } from '../chats/ChatsPopover'
import { HOLED, LAYERS, MENUS, installHoleUnder } from './holeUnder'

// ---- the sheet, laid over the page ----
const READ = ['opacity', 'pointer-events', 'transition', 'display', 'background'] as const
type Read = (typeof READ)[number]
type Decl = { value: string; important: boolean }
type Rule = { selector: string; weight: number; order: number; decls: Map<Read, Decl> }

/** A list split at its top-level commas (not the ones inside brackets or quotes). */
function listOf(text: string): string[] {
  const out: string[] = []
  let depth = 0, from = 0, quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) { if (c === quote) quote = ''; continue }
    if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) { out.push(text.slice(from, i).trim()); from = i + 1 }
  }
  out.push(text.slice(from).trim())
  return out.filter(Boolean)
}
/** Specificity as one number: ids, then classes / attributes / pseudo-classes, then element names. :is(), :not() and :has() count as their most specific argument, :where() as nothing. */
function weightOf(selector: string): number {
  let s = selector, inner = 0
  for (;;) {
    const m = /:(is|not|has|where|matches)\(/.exec(s)
    if (!m) break
    let depth = 1, end = m.index + m[0].length
    while (end < s.length && depth > 0) { const c = s[end++]; if (c === '(') depth++; else if (c === ')') depth-- }
    if (m[1] !== 'where') inner += Math.max(0, ...listOf(s.slice(m.index + m[0].length, end - 1)).map(weightOf))
    s = s.slice(0, m.index) + ' ' + s.slice(end)
  }
  const take = (re: RegExp): number => { const n = (s.match(re) ?? []).length; s = s.replace(re, ' '); return n }
  s = s.replace(/"[^"]*"|'[^']*'/g, '')
  const attributes = take(/\[[^\]]*\]/g), ids = take(/#[\w-]+/g), classes = take(/\.[\w-]+/g), pseudoElements = take(/::[\w-]+(\([^)]*\))?/g), pseudoClasses = take(/:[\w-]+(\([^)]*\))?/g)
  const names = (s.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length
  return inner + ids * 1e6 + (attributes + classes + pseudoClasses) * 1e3 + pseudoElements + names
}
function declsOf(body: string): Map<Read, Decl> {
  const out = new Map<Read, Decl>()
  for (const name of READ) {
    const all = [...body.matchAll(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]+)`, 'g'))], last = all[all.length - 1]
    if (last) out.set(name, { value: last[1]!.replace(/\s*!important\s*$/, '').trim(), important: /!important\s*$/.test(last[1]!.trim()) })
  }
  return out
}
/** The rules of a sheet that say something about what is read here. `world` says which conditions hold: a narrow window, hover and the like do not; reduced motion on request. */
function sheetOf(css: string, world: { reducedMotion?: boolean } = {}): Rule[] {
  const rules: Rule[] = []
  const holds = (at: string): boolean =>
    /^@media\s+not\s+\(forced-colors:\s*active\)/.test(at) ? true
      : /^@media\s+\(prefers-reduced-motion:\s*reduce\)/.test(at) ? world.reducedMotion === true
        : /^@(supports|layer)\b/.test(at)
  const read = (text: string): void => {
    let at = 0
    for (;;) {
      const open = text.indexOf('{', at)
      if (open < 0) return
      let depth = 1, end = open + 1
      while (end < text.length && depth > 0) { const c = text[end++]; if (c === '{') depth++; else if (c === '}') depth-- }
      const head = text.slice(at, open).trim(), body = text.slice(open + 1, end - 1)
      at = end
      if (head.startsWith('@')) { if (holds(head)) read(body); continue }
      const decls = declsOf(body)
      if (decls.size === 0) continue
      for (const selector of listOf(head)) rules.push({ selector, weight: weightOf(selector), order: rules.length, decls })
    }
  }
  read(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(import|charset|namespace)[^;{]*;/g, ''))
  return rules
}
const sheet = (name: string, world?: { reducedMotion?: boolean }): Rule[] => sheetOf(readFileSync(join(__dirname, name), 'utf8'), world)
const look = sheet('look.css'), lookReduced = sheet('look.css', { reducedMotion: true }), thread = sheet('thread.css')

/** What the sheet says about `name` for this element as the page stands; '' when no rule of it speaks. */
function laid(el: Element, name: Read, rules: Rule[] = look): string {
  let best: { value: string; rank: number; order: number } | undefined
  for (const rule of rules) {
    const d = rule.decls.get(name)
    if (!d) continue
    let hit = false
    try { hit = el.matches(rule.selector) } catch { /* a pseudo-element, or a selector the page cannot read: not this element */ }
    if (!hit) continue
    const rank = rule.weight + (d.important ? 1e9 : 0)
    if (!best || rank > best.rank || (rank === best.rank && rule.order > best.order)) best = { value: d.value, rank, order: rule.order }
  }
  return best?.value ?? ''
}
/** How much of it is left to see: 1 = whole, 0 = gone. */
const shown = (el: Element): number => { const v = laid(el, 'opacity'); return v === '' ? 1 : Number(v) }
const takesPress = (el: Element): boolean => laid(el, 'pointer-events') !== 'none'
/** Can a person reach it: not under something `inert` (ui/stepBack.ts takes the thread, the waiting line, the box and the question out that way under every menu of the top line), and not shut to the pointer by the sheet. */
const reachable = (el: Element): boolean => el.closest('[inert]') === null
/** The thread: reachable, and not shut to the pointer by the sheet's own rule. (The box is asked with `reachable` alone: the dock's own element never takes a press, only what stands in it does.) */
const live = (el: Element): boolean => reachable(el) && takesPress(el)

// ---- the panel ----
let bridge: MockBridge
beforeAll(() => { bridge = createMockBridge({ speed: 25, providers: [{ id: 'p1', kind: 'anthropic', model: 'claude-sonnet-4-5', hasKey: true, keyLast4: '3f9a' }] }); window.aciraAgent = bridge; setIpcForTests(undefined) })
afterAll(() => { delete window.aciraAgent; setIpcForTests(undefined) })
afterEach(() => { delete document.documentElement.dataset.surface; document.body.classList.remove('app'); document.body.removeAttribute('data-reduced-motion') })

const wait = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const part = (selector: string): HTMLElement => { const el = document.querySelector<HTMLElement>(selector); if (!el) throw new Error(`not in the panel: ${selector}`); return el }
const body = () => part('.ap-chat__body')
const dock = () => part('.ap-dock')
const line = () => part('.ap-needs')
/** What the chat shows above the box: the thread, or the start of a new chat. */
const words = () => part('.ap-chat__body > .ap-messages-wrap, .ap-chat__body > .ap-start')
const chatsKey = () => part('.ap-chats-btn')
const moreKey = () => part('.ap-hmore > button[aria-haspopup="menu"]')
const listOpen = () => document.querySelector('.ap-chats-pop[data-popover-open]') !== null
const open = (key: HTMLElement) => act(async () => { fireEvent.click(key) })
const escape = () => act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
/** Where the panel stands: the side chat or the full chat. The panel's own start writes this on the document from the browser's answer; the test says it the same way. */
const stands = (where: 'side' | 'page') => act(async () => { document.documentElement.dataset.surface = where; appStore.set(s => ({ ...s, surface: where })) })

async function start(): Promise<void> {
  await bridge.invoke('acira-agent:stopAll'); await new Promise(r => setTimeout(r, 60)); resetRunsForTests(); bridge.calls.length = 0
  const id = newChatId()
  appStore.set(s => ({ ...s, chatId: id, view: 'chat', surface: 'side', prefs: { [id]: defaultPrefs() } }))
  render(<App />)
  await screen.findByText(/What should I take care of\?/)
  await waitFor(() => expect(document.documentElement.dataset.surface).toBe('side')) // the browser's answer is in; from here the test says where the panel stands
}
/** A task that has asked its question and waits for the answer. */
async function ask(): Promise<void> {
  await start()
  const box = screen.getByLabelText('Message to Acira')
  fireEvent.change(box, { target: { value: 'Order my usual coffee from bluebottle' } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
  const run = await screen.findByRole('button', { name: 'Run' }, { timeout: 5000 })
  await act(async () => { fireEvent.click(run) })
  await screen.findByRole('alertdialog', {}, { timeout: 8000 })
  await wait(400)
}

describe('a new profile: no chats yet', () => {
  it('the Chats list with nothing in it: the chat, the box and what stands on it go to nothing as under the full list, and none of it is live', async () => {
    appStore.set(s => ({ ...s, chats: [], chatsLoaded: false }))
    await start()
    for (const [where, left] of [['side', 0], ['page', 0]] as const) {
      await stands(where)
      expect(shown(body()), `${where}: at rest`).toBe(1); expect(shown(dock())).toBe(1)
      await open(chatsKey()); expect(listOpen()).toBe(true)
      await waitFor(() => expect(document.querySelector('.ap-chats-pop--none'), 'the list has been read: nothing in it').not.toBeNull())
      await waitFor(() => expect(shown(body()), `${where}: the chat under the list`).toBe(left))
      expect(shown(dock()), `${where}: the box under the empty list`).toBe(0); expect(reachable(dock())).toBe(false); expect(live(words()), `${where}: the chat under the list`).toBe(false)
      await escape(); expect(listOpen()).toBe(false)
      await waitFor(() => expect(shown(body()), `${where}: back`).toBe(1))
      expect(shown(dock())).toBe(1); expect(reachable(dock())).toBe(true); expect(live(words())).toBe(true)
    }
  }, 20000)

  // A1-02, A2-10 (the design audit of 25 Dec): on a new chat the greeting and the starters stood at .42 under an open sheet of the box and read through it ("News briefing on my topics" under the sheet's
  // own title), most of all in the full chat, where the box is a 7 % step of the ink with no blur. So the start of a new chat goes to nothing under an open sheet; a chat with words in it rides up with the
  // box and keeps .42; and in the full chat the box wears the solid tone for as long as something is open in it.
  it('something opened in the box: the start of a new chat goes to nothing, a chat with words dims to .42, neither takes a press, the box itself stays whole; all back when it closes', async () => {
    await start()
    expect(shown(body())).toBe(1); expect(live(words())).toBe(true)
    await act(async () => { openComposerSheet('ai') })
    await waitFor(() => expect(shown(body()), 'the greeting and the starters under an open sheet').toBe(0))
    expect(takesPress(words()), 'shut by the sheet (the box is not inert here)').toBe(false); expect(reachable(dock())).toBe(true); expect(shown(dock())).toBe(1)
    const chat = part('.ap-chat')
    chat.removeAttribute('data-empty'); expect(shown(body()), 'a chat with words in it').toBe(0.42); chat.setAttribute('data-empty', 'true')
    await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
    await waitFor(() => expect(shown(body())).toBe(1))
    expect(live(words())).toBe(true)
  }, 20000)

  // 25 Dec, after the pictures of the joined app: a solid step of one colour was a grey or slate slab wherever the ground has several colours (a desktop seen through Glass, a theme's field).
  // The open box keeps the see-through step it has at rest, so it takes the ground where it lies and nothing changes colour when a sheet opens; what makes it safe is that nothing lies under it:
  // the start of a new chat has stepped back (above), and a thread's words end at the box's top edge (partsGuard: THE OPEN BOX).
  it('in the full chat the box keeps its see-through step while something is open in it, never a colour of its own; in the side chat its glass is not touched', async () => {
    await start()
    document.body.id = 'root'; document.body.classList.add('app') // stands in for #root.app, as below
    try {
      const box = () => part('.ap-dock .au-box'), ground = () => laid(box(), 'background')
      expect(ground(), 'the side chat at rest: the glass of the parts').toBe('')
      await stands('page')
      expect(ground(), 'the full chat at rest').toBe('rgb(var(--ink) / .07)')
      await act(async () => { openComposerSheet('ai') })
      await waitFor(() => expect(part('.ap-dock').hasAttribute('data-over')).toBe(true))
      expect(ground(), 'the full chat, a sheet open: the same see-through step').toBe('rgb(var(--ink) / .07)')
      expect(laid(box(), 'transition'), 'and no fade of a colour it no longer changes').toBe('')
      await stands('side')
      expect(ground(), 'the side chat, a sheet open: the blurring glass stays').toBe('')
      await stands('page')
      await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }) })
      await waitFor(() => expect(part('.ap-dock').hasAttribute('data-over')).toBe(false))
      expect(ground(), 'closed again').toBe('rgb(var(--ink) / .07)')
    } finally { document.body.removeAttribute('id') }
  }, 20000)

  it('the step back is a fade on the house pace; with reduced motion, the system\'s setting or the app\'s own, there is none', async () => {
    await start()
    expect(laid(body(), 'transition')).toMatch(/^opacity\b.*\b240ms\b/)
    // the box fades on the same clock as the chat (it used to take the browser's slower pace: 400 ms against the chat's 240, so its words outlasted the chat's under a menu)
    document.body.classList.add('app')
    expect(laid(dock(), 'transition')).toMatch(/opacity calc\(240ms \* var\(--au-pace, 1\)\) ease-out/)
    document.body.classList.remove('app')
    expect(laid(body(), 'transition', lookReduced)).toBe('none')
    document.body.classList.add('app'); document.body.setAttribute('data-reduced-motion', 'true') // stands in for #root.app, where ui/tokens.ts writes the app's own setting
    expect(laid(body(), 'transition')).toBe('none')
  }, 20000)
})

describe('a chat with a question that waits', () => {
  it('at rest nothing has stepped back and the thread takes a press; the arrow to the newest words is not shown while the question waits', async () => {
    await start()
    const arrow = document.createElement('button'); arrow.className = 'ap-jump'; body().append(arrow) // where Messages.tsx draws it once the thread is scrolled up (jsdom never scrolls)
    expect(laid(arrow, 'display', thread), 'no question: the arrow may show').toBe('')
    arrow.remove()
    const box = screen.getByLabelText('Message to Acira')
    fireEvent.change(box, { target: { value: 'Order my usual coffee from bluebottle' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    const run = await screen.findByRole('button', { name: 'Run' }, { timeout: 5000 })
    await act(async () => { fireEvent.click(run) })
    await screen.findByRole('alertdialog', {}, { timeout: 8000 })
    expect(shown(body())).toBe(1); expect(shown(dock())).toBe(1); expect(live(words())).toBe(true); expect(reachable(dock())).toBe(true)
    part('.ap-chat__body > .ap-messages-wrap').append(arrow)
    await waitFor(() => expect(laid(arrow, 'display', thread), 'a question waits: no arrow over it').toBe('none'))
    arrow.remove()
  }, 20000)

  it('the more menu over a waiting question: the chat, the box and the question go to nothing in the side chat and in the full chat (at .14 their words ran through the menu\'s own), and none of it is live (no press reaches Allow under the menu); back when it closes', async () => {
    await ask()
    for (const where of ['side', 'page'] as const) {
      await stands(where)
      expect(shown(body()), `${where}: at rest`).toBe(1)
      await open(moreKey())
      await waitFor(() => expect(shown(body()), `${where}: under the more menu`).toBe(0))
      expect(shown(dock()), `${where}: the box and the question under the more menu`).toBe(0); expect(reachable(dock())).toBe(false); expect(reachable(part('[role="alertdialog"]')), `${where}: the question is not live`).toBe(false)
      expect(live(words()), `${where}: what has stepped back is not live`).toBe(false)
      await escape()
      await waitFor(() => expect(shown(body()), `${where}: back`).toBe(1))
      expect(shown(dock())).toBe(1); expect(reachable(dock())).toBe(true); expect(live(words())).toBe(true)
    }
  }, 20000)

  it('the Chats list with chats in it lies over the chat AND the box: both go to nothing, in the side chat and in the full chat, and the thread takes no press; all back when it closes', async () => {
    await ask()
    for (const [where, left] of [['side', 0], ['page', 0]] as const) {
      await stands(where)
      expect(shown(body()), `${where}: at rest`).toBe(1); expect(shown(dock())).toBe(1); expect(live(words())).toBe(true); expect(reachable(dock())).toBe(true)
      await open(chatsKey()); expect(listOpen()).toBe(true)
      await waitFor(() => expect(shown(dock()), `${where}: the box under the list`).toBe(left))
      expect(shown(body()), `${where}: the chat under the list`).toBe(left)
      expect(reachable(dock()), `${where}: the box under the list`).toBe(false); expect(live(words()), `${where}: a key scrolled under the box`).toBe(false)
      await escape(); expect(listOpen()).toBe(false)
      await waitFor(() => expect(shown(dock()), `${where}: back`).toBe(1))
      expect(shown(body())).toBe(1); expect(live(words())).toBe(true); expect(reachable(dock())).toBe(true)
    }
  }, 30000)

  it('a row\'s menu in the Chats list: the list stays as it is beside it, rows, headings and foot rows (what the see-through menu covers is cut out at its place, ui/holeUnder.ts), and takes no press', async () => {
    await ask()
    document.body.classList.add('app') // stands in for #root.app (taken off again after each test)
    await open(chatsKey()); expect(listOpen()).toBe(true)
    const row = await waitFor(() => part('.ap-chats-pop .ap-chatrow')), heading = part('.ap-chats-pop .ap-pop__heading'), foot = part('.ap-chats-pop .ap-chats-foot')
    await open(part('.ap-chats-pop .ap-chatrow .ap-chatrow__more'))
    await waitFor(() => expect(part('.ap-chats-pop').hasAttribute('data-rowmenu')).toBe(true))
    const other = row.cloneNode(true) as HTMLElement; other.removeAttribute('data-menu'); row.after(other) // a second chat's row, as the list would hold it
    for (const [what, el] of [['its own row', row], ['another row', other], ['the heading', heading], ['the foot rows', foot]] as const) expect(shown(el), what).toBe(1)
    other.remove()
    await escape()
    await waitFor(() => expect(part('.ap-chats-pop').hasAttribute('data-rowmenu')).toBe(false))
  }, 20000)

  it('the line of another chat that waits steps back under every menu of the top line, and fades when it does', async () => {
    await ask()
    await act(async () => { newChat() }); await waitFor(() => expect(document.querySelector('.ap-needs')).not.toBeNull())
    expect(shown(line())).toBe(1); expect(laid(line(), 'transition')).toMatch(/^opacity\b/)
    for (const [where, underList] of [['side', 0], ['page', 0]] as const) {
      await stands(where)
      await open(moreKey()); await waitFor(() => expect(shown(line()), `${where}: under the more menu`).toBe(0)); expect(reachable(line())).toBe(false)
      await escape(); await waitFor(() => expect(shown(line())).toBe(1))
      await open(chatsKey()); await waitFor(() => expect(shown(line()), `${where}: under the Chats list`).toBe(underList))
      await escape(); await waitFor(() => expect(shown(line())).toBe(1))
    }
  }, 30000)
})

// 25 Dec 2026 (an earlier pass, the team): a hole left behind would cut words out of the chat. What lies under a see-through menu has a hole of its shape (ui/holeUnder.ts); it must go with the menu, however
// the menu goes. Asked of the real panel: the row's menu is opened the way a person opens it and closed in every way there is, and after each no layer may still be cut and no menu still be marked.
describe('the hole under a row\'s menu goes with the menu, however it goes', () => {
  it('a quick second press, Escape, a press outside, another chat opened, the panel closed while it is open, the row deleted: nothing is left cut', async () => {
    const real = Element.prototype.getBoundingClientRect
    // jsdom lays nothing out: every box is given the same place, so every layer lies under the menu and is cut while it is open
    Element.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect }
    const off = installHoleUnder(document.body, m => m.matches(MENUS)) // a menu hangs on #root, and on the body where there is none (ui/Popover.tsx layer())
    try {
      await ask()
      const menuNow = () => document.querySelector('.ap-pop.ap-chatrow-pop')
      const cuts = () => [...document.querySelectorAll<HTMLElement>(LAYERS)].filter(el => el.style.getPropertyValue('clip-path').startsWith('path(evenodd')).length
      const marks = () => document.querySelectorAll(`[${HOLED}]`).length
      const openMenu = async () => {
        if (!listOpen()) await open(chatsKey())
        await open(await waitFor(() => part('.ap-chats-pop .ap-chatrow .ap-chatrow__more')))
        await waitFor(() => expect(menuNow()).not.toBeNull())
        await waitFor(() => expect(cuts(), 'what lies under the open menu is cut').toBeGreaterThan(0))
        expect(marks(), 'and the menu has its mark').toBe(1)
      }
      const whole = async (how: string) => {
        await waitFor(() => expect(menuNow(), `${how}: the menu has gone`).toBeNull())
        await act(async () => { await Promise.resolve() })
        expect(cuts(), `${how}: a hole left behind`).toBe(0); expect(marks(), `${how}: a mark left behind`).toBe(0)
      }
      await openMenu(); await open(part('.ap-chats-pop .ap-chatrow .ap-chatrow__more')); await whole('a quick second press on its key')
      await openMenu(); await escape(); await whole('Escape')
      await openMenu(); await act(async () => { fireEvent.pointerDown(document.body); fireEvent.mouseDown(document.body); fireEvent.pointerUp(document.body); fireEvent.mouseUp(document.body); fireEvent.click(document.body) }); await whole('a press outside')
      await openMenu(); await open(part('.ap-chats-pop .ap-chatrow .ap-chatrow__main')); await whole('the chat opened from its row')
      // the panel is closed by the browser while the menu is open: whatever the panel does with the menu then, a cut never outlives it
      await openMenu(); await act(async () => { bridge.emitShell({ type: 'visibility', open: false }) }); await act(async () => { await Promise.resolve() })
      if (menuNow() === null) { expect(cuts(), 'the panel closed: a hole left behind').toBe(0); expect(marks()).toBe(0) } else { await act(async () => { bridge.emitShell({ type: 'visibility', open: true }) }); await escape(); await whole('the panel closed and opened again, then Escape') }
      // the chat is deleted while its row's menu is open (its task still waits, so the menu itself offers Stop, not Delete: the row is taken away from under the menu)
      await openMenu(); const row = part('.ap-chats-pop .ap-chatrow').getAttribute('data-glide')!; await act(async () => { deleteChat(row) }); await whole('the chat\'s row deleted')
      // and when the helper itself is taken away
      off(); expect(cuts()).toBe(0); expect(marks()).toBe(0)
    } finally { off(); Element.prototype.getBoundingClientRect = real }
  }, 30000)
})
