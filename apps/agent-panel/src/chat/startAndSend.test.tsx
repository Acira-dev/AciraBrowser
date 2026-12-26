// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: the start arrives as one piece and leaves as that played back; the sent message goes from the box into its bubble; with reduced motion nothing plays; one plate goes along under a list's rows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mo = vi.hoisted(() => ({ on: true }))
vi.mock('@browser/features/agent-ui/motion', async original => ({ ...(await original<typeof import('@browser/features/agent-ui/motion')>()), moves: () => mo.on, pace: () => 1 }))
import { DUR, leaves, pressedAt, when } from '@browser/features/agent-ui/motion'
import { followPlate } from '../ui/followPlate'
import { carry, makeRoom, partsRide, placesOf, ridesUp, SETTLED, tallOf, toEnd } from './rise'
import { flying, forgetSend, noteSend, takeFlight } from './sendFly'
import { startArrives, startLeaves } from './startMotion'

interface Play { el: Element; frames: Keyframe[]; opts: KeyframeAnimationOptions; anim: { onfinish?: () => void } }
let plays: Play[] = []
beforeEach(() => { mo.on = true; plays = []; Element.prototype.animate = function (this: Element, frames: unknown, opts: unknown) { const anim = {}; plays.push({ el: this, frames: frames as Keyframe[], opts: opts as KeyframeAnimationOptions, anim }); return anim as Animation } as never })
afterEach(() => { document.body.innerHTML = ''; delete (Element.prototype as { animate?: unknown }).animate; vi.useRealTimers() })
const rect = (el: Element, l: number, t: number, w: number, h: number) => { el.getBoundingClientRect = () => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t }) as DOMRect }

describe('the start', () => {
  const start = () => { document.body.innerHTML = '<div class="ap-start"><h2>Q</h2><div class="ap-starters"><button class="ap-starter">a</button><button class="ap-starter">b</button></div></div>'; return document.querySelector<HTMLElement>('.ap-start')! }
  it('comes greeting first, and goes the same way back, last one first', () => {
    const el = start(); startArrives(el); const came = plays; plays = []; startLeaves(el)
    expect(came.map(p => p.el.textContent)).toEqual(['Q', 'a', 'b'])
    expect(came.map(p => p.opts.delay)).toEqual([0, 105, 150])
    expect(plays.map(p => p.opts.delay)).toEqual([70, 35, 0])
    for (const [i, p] of plays.entries()) expect(p.frames).toEqual([...came[i]!.frames].reverse())
    expect(plays[0]!.opts.easing).toBe(came[0]!.opts.easing)
  })
  it('is simply there with reduced motion', () => { mo.on = false; startArrives(start()); expect(plays).toEqual([]) })
})

