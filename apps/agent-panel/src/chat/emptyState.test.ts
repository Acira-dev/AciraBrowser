// R101 UI-10 (R4): the empty chat offers what the person can do NOW, and the side pane's shell keeps one text edge and the browser's pane look.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stripForNotice } from '../app/App'
import { reachesMail, starterRows } from './ChatView'

const lib = [
  { title: 'Triage my unread email', group: 'inbox', startUrl: '{{inbox}}' },
  { title: 'Draft replies for my approval', group: 'inbox', startUrl: '{{inbox}}' },
  { title: 'Summarize a long article or PDF', group: 'research', startUrl: '{{url}}' },
  { title: 'Compare products side by side', group: 'research' },
  { title: 'News briefing on my topics', group: 'research' },
]
const texts = (rows: ReturnType<typeof starterRows>) => rows.map(r => r.text)

describe('starter rows come from what is available', () => {
  it('no mail connected: no mail task, not even a ready-made one; ready-made tasks that need no page come first', () => {
    const rows = texts(starterRows({ aboutPage: false, mail: false, library: lib, webTabs: 0 }))
    expect(rows).toHaveLength(3)
    expect(rows.some(t => /mail|repl/i.test(t))).toBe(false)
    expect(rows.slice(0, 2)).toEqual(['Compare products side by side', 'News briefing on my topics'])
  })
  it('a mail connector switched on brings the mail tasks', () => {
    expect(texts(starterRows({ aboutPage: false, mail: true, library: [], webTabs: 0 })).slice(0, 2)).toEqual(['Triage my unread email', 'Draft replies for my approval'])
  })
  it('nothing at all: safe generic tasks; open pages add "sum up the pages I have open"', () => {
    expect(texts(starterRows({ aboutPage: false, mail: false, library: [], webTabs: 0 }))).toEqual(['Research a topic and sum up the sources', 'Compare product prices across shops'])
    expect(texts(starterRows({ aboutPage: false, mail: false, library: [], webTabs: 3 }))[0]).toBe('Sum up the pages I have open')
  })
  it('beside a page: questions about that page only', () => {
    expect(texts(starterRows({ aboutPage: true, site: 'shop.test', mail: true, library: lib, webTabs: 4 }))).toEqual(['Summarize this page', 'What are the key points on this page?'])
  })
  it('mail is reached only by a switched-on connector that says so', () => {
    expect(reachesMail([])).toBe(false)
    expect(reachesMail([{ name: 'Gmail', enabled: true }])).toBe(true)
    expect(reachesMail([{ name: 'Gmail', enabled: false }])).toBe(false)
    expect(reachesMail([{ name: 'Linear', url: 'https://mcp.linear.app' }])).toBe(false)
  })
})

