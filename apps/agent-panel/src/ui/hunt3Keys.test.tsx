// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (the team, 23 Dec, try build 33 on Glass dark): the panel's look faults H05-H11, held so they cannot come back.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { placeBeside, placePopover, placeWithin } from './Popover'
import { setIpcForTests } from '../ipc/client'
import { appStore, TOAST_ACTION_MS } from '../state/app'
import { deleteChatWithUndo } from '../chats/ChatsPopover'
import { isDeleted } from '../chats/marks'

const read = (f: string) => readFileSync(path.resolve(__dirname, f), 'utf8')
const look = read('look.css').replace(/\/\*[\s\S]*?\*\//g, '')

describe('HUNT 3: the panel look', () => {
  it('H05 a heading in an answer keeps its 600 weight, also as the first line (the first-paragraph rules skip it)', () => {
    expect(look).toMatch(/#root\.app \.ap-md > \.ap-md__h \{ font: 600 13px\/18px/)
    expect(look).toMatch(/#root\.app \.ap-md > \.ap-md__h1 \{ font-size: 16px; line-height: 22px;/)
    expect(look).toMatch(/#root\.app \.ap-md > \.ap-md__h2 \{ font-size: 15px; line-height: 20px;/)
    for (const f of ['premium/design.css', 'premium/thread.css', 'motion/d-align.css']) expect(read(f)).toMatch(/\.ap-md > p:first-child:not\(\.ap-md__h\)/)
  })
  it('H06 a table is the code block\'s soft step, nothing sticky on a plate of its own, one line per cell', () => {
    expect(look).toMatch(/#root\.app \.ap-table__scroll \{ max-height: none; border: 0; border-radius: 6px; background: var\(--ip-well\); \}/)
    expect(look).toMatch(/#root\.app \.ap-table :is\(th, td\), #root\.app \.ap-table :is\(th, td\):first-child \{ position: static; background: none; white-space: nowrap;/)
  })
  it('H07 one meaning per icon: Test my rules is not the Chats clock, Export is not the Rules list', () => {
    const app = read('../app/App.tsx'), rows = read('../chats/ChatsPopover.tsx')
    expect(app).toMatch(/icon=\{<Scale size=\{20\} \/>\}>\{tr\("aciraSettings\.backtest"\)\}/)
    expect(app).toMatch(/icon=\{<Download size=\{20\} \/>\}>\{tr\("shortcuts\.export"\)\}/)
    expect(app).not.toMatch(/<History size/)
    expect(rows).toMatch(/activity: FileText, export: Download, trash: Trash2/)
  })
  it('H08 every menu of the top line is the box\'s own glass, no opaque override; a row\'s menu lies over words and cannot blur them, so it is the same glass made solid (audit A2-03)', () => {
    const parts = read('../../../../src/features/agent-ui/parts.css')
    expect(parts).toContain(".au[data-glass] :is(.au-top.au-top, .ap-chatcol) { background: var(--au-glass); -webkit-backdrop-filter: var(--au-glass-filter); backdrop-filter: var(--au-glass-filter);")
    expect(look).not.toMatch(/\.au-top\.au-top \{[^}]*--au-glass:/) // no near-black slab over the glass
    expect(look).not.toMatch(/\.au-top\.au-top \{[^}]*--au-floor/)
    const css = read('../chats/chats.css')
    expect(css).toContain('.app .ap-pop:is(.ap-chatrow-pop, .ap-pop--more, .ap-pop--form) { --ap-float-bg: var(--ap-over, var(--au-box)); --ap-float-filter: none; --ap-float-edge: var(--au-glass-rim); --ap-float-shadow: var(--au-float); }') // they take the ground where they lie: see-through with one faint step; what is under them is cut out (ui/holeUnder.ts; partsGuard: SEE-THROUGH MENUS)
    expect(css).not.toMatch(/--ap-float-bg: var\(--au-glass\)/) // the see-through tint is for what blurs what is under it
    expect(read('../chats/ChatsPopover.tsx')).toMatch(/within="\.ap-chats-pop" className="ap-chatrow-pop acira-panel"/)
    expect(css).toMatch(/\.app \.ap-pop\.ap-chatrow-pop \{ width: 272px; max-height: min\(560px, var\(--pop-room, 560px\)\); padding: 8px; border-radius: 24px; \}/)
  })
  it('the record card\'s More options has the house link look', () => {
    const css = read('../features/replay/replay.css')
    expect(css).toContain('.app .ap-recchoice .au-link { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; text-decoration-color: color-mix(in srgb, currentColor 36%, transparent); }')
  })
  it('H11 on Glass the pay question stays glass: a faint picture, no floor layer, the card the box\'s own glass', () => {
    const g = "html\\[data-ground='clear'\\] \\.app\\[data-glass\\]\\[data-material='glass'\\]"
    expect(look).toMatch(new RegExp(g + ' \\.ap-stage::after \\{ content: none; \\}'))
    expect(look).toMatch(new RegExp(g + ' \\.ap-stage > img \\{ opacity: \\.2; \\}'))
    expect(look).toMatch(new RegExp(g + " \\.ap-chat\\[data-stage='on'\\] \\.au-box \\{ background: var\\(--au-glass\\); \\}"))
    expect(read('tokens.ts')).toMatch(/root\.dataset\.material = settings\.template \? 'theme' : frameMaterialOf\(/)
  })
})

describe('HUNT 3 H36, H37', () => {
  it('H36 a menu whose leave played out is marked gone and stays unseen until it opens again', () => {
    const top = read('topMenu.ts')
    expect(top).toMatch(/a\.onfinish = \(\) => \{ back\(\); done\?\.\(\) \}/) // played, with the quick presses, in topMenu.test.ts
    expect(top).toMatch(/\(\) => menu\.setAttribute\('data-gone', ''\)\)/)
    expect(top.match(/menu\.removeAttribute\('data-gone'\)/g)?.length).toBe(2)
    expect(look).toMatch(/\.au-top\[data-gone\] \{ visibility: hidden; \}/)
  })
  it('H37 Show the page is the card\'s quiet key', () => {
    expect(read('../approvals/Frame.tsx')).toMatch(/<Key className="ap-frame__show" onClick=\{onShowPage\}>/)
  })
})

describe('C2: the AI\'s name on its key', () => {
  it('the key shows the short name beside the mark, keeps its words for a screen reader and its tooltip, and keeps only the mark in a busy narrow row', () => {
    const chip = read('../features/model/ModelChip.tsx')
    expect(chip).toMatch(/className="au-tb ap-aibtn" data-model-chip="" [^>]*aria-label=\{ai\.name\} title=\{ai\.title\}/)
    expect(chip).toMatch(/\{ai\.ai \? <span className="au-tb__word" aria-hidden="true">\{ai\.ai\}<\/span> : null\}/)
    expect(look).toMatch(/#root\.app \.ap-aibtn > \.au-tb__word \{ max-width: 10ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/)
    expect(look).toMatch(/@media \(max-width: 380px\) \{ #root\.app \.ap-composer__row\[data-busy\] \.ap-aibtn > \.au-tb__word \{ display: none; \} \}/)
  })
})

describe('HUNT 3 H09: a row menu that fits on neither side of its row slides along the pane, above the box', () => {
  const row = { left: 20, right: 300, top: 200, bottom: 232 }
  it('slides to fit whole, never past the floor', () => {
    const p = placePopover(row, { w: 272, h: 330 }, { w: 340, h: 520 }, 'bottom', 'end', 4, true)
    expect(p.maxHeight).toBe(330)
    expect(p.top + 330).toBeLessThanOrEqual(520 - 8)
    expect(p.top).toBeGreaterThanOrEqual(8)
  })
  it('without slide nothing changes: the menu takes the side with more room and scrolls', () => {
    const p = placePopover(row, { w: 272, h: 330 }, { w: 340, h: 520 }, 'bottom', 'end', 4)
    expect(p.maxHeight).toBe(520 - 232 - 4 - 8)
    expect(p.top).toBe(236)
  })
})

describe('HUNT 3 H10: a deleted chat can be undone until its toast ends', () => {
  afterEach(() => { vi.useRealTimers(); setIpcForTests(undefined) })
  const fake = () => {
    const calls: string[] = []
    setIpcForTests({ invoke: (async (name: string) => { calls.push(name); return name === 'chats.list' ? [] : undefined }) as never, onChunk: () => () => {}, onEvent: () => () => {}, onShell: () => () => {} } as never)
    return calls
  }
  it('Undo brings it back and nothing is deleted', () => {
    vi.useFakeTimers(); const calls = fake()
    deleteChatWithUndo('c-undo', 'Short question')
    expect(isDeleted('c-undo')).toBe(true)
    const toast = appStore.get().toast
    expect(toast?.text).toMatch(/Short question/)
    toast!.action!.run()
    expect(isDeleted('c-undo')).toBe(false)
    vi.advanceTimersByTime(TOAST_ACTION_MS + 100)
    expect(calls).not.toContain('chats.delete')
  })
  it('without Undo it is deleted for good when the toast ends', () => {
    vi.useFakeTimers(); const calls = fake()
    deleteChatWithUndo('c-gone', 'Gone')
    expect(calls).not.toContain('chats.delete')
    vi.advanceTimersByTime(TOAST_ACTION_MS + 100)
    expect(calls).toContain('chats.delete')
    expect(isDeleted('c-gone')).toBe(true)
  })
})

describe('RECORD-CARD: no question card is a solid plate on Glass; Matte keeps it', () => {
  const parts = read('../../../../src/features/agent-ui/parts.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const on = "#root.au[data-glass]:is([data-material='glass'], [data-material='theme'])"
  it('the record question floating over the chat is the box\'s own glass tint, with no third blur', () => {
    expect(parts).toContain(`${on} .ap-recchoice:not(.au-box .ap-recchoice) { background: var(--au-glass); --au-rim: var(--au-glass-rim); box-shadow: var(--au-glass-rim); }`)
  })
  it('a question in the thread is the thread\'s soft tint, named from #root so askCard.css cannot paint it solid', () => {
    expect(parts).toContain(`${on} .ac:not(.au-box .ac, .ap-needs, .ap-global) { background: var(--au-soft); box-shadow: var(--au-glass-rim); }`)
  })
  it('Matte and Glossy are not named, so they keep the solid plate', () => {
    expect(parts).not.toMatch(/data-material='(?:matte|glossy)'/)
  })
})

describe('HUNT3-KEYS-2 H09: a chat row\'s menu stays inside the Chats list', () => {
  const list = { left: 58, top: 49, right: 378, bottom: 441 } // the list as measured on try 34 (css px)
  it('a menu that fits opens inside the list, flipping or sliding, never past its edge', () => {
    for (const rowTop of [140, 200, 300, 400]) {
      const p = placeWithin({ left: 340, right: 364, top: rowTop, bottom: rowTop + 24 }, { w: 272, h: 330 }, list, 'bottom', 'end')
      expect(p.top).toBeGreaterThanOrEqual(list.top + 8)
      expect(p.top + Math.min(330, p.maxHeight)).toBeLessThanOrEqual(list.bottom - 8)
      expect(p.left).toBeGreaterThanOrEqual(list.left + 8)
      expect(p.left + 272).toBeLessThanOrEqual(list.right - 8)
      expect(p.maxHeight).toBe(330) // whole, nothing scrolls
    }
  })
  it('the row menu\'s rows are the header menu\'s height, so nine of them fit the list', () => {
    expect(read('../chats/chats.css')).toContain('.app .ap-chatrow-menu .au-item { min-height: 32px; }')
  })
  it('while a row\'s menu is open the list stays in sight round it and takes no press: the menu is solid, so nothing has to give way (audit A2-19)', () => {
    const css = read('../chats/chats.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toContain('.app .ap-chats-pop[data-rowmenu] > .au-top__in { pointer-events: none; }')
    expect(css).not.toMatch(/data-rowmenu\][^}]*opacity/)
    expect(read('../chats/ChatsPopover.tsx')).toMatch(/list\.setAttribute\('data-rowmenu', ''\)\n    return \(\) => list\.removeAttribute\('data-rowmenu'\)/)
  })
})

describe('A2-19: a row\'s menu never lies on the row it belongs to while there is room beside it', () => {
  const list = { left: 58, top: 62, right: 398, bottom: 582 }, pop = { w: 272, h: 331 }
  const row = (top: number) => ({ left: 356, right: 384, top: top + 4, bottom: top + 32 })
  const over = (p: { top: number }, top: number) => p.top < top + 32 && p.top + pop.h > top + 4
  it('in the side panel every row of a full list keeps its title in sight; near its ends the menu stays in the list', () => {
    for (let top = 160; top <= 460; top += 36) {
      const p = placeBeside(row(top), pop, list, { w: 480, h: 727 }, 'bottom', 'end', 4, true)
      expect(over(p, top), `row at ${top}`).toBe(false)
      expect(p.maxHeight).toBe(pop.h) // whole
      expect(p.top).toBeGreaterThanOrEqual(8); expect(p.top + pop.h).toBeLessThanOrEqual(727 - 8)
      const inside = placeWithin(row(top), pop, list, 'bottom', 'end')
      if (!over(inside, top)) expect(p).toEqual(inside)
    }
  })
  it('in a pane too low for that it slides inside the list, as before', () => {
    const low = { ...list, bottom: 420 }, p = placeBeside(row(240), pop, low, { w: 480, h: 430 }, 'bottom', 'end', 4, true)
    expect(p).toEqual(placeWithin(row(240), pop, low, 'bottom', 'end'))
  })
})

describe('A2-28: the Chats list\'s field and its tabs are equally wide', () => {
  it('both keep 8 px to the list and nothing more', () => {
    const css = read('../chats/chats.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.au-top\.ap-chats-pop \.ap-search\.ap-search:is\(:hover, :focus-within\) \{ height: 42px; margin: 0 8px 6px;/)
    expect(css).toContain('.app .au-top.ap-chats-pop .ap-chats-seg { margin: 0 8px 4px; padding-inline: 0; }')
  })
})

describe('A2-20: the "More" menu under an answer has the look of a chat row\'s menu', () => {
  const chats = read('../chats/chats.css').replace(/\/\*[\s\S]*?\*\//g, ''), parts = read('../../../../src/features/agent-ui/parts.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (css: string, selector: string) => css.split('}').map(r => r.split('{')).find(([s]) => s?.trim() === selector)?.[1]?.trim() ?? ''
  it('the same plate, corners and padding (the material is one rule for both, H08 above), as wide as its words', () => {
    expect(rule(chats, '.app .ap-pop.ap-chatrow-pop')).toMatch(/padding: 8px; border-radius: 24px;/)
    expect(rule(chats, '.app .ap-pop.ap-pop--more')).toBe('width: max-content; min-width: 240px; padding: 8px; border-radius: 24px;')
    expect(rule(chats, '.app .ap-pop.ap-pop--form')).toMatch(/border-radius: 24px;/)
  })
  it('the same rows: height, padding, corners, type, hover; no line between groups; no label is cut', () => {
    const row = rule(chats, '.app .ap-more .acira-menu-row'), item = rule(parts, '.au-item')
    for (const part of ['min-height: 32px;', 'padding: 6px 8px;', 'border-radius: 10px;', 'color: var(--au-1);', 'font: 400 13px/18px var(--font-ui);']) { expect(row).toContain(part); expect(item).toContain(part) }
    expect(row).toContain('height: auto;')
    expect(rule(chats, '.app .ap-more .acira-menu-row:not(.acira-menu-row-fact):is(:hover, :focus-visible)')).toBe('background: var(--au-soft);')
    expect(rule(chats, '.app .ap-more .acira-menu-title')).toBe('font-weight: 400; white-space: normal; overflow-wrap: anywhere;')
    expect(rule(chats, '.app .ap-more .acira-menu-icon')).toBe('justify-self: center; color: var(--au-2);')
    expect(rule(chats, '.app .ap-more .acira-menu-sep')).toBe(rule(chats, '.app .ap-chatrow-rule'))
  })
  it('both places that open it ask for that look, not for the old panel\'s', () => {
    for (const f of ['../run/MoreMenu.tsx', '../chat/PlainFooter.tsx']) { expect(read(f)).toMatch(/acira-panel ap-pop--more/); expect(read(f)).not.toMatch(/acira-panel-menu/) }
  })
})

describe('HUNT3-KEYS-2: a lone key beside a sentence keeps its width', () => {
  it('outside a row of keys, a key next to text is not flexed or squeezed', () => {
    const parts = read('../../../../src/features/agent-ui/parts.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(parts).toContain(':not(.au-keys) > .au-key:is(:has(~ :not(.au-key)), :not(.au-key) ~ .au-key) { flex: none; max-width: 100%; white-space: nowrap; }')
  })
})