describe('the send', () => {
  const chat = () => {
    document.body.innerHTML = '<div class="ap-chat"><div class="ap-messages"><div class="ap-turn"><div class="ap-bubble--user"><p class="ap-bubble__text">Hi</p></div></div></div><textarea style="padding: 10px 12px"></textarea></div>'
    const q = (s: string) => document.querySelector<HTMLElement>(s)!; rect(q('textarea'), 100, 700, 400, 40); rect(q('.ap-bubble--user'), 440, 600, 60, 34); rect(q('.ap-bubble__text'), 452, 607, 36, 18)
    return { chat: q('.ap-chat'), field: q('textarea'), bubble: q('.ap-bubble--user'), list: q('.ap-messages') }
  }
  it('the words start where they stood in the field, the plate starts as the field, and both end as the bubble', () => {
    const c = chat(); noteSend(c.field, 'c1', 'Hi'); expect(flying(c.chat)).toBe(true); expect(takeFlight(c.bubble, 'c1', 'Hi')).toBe(true)
    const words = plays.find(p => p.el.classList.contains('ap-bubble__text'))!, plate = plays.find(p => p.opts.pseudoElement === '::before' && 'transform' in p.frames[0]!)!
    expect(words.frames).toEqual([{ transform: 'translate(-340px, 103px)' }, { transform: 'none' }])
    expect(c.bubble.closest<HTMLElement>('.ap-turn')!.dataset.landing).toBe('') // "Thinking" waits until the message has arrived
    expect(plate.frames[0]!.transform).toBe(`translate(0px, 106px) scale(${400 / 60}, ${40 / 34})`)
    words.anim.onfinish!(); expect(flying(c.chat)).toBe(false); expect(c.bubble.dataset.flying).toBeUndefined(); expect(c.bubble.closest<HTMLElement>('.ap-turn')!.dataset.landing).toBeUndefined()
  })
  it('a first word of the answer that is faster than the message waits for it, then comes up', () => {
    const c = chat(); noteSend(c.field, 'c1', 'Hi'); takeFlight(c.bubble, 'c1', 'Hi')
    const answer = document.createElement('div'); answer.className = 'ap-bubble ap-bubble--agent'; c.bubble.closest('.ap-turn')!.append(answer)
    const words = plays.find(p => p.el.classList.contains('ap-bubble__text'))!; words.anim.onfinish!()
    expect(plays.find(p => p.el === answer)!.frames).toEqual([{ opacity: 0 }, { opacity: 1 }])
  })
  it('the chat stays under the box when something of it lies there, and a send without a bubble leaves nothing behind', () => {
    vi.useFakeTimers(); const c = chat(); Object.defineProperty(c.list, 'scrollHeight', { value: 900, configurable: true }); noteSend(c.field, 'c1', 'Hi'); expect(flying(c.chat)).toBe(false)
    Object.defineProperty(c.list, 'scrollHeight', { value: 0, configurable: true }); noteSend(c.field, 'c1', 'Hi'); expect(flying(c.chat)).toBe(true); vi.advanceTimersByTime(1001); expect(flying(c.chat)).toBe(false)
  })
  it('a flight is taken by the bubble of its own chat with its own words, and by no other (a send that was refused, queued, or followed by another chat)', () => {
    const c = chat(); noteSend(c.field, 'c1', 'Hi '); expect(takeFlight(c.bubble, 'c2', 'Hi')).toBe(false); expect(takeFlight(c.bubble, 'c1', 'Something else')).toBe(false); expect(plays).toEqual([])
    expect(takeFlight(c.bubble, 'c1', 'Hi')).toBe(true); expect(takeFlight(c.bubble, 'c1', 'Hi')).toBe(false) // once
  })
  it('a send that came to nothing gives the chat back at once', () => {
    const c = chat(); noteSend(c.field, 'c1', 'Hi'); expect(flying(c.chat)).toBe(true); forgetSend(); expect(flying(c.chat)).toBe(false); expect(takeFlight(c.bubble, 'c1', 'Hi')).toBe(false)
  })
  it('an older message that lands while a newer one is under way does not take the chat out from under it', () => {
    const c = chat(); noteSend(c.field, 'c1', 'Hi'); takeFlight(c.bubble, 'c1', 'Hi'); const first = plays.find(p => p.el.classList.contains('ap-bubble__text'))!
    const second = c.bubble.cloneNode(true) as HTMLElement; c.bubble.after(second); rect(second, 440, 640, 60, 34); rect(second.querySelector('p')!, 452, 647, 36, 18); plays = []
    noteSend(c.field, 'c1', 'Hi'); expect(takeFlight(second, 'c1', 'Hi')).toBe(true); first.anim.onfinish!(); expect(flying(c.chat)).toBe(true)
    plays.find(p => p.el.classList.contains('ap-bubble__text'))!.anim.onfinish!(); expect(flying(c.chat)).toBe(false)
  })
  // 25 Dec 2026: the error stood until the app took it out, one to three frames after the message had started, and its words were read through the message's.
  /** The box's own movements ask for a DOM with paint themselves (motion.ts moves()). */
  const paint = () => { Object.defineProperty(navigator, 'userAgent', { value: 'a browser with paint', configurable: true }); window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never }
  afterEach(() => { delete (navigator as unknown as Record<string, unknown>).userAgent })
  /** The field at 700 to 740, over it an error at 570 to 680: its title ends at 600, its line at 620, its keys at 680. */
  const withError = () => {
    paint(); const c = chat(), box = document.createElement('div'); box.className = 'au-box'; c.field.before(box)
    box.innerHTML = '<div class="ac ap-error" role="alert"><div class="ac-words"><h3 class="ac-title">The model declined this</h3><p class="ac-line">Try rewording it</p></div><div class="ac-end"><button>Try again</button></div></div>'; box.append(c.field)
    const error = box.querySelector<HTMLElement>('.ap-error')!; rect(box, 100, 560, 400, 200); rect(error, 100, 570, 400, 110); rect(error.querySelector('.ac-title')!, 110, 580, 300, 20); rect(error.querySelector('.ac-line')!, 110, 600, 300, 20); rect(error.querySelector('.ac-end')!, 110, 640, 380, 40)
    for (const n of box.querySelectorAll('*')) n.getClientRects = () => [n.getBoundingClientRect()] as unknown as DOMRectList
    return { ...c, box, error }
  }
  it('every row of an error over the field is gone before the message gets there, the lowest first, in the words it had as they were sent', () => {
    const c = withError(); noteSend(c.field, 'c1', 'Hi'); c.error.querySelector('.ac-title')!.textContent = 'Something went wrong' // the app changes its words before the message has started
    expect(takeFlight(c.bubble, 'c1', 'Hi')).toBe(true)
    const gone = c.box.querySelector<HTMLElement>(':scope > .au-gone')!, words = plays.find(p => p.el.classList.contains('ap-bubble__text'))!, ms = words.opts.duration as number, off = (s: string) => plays.find(p => p.el === gone.querySelector(s))!
    expect(c.error.style.visibility).toBe('hidden'); expect(gone.textContent).toContain('The model declined this'); expect(gone.getAttribute('role')).toBeNull()
    // the message's words go from 710 to 607: they get to the keys' foot (680) after 30 of 103 px, to the line's (620) after 90, and never to the title's (600), which goes with the others
    for (const [row, y] of [['.ac-end', 680], ['.ac-line', 620]] as const) { const p = off(row); expect(p.frames).toEqual([{ opacity: 1 }, { opacity: 0 }]); expect(p.opts.duration).toBeCloseTo(Math.min(.3, when((710 - y) / 103)) * ms, 3) }
    expect(off('.ac-end').opts.duration as number).toBeLessThan(off('.ac-line').opts.duration as number); expect(off('.ac-title').opts.duration).toBeCloseTo(.3 * ms, 3)
    // the app takes the error out: nothing of it comes back
    leaves(c.error, undefined, true); c.error.remove(); return Promise.resolve().then(() => expect(c.box.querySelectorAll('.au-gone')).toHaveLength(1))
  })
  it('an error that was taken out just before the message starts goes the same way, once', async () => {
    const c = withError(); noteSend(c.field, 'c1', 'Hi'); leaves(c.error, undefined, true); c.error.remove(); takeFlight(c.bubble, 'c1', 'Hi'); await Promise.resolve(); await Promise.resolve()
    expect(c.box.querySelectorAll('.au-gone')).toHaveLength(1); expect(plays.some(p => p.frames.some(k => 'clipPath' in k))).toBe(false)
  })
  it('an error that the app keeps is seen again after the message has passed', () => {
    vi.useFakeTimers(); const c = withError(); noteSend(c.field, 'c1', 'Hi'); takeFlight(c.bubble, 'c1', 'Hi'); expect(c.error.style.visibility).toBe('hidden'); vi.advanceTimersByTime(700); expect(c.error.style.visibility).toBe(''); expect(c.error.dataset.passed).toBeUndefined()
  })
  // 25 Dec 2026, film of JOIN B: Stop while a question waits. The words were gone after 120 ms, the box had 27 px to go then: it stood empty. After Allow and Block, which are keys of the card, they always went with the box.
  it('a card that goes with no key of its own pressed (Stop, Escape) keeps its words while the box closes over it, as after its own keys', async () => {
    /** the share of the words still seen at a moment of the leaving */
    const seen = (copy: Element, t: number) => { const p = plays.find(q => q.el === copy && q.frames.some(k => 'opacity' in k))!, x = Math.min(1, t / (p.opts.duration as number)), at = p.frames.map((k, i) => ({ o: Number(k.opacity), x: (k.offset as number | undefined) ?? i / (p.frames.length - 1) })), i = Math.max(1, at.findIndex(k => k.x >= x)), a = at[i - 1]!, b = at[i]!; return a.o + (b.o - a.o) * (x - a.x) / (b.x - a.x) }
    const goes = async (key: boolean) => { document.body.innerHTML = ''; plays = []; const c = withError(); if (key) pressedAt(c.error.querySelector('button')!); leaves(c.error); c.error.remove(); await Promise.resolve(); return c.box.querySelector<HTMLElement>(':scope > .au-gone')! }
    const near = when(1 - 8 / 134) * DUR // the box has 8 of its 134 px to go
    const stopped = await goes(false), without = [0, 60, 120, near, DUR].map(t => seen(stopped, t))
    expect(without[0]).toBe(1); expect(without[2]).toBeGreaterThan(.4); expect(without[3]).toBeGreaterThan(.1); expect(without[4]).toBe(0)
    const allowed = await goes(true); [0, 60, 120, near, DUR].forEach((t, i) => expect(seen(allowed, t)).toBeCloseTo(without[i]!, 5))
  })
  it('the time at which the curve has gone a share of its way', () => { expect(when(0)).toBe(0); expect(when(1)).toBe(1); expect(when(.5)).toBeCloseTo(.161, 2); expect(when(.9)).toBeGreaterThan(when(.5)) })
  it('nothing flies with reduced motion', () => { mo.on = false; const c = chat(); noteSend(c.field, 'c1', 'Hi'); expect(flying(c.chat)).toBe(false); expect(takeFlight(c.bubble, 'c1', 'Hi')).toBe(false); expect(plays).toEqual([]) })
})

