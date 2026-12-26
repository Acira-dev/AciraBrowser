// SPDX-License-Identifier: AGPL-3.0-only
// Round 101 (UI-11, founder S19: "the chat and the scheduled buttons are literally sticking to each other... no animation, it's a straight cut... not only in these two things, like everywhere"):
// the agent view has ONE segmented control, the browser's (components/Segmented.tsx), and its twin for the groups the view draws itself (r101-edges.css family 6). A radio group or tab list in a
// component that is neither fails here; the thumb is ONE element that moves (never a class swap on the buttons); the twin's timing and curve are the browser's.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..', '..')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full, out) } else out.push(full)
  }
  return out
}
const rel = (f: string) => path.relative(root, f).split(path.sep).join('/')
const sources = walk(path.join(root, 'src')).filter(f => /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) && !/[\\/]dev[\\/]/.test(f))
const edges = readFileSync(path.join(root, 'src/ui/r101-edges.css'), 'utf8')
const browserSeg = path.resolve(root, '..', '..', 'src', 'components')

/** The shared control's classes: the browser's own (rendered by Segmented) and the twin's groups. */
const SHARED = ['ap-seg', 'boundary-seg', 'rl-tabs']
/** Groups that are not a switch between a few states, and why. */
const ALLOW: Record<string, string> = {
  'rl-menu__list': 'a menu of rows (decision menu), the browser\'s menu rows with a check, not a toggle',
  'ap-import__tabs': 'a chooser among the browser\'s or manager\'s export guides (four to nine named entries that wrap), not a mode switch',
  'rp-tabs': 'the run\'s own tabs: a list of pages the run touched, one per page',
  'ap-bt__choices': 'Backtest (UI-9\'s folder, listed for them): full-width radio rows that say what each choice does, not a compact switch',
}
/** Stylesheets that still paint their own thumb, and whose it is. */
const HOSTS: Record<string, string> = {}

describe('one segmented control (family 6)', () => {
  it('every radio group and tab list in the agent view is the shared control or a listed exception', () => {
    const bad: string[] = []
    for (const f of sources) {
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/<(?:div|span|nav|ul)\b[^>]*role="(?:radiogroup|tablist)"[^>]*>/g)) {
        const tag = m[0]
        const cls = /className="([^"]*)"/.exec(tag)?.[1] ?? /className=\{`([^`]*)`\}/.exec(tag)?.[1] ?? ''
        const words = cls.split(/\s+/)
        if (words.some(w => SHARED.includes(w)) || words.some(w => ALLOW[w])) continue
        bad.push(`${rel(f)}: ${tag.slice(0, 120)}`)
      }
    }
    expect(bad).toEqual([])
  })

  it('the Chats | Scheduled switches (popover, All chats) use the browser\'s control, not buttons of their own', () => {
    for (const f of ['src/chats/ChatsPopover.tsx', 'src/chats/AllChats.tsx']) {
      const t = readFileSync(path.join(root, f), 'utf8')
      expect(t, f).toMatch(/<Segmented label=\{tr\("usage\.show"\)\} value=\{tab\}/) // the label is the catalog message "Show"
    }
  })

  it('the thumb is one moving element: the browser\'s control has one thumb span, the twin one ::before, moved by transform and nothing else', () => {
    const tsx = readFileSync(path.join(browserSeg, 'Segmented.tsx'), 'utf8')
    expect([...tsx.matchAll(/acira-seg-thumb/g)]).toHaveLength(1)
    const thumb = /\.app :is\(\.ap-seg, \.boundary-seg, \.rl-tabs\)::before \{([^}]*)\}/.exec(edges)?.[1] ?? ''
    expect(thumb).toMatch(/transform:\s*translateX\(calc\(var\(--seg-i\) \* 100%\)\)/)
    expect(thumb).toMatch(/transition:\s*transform 100ms var\(--seg-ease\)/)
    // the buttons never carry the chosen look themselves (a class swap is a cut): no background, no shadow, a colour change only
    const buttons = /\.app :is\(\.ap-seg, \.boundary-seg, \.rl-tabs\) > button \{([^}]*)\}/.exec(edges)?.[1] ?? ''
    expect(buttons).toMatch(/background: none !important/)
    expect(buttons).toMatch(/box-shadow: none !important/)
    expect(buttons).toMatch(/transition: color 100ms/)
    // one thumb per group, so the rule list has exactly the groups the view draws
    expect(edges.match(/\)::before \{ content: ''; position: absolute; top: 2px/g)).toHaveLength(1)
  })

  it('the twin has the browser\'s duration and curve, the chosen label is primary ink and the others secondary, and reduced motion is instant', () => {
    const css = readFileSync(path.join(browserSeg, 'Segmented.css'), 'utf8')
    const browserMs = /transition:\s*transform\s*(\d+)ms/.exec(css)?.[1]
    expect(browserMs).toBe('100')
    expect(edges).toMatch(/--seg-ease: cubic-bezier\(\.445, \.05, \.55, \.95\)/)
    expect(css).toMatch(/--seg-ease: cubic-bezier\(\.445, \.05, \.55, \.95\)/)
    expect(edges).toMatch(/\) > button \{[^}]*color: var\(--text-2\)/)
    expect(edges).toMatch(/> button:is\(\[aria-checked="true"\][^{]*\{ color: var\(--text-1\); \}/)
    expect(edges).toMatch(/prefers-reduced-motion: reduce\) \{ \.app :is\(\.ap-seg, \.boundary-seg, \.rl-tabs\)::before, [^}]*transition: none/)
    expect(edges).toMatch(/\.app\[data-reduced-motion="true"\] :is\(\.ap-seg, \.boundary-seg, \.rl-tabs\)::before \{ transition: none; \}/)
  })

  it('the thumb is flat in both themes: the ink at 12% (the selected step) over a 6% track, no raised surface, no rim', () => {
    expect(edges).toMatch(/--seg-track: rgb\(var\(--sx-step, var\(--ink\)\) \/ \.06\)/)
    expect(edges).toMatch(/\.app\[data-theme="dark"\] \{ --seg-thumb: rgb\(var\(--sx-step, var\(--ink\)\) \/ \.12\); --seg-thumb-rim: 0 0 0 0 transparent;/)
    expect(edges).toMatch(/\.app \{ --seg-track: rgb\(var\(--sx-step, var\(--ink\)\) \/ \.06\); --seg-thumb: rgb\(var\(--sx-step, var\(--ink\)\) \/ \.12\); --seg-thumb-rim: 0 0 0 0 transparent;/)
    expect(edges).not.toMatch(/--seg-thumb: var\(--raised\)/)
    // no host paints its own thumb over the shared one
    const hosts = walk(path.join(root, 'src')).filter(f => f.endsWith('.css') && !f.endsWith('r101-edges.css')).filter(f => /--seg-thumb\s*:/.test(readFileSync(f, 'utf8'))).map(rel)
    expect(hosts.filter(h => !HOSTS[h])).toEqual([])
    expect(Object.keys(HOSTS).filter(h => !hosts.includes(h))).toEqual([])
  })

  it('what a switch swaps in arrives with the same motion (ap-swap) in the Chats menu and All chats', () => {
    expect(edges).toMatch(/\.app \.ap-swap \{ animation: ap-swap-in/)
    for (const f of ['src/chats/ChatsPopover.tsx', 'src/chats/AllChats.tsx']) expect(readFileSync(path.join(root, f), 'utf8'), f).toMatch(/className="ap-(?:chats|allchats)(?:-list|__list) ap-swap" key="scheduled"/)
  })
})
