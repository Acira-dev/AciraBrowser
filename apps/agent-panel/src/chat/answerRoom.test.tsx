// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P2 (the answer gets the space): after a task the answer's first lines (and its result row) are in view in a narrow or low pane, the "jump to latest" arrow is not drawn over a conversation that
// is fully in view, and the "Keep a record" offer is slim there. jsdom has no layout: the geometry is given by hand; the real panel measurements are in the dsnb8 captures (GUARD/dsnb8/rc-*.png).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Follow } from './follow'
import { moreBelow, offersEnd } from './Messages'

const rect = (top: number, bottom: number): DOMRect => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
const at = (e: Element, top: number, bottom: number): void => { e.getBoundingClientRect = () => rect(top, bottom) }

describe('DSNB8: an untouched anchored view reveals the answer', () => {
  it('moves down by the asked amount, stays "untouched" for the next chunk, and never moves once the person has scrolled', () => {
    const el = document.createElement('div'), bubble = document.createElement('div')
    el.appendChild(bubble)
    const f = new Follow()
    f.anchor(el, bubble)
    expect(f.untouched(el)).toBe(true)
    expect(f.reveal(el, 50)).toBe(true)
    expect(el.scrollTop).toBe(50)
    expect(f.untouched(el)).toBe(true)
    expect(f.reveal(el, 20)).toBe(true)
    expect(el.scrollTop).toBe(70)
    el.scrollTop = 10 // the person scrolled
    expect(f.untouched(el)).toBe(false)
    expect(f.reveal(el, 40)).toBe(false)
    expect(el.scrollTop).toBe(10)
  })
  it('never moves up, and never before there was an anchor', () => {
    const el = document.createElement('div'), bubble = document.createElement('div')
    el.appendChild(bubble)
    const f = new Follow()
    expect(f.reveal(el, 30)).toBe(false) // no anchor yet: a view the person opened is theirs
    f.anchor(el, bubble)
    expect(f.reveal(el, -30)).toBe(false)
    expect(f.reveal(el, 0)).toBe(false)
    expect(el.scrollTop).toBe(0)
  })
})

describe('DSNB8: nothing of the conversation below the view = no jump arrow', () => {
  const thread = (paneBottom: number, lastBottom: number) => {
    const el = document.createElement('div'), turn = document.createElement('article'), last = document.createElement('div')
    turn.className = 'ap-turn'; turn.appendChild(last); el.appendChild(turn)
    at(el, 0, paneBottom); at(turn, 0, paneBottom + 300) /* the turn is as tall as the pane: empty room below the words */; at(last, 100, lastBottom)
    return el
  }
  it('is false while the last line sits inside the pane, true when words continue below it', () => {
    expect(moreBelow(thread(400, 380))).toBe(false)
    expect(moreBelow(thread(400, 404))).toBe(false) // within 4 px of the edge
    expect(moreBelow(thread(400, 520))).toBe(true)
  })
  // 25 Dec 2026 (design audit A2-04): the last line and the Copy row of a finished answer stood under the box, and nothing said so
  it('what stands under the box is below the view, and is offered as soon as the thread does not go there by itself', () => {
    const chat = document.createElement('div'), el = thread(858, 809); chat.className = 'ap-chat'; chat.style.setProperty('--au-dock', '131px'); chat.append(el); Object.defineProperty(el, 'clientHeight', { value: 858 })
    expect(moreBelow(el)).toBe(true) // the box begins at 727
    at(el.querySelector('div')!, 100, 725); expect(moreBelow(el)).toBe(false); at(el.querySelector('div')!, 100, 760)
    const f = new Follow(); let tall = 858 + 114; Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => tall })
    expect(offersEnd(el, f)).toBe(true) // 114 px to go
    tall = 858 + 40; expect(offersEnd(el, f)).toBe(false) // it follows: it is on its way to the end
    f.escape(); expect(offersEnd(el, f)).toBe(true) // the answer stands at its first line, 40 px of it are under the box
    tall = 858; expect(offersEnd(el, f)).toBe(false) // at the end there is nowhere to jump to
  })
  it('says yes where there is no layout (as before)', () => { expect(moreBelow(document.createElement('div'))).toBe(true) })
})

describe('DSNB8: the record offer is slim in a narrow or low panel', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/features/replay/replay.css'), 'utf8').replace(/\r\n/g, '\n')
  it('keeps the reassurance line for screen readers (never display:none) in a low panel', () => {
    const low = css.slice(css.indexOf('@media (max-height: 640px)'))
    expect(low).toMatch(/clip-path: inset\(50%\)/)
    expect(low).not.toMatch(/display:\s*none/)
  })
})