describe('the plan opens where "Thinking" stood', () => {
  it('the message comes down into the line\'s place in a glide, and what the box itself moved is not counted twice', () => {
    document.body.innerHTML = '<div class="ap-chat"><div class="ap-messages-wrap"><div class="ap-messages"><div class="ap-turn"><div id="mine"></div><div id="line"></div></div></div></div></div>'
    const el = document.querySelector<HTMLElement>('.ap-messages')!, turn = document.querySelector<HTMLElement>('.ap-turn')!, mine = document.getElementById('mine')!, tops = new Map<Element, number>([[mine, 500], [document.getElementById('line')!, 540]])
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get(this: HTMLElement) { return tops.get(this) ?? 0 } }); Object.defineProperty(el, 'clientHeight', { value: 700 })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const stop = ridesUp(el, turn, () => true, () => undefined), box = (went: number) => document.querySelector('.ap-chat')!.dispatchEvent(new CustomEvent(SETTLED, { detail: { went, rides: true } }))
    tops.set(mine, 300); tops.set(document.getElementById('line')!, 340); box(-200); expect(plays).toEqual([]) // only the box grew: Box.tsx carries the chat
    document.getElementById('line')!.remove(); tops.set(mine, 129); box(-200) // it grew by another 200 and the line of 29 px went
    expect(plays.map(p => [p.el.id, p.frames[0]])).toEqual([['mine', { translate: '0 -29px' }]])
    // 25 Dec 2026: the error leaves (120 px) in the same moment as "Thinking" (52 px) comes under a message just sent: what the line takes is a glide of the whole chat, not a leap in one frame
    plays = []; tops.set(mine, 197); box(120); expect(plays.map(p => [p.el.className, p.frames])).toEqual([['ap-messages-wrap', [{ translate: '0 52px' }, { translate: 'none' }]]])
    // ... and the same in a plain send, with no error: the box gives back the 10 px of the line that was typed in the moment "Thinking" comes
    plays = []; tops.set(mine, 155); box(10); expect(plays.map(p => [p.el.className, p.frames[0]])).toEqual([['ap-messages-wrap', { translate: '0 52px' }]])
    stop(); vi.unstubAllGlobals(); delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop
  })
})

