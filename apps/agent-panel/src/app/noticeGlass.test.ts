import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stripForNotice, wordsStayClear } from './App'

// 24 Dec 2026: the short notice over the box is the box's own glass, like the "needs your OK" banner, but only where no word can ever lie under it.
describe('the notice is the box\'s own glass where no word lies under it', () => {
  it('on a new chat: as long as the question and the suggestions can go up for it; solid where they have to scroll under it', () => {
    expect(wordsStayClear({ top: 60, dock: 660, words: 200, notice: 44 })).toBe(true)
    expect(wordsStayClear({ top: 64, dock: 318, words: 178, notice: 44 })).toBe(true)
    expect(wordsStayClear({ top: 64, dock: 300, words: 178, notice: 44 })).toBe(false)
  })
  it('it says so exactly where the strip the start keeps free holds the whole notice', () => {
    for (let dock = 240; dock <= 700; dock += 4) for (const notice of [44, 62, 80]) {
      const at = { top: 64, dock, words: 178, notice }, strip = stripForNotice(at), free = dock - 64 - 178
      // the air under the words at rest: half of what is free, more when a strip is kept
      const under = strip ? 16 + strip + Math.max(0, free - 32 - strip) / 2 : free / 2
      if (wordsStayClear(at)) expect(under).toBeGreaterThanOrEqual(notice + 16)
    }
  })
  it('with no room of its own (Settings, a sheet, a drawer) and in a stack it is never the box\'s glass by itself: that mark is not set there', () => {
    const app = readFileSync(join(__dirname, 'App.tsx'), 'utf8'), look = readFileSync(join(__dirname, '..', 'ui', 'look.css'), 'utf8')
    expect(app).toContain("toggleAttribute('data-clear', !!card && clear && !document.querySelector('.ap-settings, .ap-sheet, .ap-activity__drawer'))")
    expect(look).toContain('.ap-toast-wrap[data-clear]:not([data-stack]) > .t-toast { background: var(--au-glass); box-shadow: none; }')
    expect(look).toMatch(/\.ap-toast-wrap > \.t-toast \{[^}]*background: var\(--au-glass-solid, var\(--au-solid\)\)/)
  })
  // 25 Dec: over a PAGE of Settings the notice has no room of its own and nothing moves away for it: the page's list is cut in its shape while it stands (ui/holeUnder.ts), as the thread is under the answer's menu.
  it('over a page of Settings: it says so on its wrap and tells the helper; the glass only with the helper\'s mark, never in a stack, never under a sheet or the drawer', () => {
    const app = readFileSync(join(__dirname, 'App.tsx'), 'utf8'), look = readFileSync(join(__dirname, '..', 'ui', 'look.css'), 'utf8'), helper = readFileSync(join(__dirname, '..', 'ui', 'holeUnder.ts'), 'utf8')
    expect(app).toContain("wrap.current!.toggleAttribute('data-page', !!card && !messages && !!document.querySelector('.ap-settings--embedded .bs-main') && !document.querySelector('.ap-sheet, .ap-activity__drawer'))\n      syncHoles()".replace('\n', app.includes('\r\n') ? '\r\n' : '\n'))
    expect(app).toContain("import { syncHoles } from '../ui/holeUnder'")
    expect(helper).toContain("export const NOTICE = '.ap-toast-wrap[data-page]:not([data-stack]) > .t-toast'")
    expect(helper, 'what lies under it: the page\'s list, and the bar over unsaved changes').toMatch(/export const LAYERS = '[^']*, \.ap-settings--embedded \.bs-main, \.rl-unsaved-bar'/)
    expect(look).toContain('.app.au[data-glass] .ap-toast-wrap[data-page]:not([data-stack]) > .t-toast { --ap-over-if-holed: var(--au-glass); }')
    expect(look, 'the glass only with the mark; without it the solid plate above').toContain(':root:root:root .app .ap-toast-wrap[data-page]:not([data-stack]) > .t-toast[data-holed] { background: var(--au-glass); box-shadow: none; }')
    for (const rule of look.match(/[^{}]*\.ap-toast-wrap\[data-page\][^{}]*\{[^}]*background:[^}]*\}/g) ?? []) expect(rule, 'no glass over a page without the mark').toContain('[data-holed]')
  })
})
