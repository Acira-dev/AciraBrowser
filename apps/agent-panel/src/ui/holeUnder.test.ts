// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec 2026, after the pictures of the joined app: a row's menu, its delete question, the answer's More menu and its forms are see-through on glass (they take the ground where they lie), so NOTHING may
// lie under them, wherever the popover lands: in its list, past the list's foot, flipped up over the search field and the tabs, slid over its own row, on the thread, on the message box. A blur does not
// help on a see-through page (the blurred copy lies over the sharp original: the list's lower edge ran as a sharp line through the menu). So what lies under such a menu has a hole of its exact shape.
// The team's four conditions: safe when it fails (the look hangs on the helper's mark), there from the first frame to the last with the menu's own corners, no cost while no menu is open, and the
// words at 4.5:1 on the pane plus the step (tests/readable-chat.test.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AROUND, HOLED, LAYERS, MENUS, NOTICE, TOP, holePath, installHoleUnder, syncHoles } from './holeUnder'

const box = (el: Element, left: number, top: number, width: number, height: number): void => { (el as HTMLElement).getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect }
const frames = async (n = 3): Promise<void> => { for (let i = 0; i < n; i++) await new Promise<void>(done => requestAnimationFrame(() => done())) }
/** After the turn in which something was hung on #root or taken away: what the watcher did there, before any frame. */
const turn = (): Promise<void> => Promise.resolve().then(() => undefined)
const hole = (el: Element | null): string => (el as HTMLElement).style.getPropertyValue('clip-path')
const R = { rx: 24, ry: 24 }
/** What the look asks for with the chats column closed: the menus hung on #root (look.css gives only those the token), not a menu of the top line. */
const onlyMenus = (m: HTMLElement): boolean => m.matches(MENUS)
/** ... and with the column open (chats/chats.css): the menus of the top line too. */
const withTop = (m: HTMLElement): boolean => m.matches(MENUS) || m.matches('.au-top')
let off: (() => void) | undefined
afterEach(() => { off?.(); off = undefined; document.body.innerHTML = ''; vi.restoreAllMocks() })

/** The panel as it stands with the Chats list open: the head (its title, and the key that holds the list), the list, the thread and the dock with a card and the box; a menu is hung on #root. */
function panel(): { root: HTMLElement; menu: (cls: string, at: [number, number, number, number]) => HTMLElement } {
  document.body.innerHTML = `<div id="root"><div class="ap-app">
    <div class="ap-ground"></div>
    <header class="ap-header"><button class="ap-head__name">New chat</button><span class="ap-chip-wrap"><button class="ap-chats-btn"></button><div class="ap-pop au-top ap-chats-pop"><div class="au-top__in"><div class="ap-search"></div><div class="ap-chats-list"><div class="ap-chatrow" data-menu=""></div><div class="ap-chatrow"></div></div></div></div></span></header>
    <main class="ap-main"><div class="ap-chat"><div class="ap-chat__window"><div class="ap-chat__body"><div class="ap-messages"></div></div></div><footer class="ap-dock"><section class="ap-recchoice"></section><div class="au-box"></div></footer></div></main>
  </div></div>`
  const root = document.getElementById('root')!, q = (s: string) => root.querySelector(s)!
  box(q('.ap-ground'), 0, 0, 480, 820); box(q('.ap-header'), 0, 0, 480, 49); box(q('.ap-head__name'), 60, 12, 200, 28); box(q('.ap-chip-wrap'), 356, 10, 28, 28); box(q('.ap-chats-btn'), 356, 10, 28, 28)
  box(q('.ap-chats-pop'), 70, 49, 340, 360); box(q('.ap-chat__window'), 0, 49, 480, 771); box(q('.ap-chat__body'), 0, 49, 480, 771); box(q('.ap-recchoice'), 12, 560, 456, 90); box(q('.au-box'), 12, 662, 456, 86)
  return { root, menu: (cls, [l, t, w, h]) => { const m = document.createElement('div'); m.className = `ap-pop ${cls}`; m.style.borderTopLeftRadius = '24px'; box(m, l, t, w, h); root.appendChild(m); return m } }
}