describe('the turn before the one that is sent', () => {
  // 25 Dec 2026, film of JOIN B: it was gone, or 340 px higher, in the first frame. It had been sent itself, so it was as tall as the pane with its words at the foot; a send takes that height from it, and only its top was looked at.
  it('its words go up from where they stood, not its top', () => {
    document.body.innerHTML = '<div class="ap-messages"><div class="ap-turn" id="old"><div id="words"></div></div><div class="ap-turn" id="new"></div></div>'
    const el = document.querySelector<HTMLElement>('.ap-messages')!, old = document.getElementById('old')!, words = document.getElementById('words')!, turn = document.getElementById('new')!, tops = new Map<Element, number>([[old, 28], [words, 465]]), glides = () => plays.map(p => [p.el.id, p.frames[0]])
    const own = (n: Element, k: string, get: () => unknown) => Object.defineProperty(n, k, { configurable: true, get })
    for (const n of [old, words, turn]) { own(n, 'offsetTop', () => tops.get(n) ?? 0); own(n, 'offsetHeight', () => 60) } own(el, 'clientHeight', () => 751)
    turn.remove(); const were = placesOf(el); el.append(turn)
    tops.set(words, 28); el.scrollTop = -98; makeRoom(el, turn, were); expect(glides()).toEqual([['old', { translate: '0 339px' }]]) // the words stand at 126 now
    // a turn that is gliding is the frame its own parts are measured in
    plays = []; tops.set(words, 0); own(words, 'offsetParent', () => old); makeRoom(el, turn, were); expect(glides()).toEqual([['old', { translate: '0 339px' }]])
    // sent from far up in the chat: the last page of the way, not all of it
    plays = []; makeRoom(el, turn, new Map([[old, 126 + 5000]])); expect(glides()).toEqual([['old', { translate: '0 751px' }]])
  })
  // 25 Dec 2026, measured on the page: the newest turn is as tall as the pane, so what grows in it or under it moves nothing above it; the chat was carried as a whole, and the end of the turn before was thrown by 44 to 150 px in one frame.
  it('stands still where nothing moved it: under a line that came, a line that went, a box that grew or closed', () => {
    document.body.innerHTML = '<div class="ap-chat"><div class="ap-messages-wrap"><div class="ap-messages"><div class="ap-turn" id="old"><div id="words"></div></div><div class="ap-turn" id="new"><div id="mine"></div></div></div></div></div>'
    const at = (id: string) => document.getElementById(id)!, el = document.querySelector<HTMLElement>('.ap-messages')!, tops = new Map<Element, number>([[at('old'), 20], [at('words'), 20], [at('new'), 100], [at('mine'), 501]]); let grew: () => void = () => undefined
    const own = (n: Element, k: string, get: () => unknown) => Object.defineProperty(n, k, { configurable: true, get })
    for (const n of tops.keys()) { own(n, 'offsetTop', () => tops.get(n)); own(n, 'offsetHeight', () => 60) } own(el, 'clientHeight', () => 751)
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { grew = f } observe() {} disconnect() {} })
    const stop = ridesUp(el, at('new'), () => true, () => undefined), box = (went: number, rides = true) => document.querySelector('.ap-chat')!.dispatchEvent(new CustomEvent(SETTLED, { detail: { went, rides } }))
    /** how far a thing is thrown in the first frame: by the chat, by the box (Box.tsx carries the chat back by what its foot went), and by itself */
    const thrown = (id: string, boxWent = 0) => plays.filter(p => p.el.contains(at(id))).reduce((sum, p) => sum + Number(/0 (-?[\d.]+)px/.exec(String((p.frames[0] as { translate?: string }).translate))?.[1] ?? 0), 0 - boxWent), step = (f: () => void) => { plays = []; f() }
    step(() => { tops.set(at('mine'), 457); grew() }); expect([thrown('mine'), thrown('words')]).toEqual([44, 0]) // a line came
    step(() => { tops.set(at('mine'), 480); grew() }); expect([thrown('mine'), thrown('words')]).toEqual([-23, 0]) // a line went
    step(() => { tops.set(at('mine'), 350); box(-130) }); expect([thrown('mine', -130), thrown('words', -130)]).toEqual([130, 0]) // an error came into the box
    step(() => { tops.set(at('mine'), 436); box(130) }); expect([thrown('mine', 130), thrown('words', 130)]).toEqual([-86, 0]) // it left with the message, and "Thinking" (44 px) came
    step(() => { tops.set(at('mine'), 426); box(-10, false) }); expect(plays).toEqual([]) // the box makes room for the browser's own line without a glide
    // a chat that was not sent here (its newest turn is as tall as its words): everything goes the same way, as one body, and nothing more is asked for
    step(() => { tops.set(at('mine'), 382); tops.set(at('old'), -24); tops.set(at('words'), -24); grew() }); expect([thrown('mine'), thrown('words')]).toEqual([44, 44]); expect(plays).toHaveLength(1)
    stop(); vi.unstubAllGlobals()
  })
})

