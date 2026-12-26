// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 25 Dec 2026: words that stood on a line. The panel's list reset (`.ap-app :is(h1, …, ul, ol, …) { margin: 0; padding: 0 }`, ui/styles.css) is heavier than a rule of one class, so a list that
// asked for room beside its line got none and the line ran through the first letters (Settings › Schedules › History). What is read here is what a part GETS: every sheet of the panel is laid over
// the part as it stands (of the rules that match, the most specific wins, the later one on a tie), never the spelling of a rule.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ChatsButton } from '../chats/ChatsPopover'
import { ConnectorsSection } from '../features/connectors/ConnectorsSection'
import type { ConnectorView } from '../features/connectors/model'
import { SchedulesSection } from '../features/schedules/SchedulesSection'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'

// ---- the sheets, laid over a part ----
type Rule = { selector: string; weight: number; decls: [name: string, value: string][] }
const SRC = join(__dirname, '..')
const files = (dir: string, end: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'dev' ? [] : files(join(dir, e.name), end)) : e.name.endsWith(end) ? [join(dir, e.name)] : []))

/** Split at the top level only: not inside brackets or quotes. */
function split(text: string, at: string): string[] {
  const out: string[] = []
  let depth = 0, from = 0, quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) { if (c === quote) quote = ''; continue }
    if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && (at === ' ' ? /\s/.test(c) : c === at)) { out.push(text.slice(from, i).trim()); from = i + 1 }
  }
  return [...out, text.slice(from).trim()].filter(Boolean)
}
/** Specificity as one number; :is(), :not() and :has() count as their heaviest argument, :where() as nothing. */
function weightOf(selector: string): number {
  let s = selector.replace(/"[^"]*"|'[^']*'/g, ''), inner = 0
  for (let m = /:(is|not|has|where)\(/.exec(s); m; m = /:(is|not|has|where)\(/.exec(s)) {
    let depth = 1, end = m.index + m[0].length
    while (end < s.length && depth > 0) { const c = s[end++]; if (c === '(') depth++; else if (c === ')') depth-- }
    if (m[1] !== 'where') inner += Math.max(0, ...split(s.slice(m.index + m[0].length, end - 1), ',').map(weightOf))
    s = `${s.slice(0, m.index)} ${s.slice(end)}`
  }
  const take = (re: RegExp): number => { const n = (s.match(re) ?? []).length; s = s.replace(re, ' '); return n }
  const pseudoElements = take(/::[\w-]+(\([^)]*\))?/g), classes = take(/\[[^\]]*\]/g) + take(/\.[\w-]+/g), ids = take(/#[\w-]+/g), states = take(/:[\w-]+(\([^)]*\))?/g)
  return inner + ids * 1e6 + (classes + states) * 1e3 + pseudoElements + (s.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length
}
function rulesOf(css: string): Rule[] {
  const rules: Rule[] = []
  const read = (text: string): void => {
    for (let at = 0; ;) {
      const open = text.indexOf('{', at)
      if (open < 0) return
      let depth = 1, end = open + 1
      while (end < text.length && depth > 0) { const c = text[end++]; if (c === '{') depth++; else if (c === '}') depth-- }
      const head = text.slice(at, open).trim(), body = text.slice(open + 1, end - 1)
      at = end
      if (head.startsWith('@')) { if (/^@(supports|layer)\b/.test(head)) read(body); continue } // a narrow window, forced colors and the like do not hold here
      const decls = split(body, ';').map((d): [string, string] => { const c = d.indexOf(':'); return [d.slice(0, c).trim(), d.slice(c + 1).trim()] })
      for (const selector of split(head, ',')) rules.push({ selector, weight: weightOf(selector), decls })
    }
  }
  read(css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(import|charset|namespace)[^;{]*;/g, ''))
  return rules
}
// the base sheet first, as main.tsx loads it; the parts' own sheets after it
const RULES = files(SRC, '.css').sort((a, b) => Number(b.endsWith('ui/styles.css')) - Number(a.endsWith('ui/styles.css')) || a.localeCompare(b)).flatMap((f) => rulesOf(readFileSync(f, 'utf8')))

/** What the sheets give this part for `name`; `read` turns a declaration into the value it sets for that name, or undefined when it does not speak of it. */
function gets(el: Element, read: (name: string, value: string) => string | undefined): string | undefined {
  let best: string | undefined, rank = -1
  for (const rule of RULES) {
    let value: string | undefined
    for (const [n, v] of rule.decls) value = read(n, v.replace(/\s*!important$/, '')) ?? value
    if (value === undefined || rule.weight < rank) continue
    try { if (!el.matches(rule.selector)) continue } catch { continue } // a pseudo-element, or a selector the page cannot read: not this part
    best = value; rank = rule.weight
  }
  return best
}
const plain = (el: Element, name: string) => gets(el, (n, v) => (n === name ? v : undefined))
/** The room between a part's left edge and its words (left to right). */
const leftRoom = (el: Element): number => parseFloat(gets(el, (n, v) => {
  if (n === 'padding-left' || n === 'padding-inline-start') return v
  if (n === 'padding-inline') return split(v, ' ')[0]
  if (n === 'padding') { const p = split(v, ' '); return p[3] ?? p[1] ?? p[0] }
  return undefined
}) ?? '0')

/** Every class whose ::before is a one pixel line down its own side, and where that line stands. */
const LINES = new Map(RULES.flatMap((r): [string, number][] => {
  const own = /^\.([\w-]+)::before$/.exec(r.selector), d = new Map(r.decls)
  return own && d.get('position') === 'absolute' && d.get('width') === '1px' && d.has('left') ? [[own[1]!, parseFloat(d.get('left')!)]] : []
}))
/** The elements the panel's own source puts a class on. */
const SOURCE = files(SRC, '.tsx').filter((f) => !f.endsWith('.test.tsx')).map((f) => readFileSync(f, 'utf8')).join('\n')
const tagsOf = (cls: string): string[] => [...new Set([...SOURCE.matchAll(new RegExp(`<([a-z][a-z0-9]*)\\b[^<>]*?className=(?:"[^"]*|\\{[^}]*)\\b${cls}(?![\\w-])`, 'g'))].map((m) => m[1]!))]

const inPanel = (settings = false) => ({ wrapper: ({ children }: { children: React.ReactNode }) => <div id="root" className="app au style-acira"><div className="ap-app" data-surface={settings ? 'settings' : 'side'}>{children}</div></div> })

const SCHEDULE = { id: 's1', title: 'Morning summary', prompt: 'Summarize', rrule: 'FREQ=DAILY;BYHOUR=8;BYMINUTE=0', profileId: 'p', posture: 'ask_first', nextRunAt: Date.now() + 3_600_000, enabled: true, description: 'Every day at 08:00' }
let answers: Record<string, (p: any) => unknown>
beforeEach(() => {
  answers = {}
  setIpcForTests({ available: true, invoke: (async (name: string, p: unknown) => answers[name]?.(p) ?? { ok: true }) as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))

describe('words keep off the lines', () => {
  it('every part with a line down its side gives its words room beside it, on the element the panel draws it on', () => {
    const parts = [...LINES].flatMap(([cls, left]) => tagsOf(cls).map((tag) => ({ cls, tag, left })))
    expect(parts.map((p) => p.cls)).toEqual(expect.arrayContaining(['ap-sched__runs', 'ap-conn__toollist', 'ap-log__list', 'ap-mem__quote', 'ap-teach__box']))
    render(<>{parts.map((p) => { const Tag = p.tag as 'ul'; return <Tag key={p.cls + p.tag} className={p.cls} data-testid={`${p.tag}.${p.cls}`} /> })}</>, inPanel())
    const tooNear = parts.map((p) => ({ part: `${p.tag}.${p.cls}`, line: p.left, words: leftRoom(screen.getByTestId(`${p.tag}.${p.cls}`)) })).filter((p) => p.words < p.line + 6)
    expect(tooNear.map((p) => `${p.part}: line at ${p.line}, words at ${p.words}`)).toEqual([])
  })

  it('Settings › Schedules › History: the runs stand 18 px in from their line', async () => {
    const now = Date.now()
    answers['schedules.list'] = (p) => (p?.history
      ? { ok: true, history: [{ id: 'r1', runId: 'run1', chatId: 'c1', dueAt: now - 3_600_000, startedAt: now - 3_600_000, status: 'done', line: 'Finished in 42 s.' }] }
      : { ok: true, schedules: [SCHEDULE], missed: [], proposals: [], startAtLogin: false })
    render(<SchedulesSection />, inPanel(true))
    await screen.findByText('Morning summary')
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(leftRoom(await screen.findByRole('list', { name: 'Recent runs' }))).toBe(18)
  })

  it('Settings › Connectors: the tools of a connector stand 18 px in from their line', async () => {
    const connector = { id: 'c1', name: 'echo', transport: 'stdio', command: 'node', args: [], trustReads: false, enabled: true, createdAt: 1, state: 'running', commandLine: 'node', envNames: [], headerNames: [], confirmed: true, secretsInMemoryOnly: false,
      tools: [{ name: 'mcp__echo__say', toolName: 'say', description: 'Say it back', readOnlyHint: true, enabled: true }] } as unknown as ConnectorView
    answers['connectors.list'] = () => ({ ok: true, connectors: [connector] })
    const { container } = render(<ConnectorsSection />, inPanel(true))
    await screen.findAllByText('echo')
    fireEvent.click(container.querySelector('.ap-conn__tools')!)
    expect(leftRoom(container.querySelector('.ap-conn__toollist')!)).toBe(18)
  })
})

describe('lists that are steps or a count', () => {
  /** The numbered lists, each in the frame it stands in; `on` is the part of a step that carries its number. */
  const NUMBERED: { list: string; frame?: string; step?: string; on?: string }[] = [
    { list: 'ap-import__steps' }, { list: 'ap-int__steps' }, { list: 'ap-bw__steps' },
    { list: 'ap-approval__group-list', frame: 'ac ac-well' }, { list: 'ap-teach__steps', frame: 'ac', step: 'ap-teach__step', on: 'ap-teach__steprow' },
  ]
  /** What the sheets give the ::before of a part. */
  const before = (el: Element, name: string): string | undefined => RULES
    .filter((r) => { try { return r.selector.endsWith('::before') && el.matches(r.selector.slice(0, -8) || '*') } catch { return false } })
    .sort((x, y) => x.weight - y.weight).flatMap((r) => r.decls.filter(([n]) => n === name)).at(-1)?.[1]

  it.each(NUMBERED)('$list says 1, 2, 3: the numbers start on the edge, the words of every line stand on one edge clear of a 10', ({ list, frame, step, on }) => {
    expect(tagsOf(list)).toEqual(['ol'])
    const { container } = render(<div className={frame}><ol className={list}><li className={step}>{on ? <div className={on}>Open the page</div> : 'Open the page'}</li></ol></div>, inPanel(true))
    const ol = container.querySelector('ol')!, li = container.querySelector('li')!, sign = on ? container.querySelector(`.${on}`)! : li
    // it counts, and from 1 in every list
    const name = plain(ol, 'counter-reset')
    expect(name).toBeTruthy()
    expect(plain(li, 'counter-increment')).toBe(name)
    expect(before(sign, 'content')).toBe(`counter(${name})`)
    expect(before(sign, 'font-variant-numeric')).toBe('tabular-nums')
    // out of the words' way (a second line stands under the first word), on the side the language starts from
    expect(before(sign, 'position')).toBe('absolute')
    expect(plain(sign, 'position')).toBe('relative')
    const words = leftRoom(ol) + leftRoom(li)
    expect(words - (on ? 0 : leftRoom(li)) + parseFloat(before(sign, 'inset-inline-start')!)).toBe(0)
    // no room tied to the left hand, which would stand on the wrong side in a right to left language
    for (const el of [ol, li]) for (const kind of ['padding', 'margin']) {
      const left = gets(el, (n, v) => { const p = split(v, ' '); return n === `${kind}-left` ? v : n === kind ? p[3] ?? p[1] ?? p[0] : undefined })
      expect([kind, parseFloat(left ?? '0')]).toEqual([kind, 0])
    }
    // two figures of 13 px take 16.5; the list's own numbers stay away, or they stood there twice
    expect(words).toBeGreaterThanOrEqual(20)
    expect(plain(ol, 'list-style')).toBe('none')
  })
})

describe('air over and under a list of steps', () => {
  /** The room over and under a part. */
  const airOf = (el: Element): number[] => (['top', 'bottom'] as const).map((side, i) => parseFloat(gets(el, (n, v) => {
    if (n === `margin-${side}` || n === `margin-block-${i ? 'end' : 'start'}`) return v
    if (n === 'margin-block') { const p = split(v, ' '); return p[i] ?? p[0] }
    if (n === 'margin') { const p = split(v, ' '); return i ? p[2] ?? p[0] : p[0] }
    return undefined
  }) ?? '0'))

  it('Settings › Import: the steps stand 6 px under "Copy address", and the grey note 6 px under the last step', () => {
    render(<ol className="ap-import__steps" data-testid="steps"><li>Open the page</li></ol>, inPanel(true))
    expect(airOf(screen.getByTestId('steps'))).toEqual([6, 6])
  })
})

describe('New schedule in the Chats list', () => {
  it('"What to do each time" is the same box as the name above it, at rest, under the pointer and in use', async () => {
    answers['schedules.list'] = () => ({ ok: true, schedules: [SCHEDULE], missed: [], proposals: [], startAtLogin: false })
    appStore.set((s) => ({ ...s, surface: 'side', chatId: 'chat-1', view: 'chat', prefs: {}, chats: [] }))
    render(<ChatsButton />, inPanel())
    fireEvent.click(screen.getByRole('button', { name: /Your chats/ }))
    fireEvent.click(await screen.findByRole('radio', { name: 'Scheduled' }))
    fireEvent.click(within(await screen.findByTestId('scheduled-list')).getByTestId('scheduled-new'))
    const form = await screen.findByTestId('schedule-form')
    const field = form.querySelector('input')!, words = form.querySelector('textarea')!
    for (const name of ['box-sizing', 'width', 'padding', 'border', 'border-radius', 'outline', 'background', 'color', 'font']) expect([name, plain(words, name)]).toEqual([name, plain(field, name)])
    // it is a box of the house at all, and the drag at its corner cannot push it out of the list
    expect(plain(words, 'background')).toBe('rgb(var(--ink) / .07)')
    expect(plain(words, 'resize')).toBe('vertical')
    // under the pointer, in use, and with nothing typed: the same again
    const inState = (el: Element, state: string, name: string): string | undefined => RULES
      .filter((r) => { try { return r.selector.endsWith(state) && el.matches(r.selector.slice(0, -state.length) || '*') } catch { return false } })
      .sort((x, y) => x.weight - y.weight).flatMap((r) => r.decls.filter(([n]) => n === name)).at(-1)?.[1]
    for (const [state, name] of [[':hover', 'background'], [':focus-visible', 'box-shadow'], ['::placeholder', 'opacity']] as const) {
      expect([state, inState(field, state, name)]).not.toEqual([state, undefined])
      expect([state, inState(words, state, name)]).toEqual([state, inState(field, state, name)])
    }
  })
})