describe('the hole under a see-through menu', () => {
  it('the path is everything but the menu\'s own rounded shape, in the cut layer\'s own measure', () => {
    expect(holePath([{ x: 10, y: 20, w: 100, h: 50, ...R }], 480, 771)).toBe('path(evenodd, "M-64 -64H544V835H-64Z M34 20H86A24 24 0 0 1 110 44V46A24 24 0 0 1 86 70H34A24 24 0 0 1 10 46V44A24 24 0 0 1 34 20Z")')
    expect(AROUND, 'the layer\'s own box and the room for its soft shadow: a clip of tens of thousands of pixels is dropped on a layer of glass (the Chats list came out square and uncut on the plain page)').toBeLessThanOrEqual(128)
    expect(holePath([{ x: 0, y: 0, w: 30, h: 20, ...R }], 100, 100), 'a corner is never larger than half the plate').toContain('M15 0H15A15 10 0 0 1 30 10V10A15 10 0 0 1 15 20')
    expect(holePath([{ x: 1.26, y: 2.04, w: 10, h: 10, rx: 0, ry: 0 }], 100, 100)).toContain('M1.3 2H11.3')
  })

  it('a row\'s menu: in the turn it is hung, what it covers is cut at its place and only there, and it has its mark; in the turn it is taken away nothing is left', async () => {
    const { root, menu } = panel(), q = (s: string) => root.querySelector(s)
    off = installHoleUnder(root, onlyMenus)
    for (const s of ['.ap-chats-pop', '.ap-chat__body', '.au-box', '.ap-head__name']) expect(hole(q(s)), `${s}: nothing open, nothing cut`).toBe('')
    // past the list's foot: 138..410 wide, 100..440 high; the list ends at 409, the box begins at 662
    const m = menu('ap-chatrow-pop', [138, 100, 272, 340])
    expect(m.hasAttribute(HOLED), 'not before its ground is cleared').toBe(false)
    await turn() // no frame has passed: the first painted frame has the hole and the mark
    expect(hole(q('.ap-chats-pop')), 'the list, its plate and its rows, in the list\'s own measure (it begins at 70, 49)').toBe(holePath([{ x: 68, y: 51, w: 272, h: 340, ...R }], 340, 360))
    expect(hole(q('.ap-chat__body')), 'the thread behind it').toBe(holePath([{ x: 138, y: 51, w: 272, h: 340, ...R }], 480, 771))
    expect(m.hasAttribute(HOLED)).toBe(true)
    expect(hole(q('.au-box')), 'the box is not under it').toBe('')
    expect(hole(q('.ap-head__name')), 'nor is the head').toBe('')
    expect(hole(m), 'the menu itself is never cut').toBe('')
    // flipped up over the search field, the tabs and the head's title: the hole follows the menu, frame by frame
    box(m, 138, 8, 272, 330)
    await frames()
    expect(hole(q('.ap-head__name')), 'the title of the head under it').toBe(holePath([{ x: 78, y: -4, w: 272, h: 330, ...R }], 200, 28))
    expect(hole(q('.ap-chats-pop'))).toBe(holePath([{ x: 68, y: -41, w: 272, h: 330, ...R }], 340, 360))
    // the keys of the head: the one that holds the Chats list is never cut as a whole (its clip would take the list's glass from its ground), so the key in it is cut by itself
    expect(hole(q('.ap-chats-btn')), 'the Chats key under the menu, by itself').toBe(holePath([{ x: -218, y: -2, w: 272, h: 330, ...R }], 28, 28))
    expect(hole(q('.ap-chip-wrap')), 'never what holds the list').toBe('')
    m.remove()
    await turn()
    for (const s of ['.ap-chats-pop', '.ap-chat__body', '.ap-head__name', '.ap-chats-btn']) expect(hole(q(s)), `${s}: gone with the menu, whole again`).toBe('')
  })

  it('a part under the menu that wears another cut than the hole (its own movement, as an animation, wins for its time): for that time the menu is the solid plate, and see-through again after', async () => {
    const { root, menu } = panel(), q = (s: string) => root.querySelector(s) as HTMLElement
    off = installHoleUnder(root, onlyMenus)
    const m = menu('ap-pop--more', [20, 600, 240, 180]) // on the thread and on the message box
    await turn()
    expect(m.hasAttribute(HOLED), 'cut in force on the thread and on the box').toBe(true)
    // the box moves: its own animation cuts it, and that wins over the cut written on it
    const real = window.getComputedStyle.bind(window), box = q('.au-box')
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation(((el: Element, pseudo?: string | null) => (el === box ? ({ clipPath: 'inset(0px 0px 12px)', getPropertyValue: () => 'inset(0px 0px 12px)' } as unknown as CSSStyleDeclaration) : real(el, pseudo))) as typeof window.getComputedStyle)
    await frames()
    expect(m.hasAttribute(HOLED), 'the box is not cut by the hole now: no see-through plate over its words').toBe(false)
    expect(hole(box), 'the cut stays written, so it holds the moment the movement ends').not.toBe('')
    spy.mockRestore()
    await frames()
    expect(m.hasAttribute(HOLED), 'the movement has ended: see-through again').toBe(true)
  })

  it('while it comes and goes the menu is scaled, and the hole has its box and its corners as they are drawn', async () => {
    const { root, menu } = panel()
    off = installHoleUnder(root, onlyMenus)
    const m = menu('ap-pop--more', [100, 200, 196, 98]) // drawn at .98 of 200 x 100
    Object.defineProperty(m, 'offsetWidth', { value: 200 }); Object.defineProperty(m, 'offsetHeight', { value: 100 })
    await turn()
    expect(hole(root.querySelector('.ap-chat__body'))).toBe(holePath([{ x: 100, y: 151, w: 196, h: 98, rx: 24 * .98, ry: 24 * .98 }], 480, 771))
  })

  it('the More menu under an answer: the thread and the message box under it are cut; a list it does not reach is not', async () => {
    const { root, menu } = panel(), q = (s: string) => root.querySelector(s)
    off = installHoleUnder(root, onlyMenus)
    menu('ap-pop--more', [20, 600, 240, 180]) // down over the foot of the record card and the box
    await turn()
    expect(hole(q('.ap-chat__body'))).toBe(holePath([{ x: 20, y: 551, w: 240, h: 180, ...R }], 480, 771))
    expect(hole(q('.au-box'))).toBe(holePath([{ x: 8, y: -62, w: 240, h: 180, ...R }], 456, 86))
    expect(hole(q('.ap-recchoice'))).toBe(holePath([{ x: 8, y: 40, w: 240, h: 180, ...R }], 456, 90))
    expect(hole(q('.ap-chats-pop')), 'the list is not under it').toBe('')
    // the thread is cut on its lane: its window has a clip of its own while the box changes height (chat/Box.tsx), and the thread's fade is a mask on the list inside
    expect(hole(q('.ap-chat__window'))).toBe(''); expect(hole(q('.ap-messages'))).toBe('')
    expect(readFileSync(join(__dirname, '..', 'chat', 'Box.tsx'), 'utf8')).toMatch(/view\.animate\(\[\{ clipPath: `inset\(/)
  })

  it('SAFE WHEN IT FAILS: a menu has its mark only when its ground was cleared; nothing to cut, an error, or no helper leave it the solid plate', async () => {
    const { root, menu } = panel()
    // nothing under it that can be cut (the layers are not there): no mark
    for (const el of root.querySelectorAll(LAYERS)) el.remove()
    off = installHoleUnder(root, onlyMenus)
    const lone = menu('ap-chatrow-pop', [138, 100, 272, 340])
    await turn(); await frames()
    expect(lone.hasAttribute(HOLED)).toBe(false)
    off(); lone.remove()
    // an error while it works: every mark and every hole is taken back
    const again = panel()
    let fail = false
    off = installHoleUnder(again.root, () => { if (fail) throw new Error('broken'); return true })
    const m = again.menu('ap-chatrow-pop', [138, 100, 272, 340])
    await turn()
    expect(m.hasAttribute(HOLED)).toBe(true)
    fail = true
    await frames()
    expect(m.hasAttribute(HOLED)).toBe(false); expect(hole(again.root.querySelector('.ap-chats-pop'))).toBe('')
    // and the look: see-through only with the mark
    const strip = (f: string) => readFileSync(join(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), look = strip('look.css')
    expect(look).toContain('.app.au[data-glass] .ap-pop:is(.ap-chatrow-pop, .ap-pop--more, .ap-pop--form) { --ap-over-if-holed: rgb(var(--ap-raise-ink) / var(--ap-raise)); }')
    expect(look).toContain('.app .ap-pop:is(.ap-chatrow-pop, .ap-pop--more, .ap-pop--form)[data-holed] { --ap-over: var(--ap-over-if-holed); }')
    expect(look.match(/--ap-over:/g)?.length, 'no other rule makes a plate see-through').toBe(1)
    expect(strip('../chats/chats.css')).toContain('--ap-float-bg: var(--ap-over, var(--au-box));')
    expect(HOLED).toBe('data-holed')
  })

  it('a menu the look keeps solid (no glass, more contrast) is not marked and cuts nothing', async () => {
    const { root, menu } = panel()
    off = installHoleUnder(root, () => false)
    const m = menu('ap-chatrow-pop', [138, 100, 272, 340])
    await turn(); await frames()
    expect(hole(root.querySelector('.ap-chats-pop'))).toBe(''); expect(m.hasAttribute(HOLED)).toBe(false)
  })

  it('NO COST WHILE NONE IS OPEN: one watcher on what hangs on #root itself, no frame asked for; a frame loop only while a menu is open, ended in the turn it goes', async () => {
    const { root, menu } = panel()
    const asked = vi.spyOn(globalThis, 'requestAnimationFrame'), watched = vi.spyOn(MutationObserver.prototype, 'observe')
    off = installHoleUnder(root, onlyMenus)
    // what is hung on #root itself; and three attribute names under .ap-app (the app's two marks, a mounted menu's data-open): no list of children, no text, so nothing a growing answer writes
    expect(watched.mock.calls).toEqual([[root, { childList: true }], [root.querySelector('.ap-app'), { attributes: true, attributeFilter: ['data-open', 'data-head-open', 'data-chats-open'], subtree: true }]])
    const read = vi.spyOn(root, 'querySelectorAll')
    const tip = document.createElement('span'); root.querySelector('.ap-chat__body')!.appendChild(tip); tip.setAttribute('data-open', '') // a tip, an unfolded part: data-open on something that is no menu of the top line
    await turn()
    expect(read, 'not acted on: nothing is even looked for').not.toHaveBeenCalled()
    read.mockRestore()
    root.querySelector('.ap-messages')!.appendChild(document.createElement('p')) // an answer grows
    await turn(); await new Promise(done => setTimeout(done, 40))
    expect(asked, 'nothing open: no frame').not.toHaveBeenCalled()
    const m = menu('ap-pop--more', [20, 300, 240, 180])
    await turn()
    expect(asked).toHaveBeenCalledTimes(1)
    await frames(2)
    const while_open = asked.mock.calls.length
    m.remove(); await turn(); await new Promise(done => setTimeout(done, 40))
    const after = asked.mock.calls.length
    await new Promise(done => setTimeout(done, 60))
    expect(asked.mock.calls.length, 'closed: the loop has ended').toBe(after)
    expect(while_open).toBeGreaterThan(1)
    const src = readFileSync(join(__dirname, 'holeUnder.ts'), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/setTimeout|setInterval|characterData/)
    expect(src.match(/subtree/g), 'one watcher goes below its element, and only for attribute names').toHaveLength(1)
    expect(src).toMatch(/attributes: true, attributeFilter: \['data-open', 'data-head-open', 'data-chats-open'\], subtree: true/)
    expect(src.match(/childList/g), 'children are watched on #root alone').toHaveLength(1)
  })

  it('A MENU OF THE TOP LINE (the look asks for it beside the open column): learned from the app\'s own marks, marked though nothing lies under it, and what does lie under it is cut, never its own key', async () => {
    const { root } = panel(), q = (s: string) => root.querySelector(s) as HTMLElement
    // the "..." menu: mounted for good in the head, shown with data-open; the chats column stands at the left
    q('.ap-header').insertAdjacentHTML('beforeend', '<span class="ap-chip-wrap ap-hmore"><button class="ap-icon-btn"></button><div class="au-top ap-hmore__menu"></div></span>')
    q('.ap-main').insertAdjacentHTML('afterbegin', '<aside class="ap-chatcol"></aside>')
    const more = q('.ap-hmore__menu'), key = q('.ap-hmore > .ap-icon-btn'), col = q('.ap-chatcol'), list = q('.ap-chats-pop')
    more.style.borderTopLeftRadius = '24px'; list.remove() // with the column open the list is in the column
    box(q('.ap-hmore'), 400, 10, 28, 28); box(key, 400, 10, 28, 28); box(col, 0, 49, 272, 771); box(more, 0, 0, 0, 0)
    off = installHoleUnder(root, withTop)
    await turn()
    expect(more.hasAttribute(HOLED), 'closed: no plate').toBe(false)
    // it opens: the app says so on .ap-app, the menu on itself; it stands at the right, over nothing but the stepped-back chat
    box(more, 150, 36, 318, 300); more.setAttribute('data-open', ''); q('.ap-app').setAttribute('data-head-open', '')
    await turn()
    expect(more.hasAttribute(HOLED), 'alone under its key: the app has stepped the chat back, so it is glass').toBe(true)
    expect(hole(col), 'the column, where the menu reaches over it (150..272)').toBe(holePath([{ x: 150, y: -13, w: 318, h: 300, ...R }], 272, 771))
    expect(hole(q('.ap-head__name')), 'the title of the head under its top edge').toBe(holePath([{ x: 90, y: 24, w: 318, h: 300, ...R }], 200, 28))
    expect(hole(key), 'its own key stays whole: the menu grows out of it').toBe('')
    expect(hole(q('.ap-hmore')), 'and what holds the menu is never cut').toBe('')
    expect(hole(more)).toBe('')
    // it goes: data-open is taken away, in that turn nothing is left
    more.removeAttribute('data-open'); box(more, 0, 0, 0, 0); q('.ap-app').removeAttribute('data-head-open')
    await turn()
    expect(more.hasAttribute(HOLED)).toBe(false)
    for (const el of [col, q('.ap-head__name')]) expect(hole(el), 'whole again').toBe('')
    expect(TOP.split(', '), 'the schedule sheet says nothing when it comes: not learned, solid').toEqual(['.au-top[data-open]', '.ap-pop.au-top'])
  })

  it('a line under the head that holds its own open menu (the schedule line) is cut part by part, never whole', async () => {
    const { root } = panel(), q = (s: string) => root.querySelector(s) as HTMLElement
    q('.ap-main').insertAdjacentHTML('afterbegin', '<div class="ap-schedline"><span class="ap-schedline__text">Every day at 9</span><span class="ap-chip-wrap ap-schedmenu"><button class="ap-icon-btn"></button><div class="au-top ap-schedmenu__menu" data-open=""></div></span></div>')
    const line = q('.ap-schedline'), text = q('.ap-schedline__text'), own = q('.ap-schedmenu__menu')
    box(line, 0, 49, 480, 36); box(text, 16, 57, 200, 20); box(q('.ap-schedmenu'), 430, 53, 28, 28); box(q('.ap-schedmenu > .ap-icon-btn'), 430, 53, 28, 28); box(own, 100, 60, 360, 200)
    q('.ap-chats-pop').remove() // only the line's own menu is open
    off = installHoleUnder(root, withTop)
    await turn()
    expect(hole(line), 'never the line itself: it holds the menu, and a clip would cut the menu with it').toBe('')
    expect(hole(text), 'its words, under the menu').toBe(holePath([{ x: 84, y: 3, w: 360, h: 200, rx: 0, ry: 0 }], 200, 20))
    expect(own.hasAttribute(HOLED)).toBe(true)
    expect(hole(q('.ap-schedmenu > .ap-icon-btn')), 'its own key stays whole').toBe('')
  })

  it('the menu of a row in the Scheduled list (hung on #root while it shows, ScheduleLine.tsx) clears its ground as a chat row\'s does, in the turn it is hung', async () => {
    const { root } = panel(), q = (s: string) => root.querySelector(s) as HTMLElement
    off = installHoleUnder(root, m => m.matches('[data-in-list]')) // the column is closed: the look asks for this one alone
    const m = document.createElement('div'); m.className = 'au-top ap-schedmenu__menu'; m.setAttribute('data-in-list', ''); m.setAttribute('data-open', ''); m.style.borderTopLeftRadius = '24px'
    box(m, 180, 200, 220, 180); root.appendChild(m)
    await turn()
    expect(m.hasAttribute(HOLED)).toBe(true)
    expect(hole(q('.ap-chats-pop')), 'the rows under it').toBe(holePath([{ x: 110, y: 151, w: 220, h: 180, ...R }], 340, 360))
    expect(hole(q('.ap-chat__body')), 'and the thread behind the list').toBe(holePath([{ x: 180, y: 151, w: 220, h: 180, ...R }], 480, 771))
    m.remove()
    await turn()
    for (const s of ['.ap-chats-pop', '.ap-chat__body']) expect(hole(q(s)), `${s}: whole again`).toBe('')
  })

  it('that menu wears the very plate a chat row\'s menu wears (the same tokens), see-through only with the mark, and never blurs the list\'s own glass', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8'), look = src('look.css'), own = src('../features/schedules/scheduleLine.css')
    const plate = '.au-top.au-top.ap-schedmenu__menu[data-in-list]', token = (css: string, sel: string) => css.split('\n').find(l => l.trim().startsWith(sel) && l.includes('--ap-over-if-holed:'))?.match(/--ap-over-if-holed: ([^;]+);/)?.[1]
    const thin = `html:not([data-ground="frame"]) .app.au[data-glass]:not([data-material='matte'], [data-material='glossy']) `
    expect(token(own, `.app.au[data-glass] ${plate}`)).toBe(token(look, '.app.au[data-glass] .ap-pop:is(.ap-chatrow-pop'))
    expect(token(own, `${thin}${plate}`)).toBe(token(look, `${thin}.ap-pop.ap-chatrow-pop`))
    expect(token(own, `${thin}${plate}`)).toBeTruthy()
    expect(own).toContain(`.app.au[data-glass] ${plate}[data-holed] { background: var(--ap-over-if-holed); -webkit-backdrop-filter: none; backdrop-filter: none; }`)
    expect(own).toMatch(/\[data-in-list\] \{ --ap-over-if-holed: [^}]*background: var\(--au-box\); -webkit-backdrop-filter: none; backdrop-filter: none; \}/)
  })

  it('the Chats list can be a plate of its own (a menu of the top line) and is still cut under a row\'s menu', async () => {
    const { root, menu } = panel(), q = (s: string) => root.querySelector(s) as HTMLElement
    off = installHoleUnder(root, withTop)
    await turn()
    expect(q('.ap-chats-pop').hasAttribute(HOLED), 'the list, a plate: the thread behind it is cut').toBe(true)
    const m = menu('ap-chatrow-pop', [138, 100, 272, 340])
    await turn()
    expect(hole(q('.ap-chats-pop')), 'and a layer: cut under the row\'s menu').toBe(holePath([{ x: 68, y: 51, w: 272, h: 340, ...R }], 340, 360))
    expect(m.hasAttribute(HOLED)).toBe(true)
    expect(q('.ap-chats-pop').hasAttribute(HOLED)).toBe(true)
  })

  it('A NOTICE OVER A PAGE OF SETTINGS: told by its host, the page\'s list is cut in its shape while it stands, and the bar over unsaved changes with it; in a stack or without the page\'s mark it is no plate', async () => {
    document.body.innerHTML = `<div id="root"><div class="ap-app" data-surface="settings">
      <div class="ap-settings ap-settings--embedded"><div class="ap-settings__frame"><div class="ap-settings__over"><div class="rl-unsaved-bar"></div></div><div class="bs-main"><div class="bs-page"></div></div></div></div>
      <div class="ap-toast-wrap"><div class="ap-toast t-toast"></div></div>
    </div></div>`
    const root = document.getElementById('root')!, q = (s: string) => root.querySelector(s) as HTMLElement
    const list = q('.bs-main'), bar = q('.rl-unsaved-bar'), wrap = q('.ap-toast-wrap'), notice = q('.t-toast')
    box(list, 0, 0, 1180, 760); box(bar, 238, 706, 704, 38); box(notice, 440, 696, 300, 44); notice.style.borderTopLeftRadius = '16px'
    off = installHoleUnder(root, m => m.matches(NOTICE))
    syncHoles(); await turn()
    expect(hole(list), 'no mark of the page on its wrap (a sheet or the drawer lies over the page): nothing is cut').toBe('')
    expect(notice.hasAttribute(HOLED)).toBe(false)
    // its host says: over a page of Settings, and that it has come
    wrap.setAttribute('data-page', ''); syncHoles()
    expect(hole(list), 'the page\'s list, in the notice\'s shape, in that very turn').toBe(holePath([{ x: 440, y: 696, w: 300, h: 44, rx: 16, ry: 16 }], 1180, 760))
    expect(hole(bar), 'and the bar where it stands under the notice').toBe(holePath([{ x: 202, y: -10, w: 300, h: 44, rx: 16, ry: 16 }], 704, 38))
    expect(notice.hasAttribute(HOLED)).toBe(true)
    expect(hole(q('.bs-page')), 'the list is cut by itself, not its page').toBe('')
    // a second notice: a stack, where one lies on another
    wrap.setAttribute('data-stack', ''); syncHoles()
    expect(notice.hasAttribute(HOLED), 'in a stack: the solid plate').toBe(false)
    expect(hole(list)).toBe('')
    wrap.removeAttribute('data-stack'); syncHoles()
    expect(notice.hasAttribute(HOLED)).toBe(true)
    // it leaves: the loop that follows it sees it gone in the next frame, and nothing is left cut
    notice.remove(); await frames(2)
    for (const el of [list, bar]) expect(hole(el), 'whole again').toBe('')
    expect(NOTICE).toBe('.ap-toast-wrap[data-page]:not([data-stack]) > .t-toast')
    expect(MENUS.includes('t-toast'), 'the menus\' own list is not changed').toBe(false)
    off(); off = undefined
    expect(() => syncHoles(), 'without the helper: nothing happens, the plate is solid').not.toThrow()
  })

  it('a plate of glass is cut by itself, never through what holds it: a clip makes its element the root of every backdrop filter inside it, and a plate in it would lose the ground it filters', async () => {
    const { root, menu } = panel(), q = (s: string) => root.querySelector(s)
    off = installHoleUnder(root, onlyMenus)
    menu('ap-chatrow-pop', [138, 8, 272, 330])
    await turn()
    for (const s of ['.ap-header', '.ap-chip-wrap', '.ap-main', '.ap-app', '.ap-dock', '.ap-chat', '.ap-ground']) expect(hole(q(s)), `${s} holds glass, or is the ground itself`).toBe('')
    expect(hole(q('.ap-chats-pop'))).not.toBe('')
    for (const layer of LAYERS.split(', ')) expect(['.ap-app', '.ap-main', '.ap-chat', '.ap-dock', '.ap-header', '.ap-chat__window'], layer).not.toContain(layer)
  })

  it('it is the three plates, and it runs in the panel from the start', () => {
    expect(MENUS).toBe('.ap-pop.ap-chatrow-pop, .ap-pop.ap-pop--more, .ap-pop.ap-pop--form')
    const read = (f: string) => readFileSync(join(__dirname, f), 'utf8')
    expect(read('holeUnder.ts')).toContain("getPropertyValue('--ap-over-if-holed')")
    expect(read('../main.tsx')).toMatch(/installHoleUnder\(\)/)
    expect(read('Popover.tsx'), 'a menu is hung on #root itself, where this watches').toContain("return document.getElementById('root') ?? document.body")
  })
})