describe('the parts of the chat ride by themselves', () => {
  // 25 Dec 2026: the chat rode as a whole while a message left the box, its lower edge with it, and cut the message off where it started
  it('with the box while a message is on its way: every part, and of the newest turn what stands in it, not the turn itself', () => {
    document.body.innerHTML = '<div class="ap-messages"><div class="ap-turn" id="old"></div><div class="ap-turn" id="new"><div id="mine"></div><div id="line"></div></div></div>'
    partsRide(document.querySelector<HTMLElement>('.ap-messages')!, -84)
    expect(plays.map(p => [p.el.id, p.frames[0]])).toEqual([['old', { translate: '0 -84px' }], ['mine', { translate: '0 -84px' }], ['line', { translate: '0 -84px' }]])
  })
  // 25 Dec 2026: as a task ended the message was carried twice, by its own glide and by the chat's, and stood up to 131 px lower in the first frame
  it('as a task ends: the chat goes the way that is seen, once, and a scroll of the browser\'s own does not hide what became shorter', () => {
    document.body.innerHTML = '<div class="ap-chat"><div class="ap-messages-wrap"><div class="ap-messages"><div class="ap-turn"><div id="mine" data-flip="user"></div></div></div></div></div>'
    const el = document.querySelector<HTMLElement>('.ap-messages')!, turn = document.querySelector<HTMLElement>('.ap-turn')!, mine = document.getElementById('mine')!; let top = 148, tall = 710, grew: () => void = () => undefined
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return top } }); Object.defineProperty(el, 'clientHeight', { value: 700 }); Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => tall })
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { grew = f } observe() {} disconnect() {} })
    const stop = ridesUp(el, turn, () => true, () => undefined)
    top = 24; rect(mine, 0, 24, 60, 34); carry(turn, new Map([['user', 148]])); expect(plays.map(p => [p.el.className, p.frames[0]])).toEqual([['ap-messages-wrap', { translate: '0 124px' }]])
    plays = []; grew(); expect(plays).toEqual([]) // the same way is not gone again
    top = 29; tall = 705; el.dispatchEvent(new Event('scroll')); grew(); expect(plays.map(p => [p.el.id, p.frames[0]])).toEqual([['mine', { translate: '0 -5px' }]])
    // down (a stopped task folds away): each part goes its own way (flip.ts), the chat does not
    plays = []; top = 289; rect(mine, 0, 289, 60, 34); carry(turn, new Map([['user', 29]])); grew(); expect(plays).toEqual([])
    stop(); carry(turn, new Map([['user', 400]])); expect(plays).toEqual([])
    vi.unstubAllGlobals(); delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop
  })
})