describe('the side pane shell (ui/r101-shell.css)', () => {
  const css = readFileSync(join(__dirname, '..', 'ui', 'r101-shell.css'), 'utf8')
  it('one text edge: the gutter is 20 and the head\'s sign stands on it', () => {
    expect(css).toMatch(/--ap-gutter:\s*20px/)
    expect(readFileSync(join(__dirname, '..', 'ui', 'look.css'), 'utf8')).toMatch(/\.ap-header \{[^}]*padding: 0 12px 0 20px;/)
  })
  it('the pane wears the browser\'s tokens: --surface-alt ground, the side-panel card line and highlight, radius 8', () => {
    expect(css).toMatch(/--ap-pane: var\(--surface-alt/)
    expect(css).toMatch(/rgb\(255 255 255 \/ \.10\)/) // side-panel-sites-frame.html --line (dark)
    expect(css).toMatch(/rgb\(0 0 0 \/ \.08\)/) // and light
    expect(css).toMatch(/border-radius: 8px; box-shadow: inset 0 0 0 1px var\(--ap-pane-line\)/)
  })
  it('the box shows no ring of its own while typing: the caret, in the accent, is the focus', () => {
    const box = readFileSync(join(__dirname, 'composer.css'), 'utf8'), parts = readFileSync(join(__dirname, '../../../../src/features/agent-ui/parts.css'), 'utf8')
    expect(box + parts).not.toMatch(/:focus-within/)
    expect(parts).toMatch(/\.au-field \{[^}]*caret-color: var\(--accent\)/)
  })
  it('the start stands in the middle of what is free over the box (the founders, 24 Dec), at whatever height the box is, by auto margins and never a fixed top', () => {
    const look = readFileSync(join(__dirname, '..', 'ui', 'look.css'), 'utf8')
    expect(look).toMatch(/\.ap-chat\[data-empty\] \.ap-chat__body \{ display: flex; flex-direction: column; overflow-y: auto; padding-bottom: var\(--au-dock, 0px\); \}/)
    expect(look).toMatch(/\.ap-start \{[^}]*flex: none;[^}]*margin-block: auto; padding: 16px 12px;/) // 12 = the box's own edge
    expect(look).not.toMatch(/\.ap-start > h2[^{]*\{[^}]*margin-top: auto/)
    // a menu that opens in the box takes the start half the way up: it stays in the middle of what is left
    expect(readFileSync(join(__dirname, 'Box.tsx'), 'utf8')).toContain('(w.base - h) / (chat.dataset.empty === undefined ? 1 : 2)')
  })
})

// R101 W9 (founder, 22 Nov): the empty chat says only the question, then the composer, then the suggestions. No mark, nothing above the question, and no hint line ("Type / for ready-made tasks" was
// redundant with the three rows and the + menu's own "Use a ready-made task..." row: typing "/" still opens them).
describe('the empty chat: only the question, the composer, the suggestions', () => {
  const read = (...parts: string[]) => readFileSync(join(__dirname, ...parts), 'utf8')
  const view = read('ChatView.tsx')
  const empty = view.slice(view.indexOf('function EmptyState'), view.indexOf('export function ChatView'))
  it('EmptyState has no mark and no hint line, and nothing above the question: unfinished chats are in the chat list only (24 Dec)', () => {
    expect(empty).not.toMatch(/DotMatrix|ap-empty__mark|ap-empty__hint|<kbd>/)
    expect(empty).toContain('<h2>{tr("pn.au.start")}</h2>')
    expect(view).not.toMatch(/ap-recent|pn\.au\.continue/)
    expect(read('..', 'ui', 'look.css')).not.toMatch(/ap-recent/)
    expect(empty).toMatch(/<div className="ap-empty ap-start" ref=\{start\}>\s*<h2>/)
  })
  it('no stylesheet and no component draws a mark or a hint of the empty state any more', () => {
    for (const file of ['page.css', 'r101-shell.css', 'r101.css', 'styles.css']) expect(read('..', 'ui', file)).not.toMatch(/ap-empty__mark|ap-empty__hint|ap-dock__hint/)
    expect(read('Dock.tsx')).not.toMatch(/slash-hint|ap-dock__hint|slashHint|emptyHint/)
    expect(view).not.toMatch(/emptyHint|Type <kbd>/)
  })
  it('the "/" door stays: the + menu has its "Ready-made tasks" row, which types the "/"', () => {
    const composer = read('Composer.tsx')
    expect(composer).toContain('pn.skills.SkillsGallery.readyMadeTasks')
    expect(composer).toMatch(/handleChange\(`\$\{value\}[^`]*`?.*\/`\)/)
  })
  it('the start is declared once, in ui/look.css: one question, bigger on the page, its rows bleeding to the same edge', () => {
    const look = read('..', 'ui', 'look.css')
    expect(look).toMatch(/\.ap-start > h2 \{[^}]*font: 600 22px\/28px/) // 24 Dec 2026: the question leads (the drawing the founder accepted)
    expect(look).toMatch(/data-surface="page"\] \.ap-start > h2 \{ margin-bottom: 18px; font-size: 32px; line-height: 40px/)
    expect(look).toMatch(/\.ap-starters \{[^}]*margin: 0 -8px;/)
    expect(look).toMatch(/\.ap-starter \{[^}]*padding: 8px;/)
    for (const f of ['styles.css', 'r101.css', 'r101-shell.css', 'page.css']) expect(read('..', 'ui', f), f).not.toMatch(/\.ap-start |\.ap-starters? \{|\.ap-empty > h2/)
  })
})

// R101 W (founder: nothing overlaps text): the panel's notice never covers the question, the composer or the suggestions, nor a thread's last words; and it says what is true on the page too.
describe('the notice (toast) never covers words', () => {
  const read = (...parts: string[]) => readFileSync(join(__dirname, ...parts), 'utf8')
  it('on a new chat it stands above the box as over a thread, never over the question as if it were its first line', () => {
    const app = read('..', 'app', 'App.tsx')
    expect(app).not.toContain(".ap-start > h2')")
    expect(app).toContain("style.setProperty('--ap-toast-bottom', `${r ? Math.max(20, Math.round(window.innerHeight - r.top + 8)) : 20}px`)")
  })
  it('there the question and the suggestions make room for it only where it would touch them, and glide there and back', () => {
    // the free space is 600 high, the words 200: 200 are free under them
    expect(stripForNotice({ top: 60, dock: 660, words: 200, notice: 44 })).toBe(0)
    expect(stripForNotice({ top: 60, dock: 660, words: 200, notice: 184 })).toBe(0)
    expect(stripForNotice({ top: 60, dock: 660, words: 200, notice: 185 })).toBe(193)
    // a low window (the full chat at 480): only what is free, so nothing begins to scroll and the words stay 8 px clear of it
    const strip = stripForNotice({ top: 64, dock: 318, words: 178, notice: 44 }); expect(strip).toBe(44); expect(16 + 178 + 16 + strip).toBeLessThanOrEqual(318 - 64); expect(16 + strip - (44 + 8)).toBe(8)
    expect(stripForNotice({ top: 64, dock: 300, words: 178, notice: 44 })).toBe(52) // no room at all: the words can be scrolled out from under it
    expect(read('..', 'ui', 'look.css')).toContain('html[data-toast] .ap-chat[data-empty] .ap-start { padding-bottom: calc(16px + var(--ap-toast-reserve, 0px)); }')
    expect(read('..', 'ui', 'look.css')).toMatch(/\.ap-start \{[^}]*transition: padding-bottom calc\(240ms \* var\(--au-pace, 1\)\)/)
  })
  it('over a thread the thread box ends above the notice, which has its own strip while it is up', () => {
    expect(read('..', 'app', 'App.tsx')).toContain('--ap-toast-reserve')
    expect(read('..', 'ui', 'page.css')).toContain('html[data-toast] .app .ap-messages-wrap { margin-bottom: var(--ap-toast-reserve, 0px); }')
  })
  it('the wording is true on the chat page too: no panel is closed there', () => {
    expect(read('..', 'state', 'finished.ts')).toContain('tasks finished while you were away.')
    expect(read('..', 'state', 'finished.ts')).not.toContain('while the panel was closed.')
  })
})

// R101 W10 (founder, "rookie issues") and the design of 21 Dec: what opens from the box opens IN it. There is no second surface that could be cut off or lie across anything.
describe('what the message box opens is part of the box', () => {
  const read = (...parts: string[]) => readFileSync(join(__dirname, ...parts), 'utf8')
  it('no sheet is a floating layer: nothing of the box is placed, layered or framed on its own', () => {
    const css = read('composer.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/position: (absolute|fixed)|z-index/)
    const sheet = /\n\.au-sheet \{([^}]*)\}/.exec(read('..', '..', '..', '..', 'src', 'features', 'agent-ui', 'parts.css'))![1]!
    expect(sheet).not.toMatch(/background|box-shadow|border|position/)
    expect(sheet).toMatch(/max-height: var\(--au-room, none\); overflow-y: auto/) // a low pane: it scrolls inside the box
  })
  it('the words and the row stay the same elements: every sheet is a sibling before them', () => {
    const composer = read('Composer.tsx'), main = composer.indexOf('ap-composer__main')
    for (const sheet of ['data-sheet="plus"', 'data-sheet="mode"', 'data-sheet="ai"']) { expect(composer.indexOf(sheet)).toBeGreaterThan(-1); expect(composer.indexOf(sheet)).toBeLessThan(composer.lastIndexOf('ap-composer__main')) }
    expect(main).toBeGreaterThan(-1)
  })
})

describe('the starting rows are in one language (round 3, built app in German)', () => {
  it('the library\'s ready-made task names exist only in English: another language shows the translated rows instead of a half-English list', async () => {
    const { setLocale } = await import('@browser/i18n')
    await setLocale('de')
    try {
      const rows = texts(starterRows({ aboutPage: false, mail: false, library: lib, webTabs: 0 }))
      expect(rows.some(t => /Compare products side by side|News briefing on my topics/.test(t))).toBe(false)
      expect(rows).toHaveLength(2)
    } finally { await setLocale('en') }
  })
})
