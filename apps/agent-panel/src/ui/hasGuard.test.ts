// SPDX-License-Identifier: AGPL-3.0-only
// Build 37: no :has() on a HIGH ancestor of the chat that styles something below it.
// MEASURED (try 36, a 40-message chat, one streamed answer of 735 tokens): twelve such rules (html, .ap-app, .ap-main, .ap-chat) made Chromium restyle the whole document, about 12 ms for
// 1150 elements, on nearly every change inside the chat: 262 whole-document style recalculations and 3061 ms of style work, against 1 and 198 ms with the same states as plain attributes
// (ui/stateFlags.ts). It was also the long task when Run is pressed. A :has() that only styles the element it sits on is fine (that element alone is restyled); so is one lower in the tree
// (a field, a step, the composer), whose subtree is small.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const HIGH = /^(?:html|:root|body|#root|\.app|\.ap-app|\.ap-main|\.ap-chat|\.ap-chat__body|\.ap-chat__window|\.ap-messages|\.ap-messages-wrap|\.ap-turn)(?![\w-])/
const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = path.join(dir, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.css') ? [p] : [] })
const sheets = [...walk(path.resolve(__dirname, '..')), ...walk(path.resolve(__dirname, '../../../../src/features/agent-ui'))]

/** Every `:has(` of a selector: the compound it sits on, and whether the selector goes on after that compound (so it styles something else than the element with the :has()). */
function hasUses(selector: string): Array<{ compound: string; below: boolean }> {
  const out: Array<{ compound: string; below: boolean }> = []
  // the compounds of the selector at the top level (combinators inside brackets do not count)
  let depth = 0, start = 0
  const compounds: Array<[number, number]> = []
  for (let i = 0; i <= selector.length; i++) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0 && (i === selector.length || ch === ' ' || ch === '>' || ch === '+' || ch === '~')) { if (i > start) compounds.push([start, i]); start = i + 1 }
  }
  compounds.forEach(([a, b], k) => { const c = selector.slice(a, b); if (c.includes(':has(')) out.push({ compound: c.slice(0, c.indexOf(':has(')).replace(/:not\($/, ''), below: k < compounds.length - 1 }) })
  return out
}

describe('build 37: no :has() on a high ancestor of the chat that styles something below it', () => {
  it('reads the selectors as meant', () => {
    expect(hasUses(".ap-app:has(.ap-header [aria-expanded='true']) .ap-chat__body")).toEqual([{ compound: '.ap-app', below: true }])
    expect(hasUses('.ap-chat__body:has(> .ap-messages-wrap)')).toEqual([{ compound: '.ap-chat__body', below: false }])
    expect(hasUses('html[data-ground][data-surface="side"]:not(:has(.app.opaque-glass)) body::after')).toEqual([{ compound: 'html[data-ground][data-surface="side"]', below: true }])
    expect(hasUses('.ap-field:has(> select) > span')).toEqual([{ compound: '.ap-field', below: true }])
  })
  it('none in the panel\'s sheets or the shared agent sheets', () => {
    const found: string[] = []
    for (const file of sheets) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const m of css.matchAll(/([^{}]+)\{/g)) {
        if (!m[1]!.includes(':has(') || m[1]!.trim().startsWith('@')) continue
        let depth = 0, cur = ''
        const parts: string[] = []
        for (const ch of m[1]!) { if (ch === '(' || ch === '[') depth++; else if (ch === ')' || ch === ']') depth--; if (ch === ',' && depth === 0) { parts.push(cur); cur = '' } else cur += ch }
        parts.push(cur)
        for (const sel of parts.map(s => s.replace(/\s+/g, ' ').trim())) for (const use of hasUses(sel)) if (use.below && HIGH.test(use.compound)) found.push(`${path.relative(path.resolve(__dirname, '..'), file)}: ${sel}`)
      }
    }
    expect(found, 'set the state as an attribute on that ancestor from the part that owns it (ui/stateFlags.ts) and select on the attribute').toEqual([])
  })
  it('the states are set by the parts that own them', () => {
    const read = (f: string) => readFileSync(path.resolve(__dirname, '..', f), 'utf8')
    // what opens from the top line: ONE writer, ui/stepBack.ts (headFlags on .ap-app), told by useHeadMenu where a menu opens
    expect(read('app/App.tsx')).toContain('<div ref={headFlags} className="ap-app"')
    expect(read('ui/stepBack.ts')).toContain("app.toggleAttribute('data-head-open', list !== '' || menu > 0)")
    expect(read('ui/stepBack.ts')).toContain("app.setAttribute('data-chats-open', list)")
    expect(read('chats/ChatsPopover.tsx')).toContain("useHeadMenu(empty ? 'chats-none' : 'chats', open)")
    for (const f of ['app/App.tsx', 'chats/ChatsPopover.tsx', 'chat/Dock.tsx', 'chat/PayStage.tsx']) expect(read(f), `${f} writes none of the top line's attributes itself`).not.toMatch(/data-head-open|data-chats-open/)
    expect(read('app/App.tsx')).toContain("useFlagOn(root, '.ap-app', 'data-replay', true)")
    expect(read('chat/Dock.tsx')).toContain("useFlagOn(dockEl, '.ap-chat', 'data-dock-over', over || held)")
    expect(read('chat/Dock.tsx')).toContain("useFlagOn(dockEl, '.ap-chat', 'data-asking', askShown)")
    expect(read('chat/Dock.tsx')).toContain("className={askShown ? 'ap-slot ap-ask' : 'ap-slot'}") // the same fact as the class the old :has() read
    expect(read('chat/PayStage.tsx')).toContain("useFlagOn(stage, '.ap-chat', 'data-stage', src ? (soft ? 'on' : true) : leaving ? true : false)")
    expect(read('ui/tokens.ts')).toContain("document.documentElement.toggleAttribute('data-opaque-glass', Boolean(settings.reducedTransparency))")
  })
})