describe('the end of the chat', () => {
  it('is the browser\'s own at rest, and while something moves it is where the last part ends, not where the movement still holds it: the view never goes past it and falls back', () => {
    document.body.innerHTML = '<div class="ap-messages" style="padding-bottom: 176px"><div></div><div style="margin-bottom: 4px"></div></div>'
    const el = document.querySelector<HTMLElement>('.ap-messages')!, last = el.lastElementChild as HTMLElement, has = (n: HTMLElement, v: Record<string, unknown>) => { for (const [k, value] of Object.entries(v)) Object.defineProperty(n, k, { value, configurable: true }) }, moving = (on: boolean) => has(el, { getAnimations: () => (on ? [{}] : []) })
    has(el, { clientHeight: 751, scrollHeight: 1021 }); has(last, { offsetTop: 400, offsetHeight: 420, offsetParent: el }) // it ends at 1000; a message on its way holds the foot at 1021
    moving(true); expect(tallOf(el)).toBe(1000); toEnd(el); expect(el.scrollTop).toBe(249)
    moving(false); expect(tallOf(el)).toBe(1021); toEnd(el); expect(el.scrollTop).toBe(1021) // nothing moves: the browser's count, whatever our own sum says
    moving(true); has(el, { scrollHeight: 1002 }); expect(tallOf(el)).toBe(1002) // a part of a pixel here and there
    has(el, { scrollHeight: 1021 }); has(last, { offsetHeight: 0 }); expect(tallOf(el)).toBe(1021) // nothing to measure
  })
})

describe('the plate under the rows', () => {
  const over = (el: Element) => el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
  it('is one element that goes from row to row, is off on the open row and when the pointer leaves, and is taken away with the list', () => {
    document.body.innerHTML = '<div id="l"><button class="r">a</button><button class="r">b</button><button class="r" data-current>c</button></div>'
    const list = document.getElementById('l')!, [a, b, c] = [...list.querySelectorAll('.r')], stop = followPlate(list, '.r'), plate = list.querySelector<HTMLElement>('.ap-plate')!
    over(a!); expect(plate.dataset.on).toBe(''); expect(plate.dataset.glide).toBeUndefined()
    over(b!); expect(plate.dataset.glide).toBe(''); expect(list.querySelectorAll('.ap-plate')).toHaveLength(1)
    over(c!); expect(plate.dataset.on).toBeUndefined()
    over(a!); list.dispatchEvent(new Event('pointerleave')); expect(plate.dataset.on).toBeUndefined()
    stop(); expect(list.querySelector('.ap-plate')).toBeNull(); expect(list.dataset.plate).toBeUndefined()
  })
})
