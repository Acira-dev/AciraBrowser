// SPDX-License-Identifier: AGPL-3.0-only
// Rich-text editors (src/cdp/input/editors.ts): classification of every editor family from the page-side facts, line-wise comparison, and the writer
// against a fake CDP session that behaves like different editors (break styles that work or are dropped, paste-blocking, lagging DOM, Enter-to-send).
// The real thing in real Chromium is .scratch/builders/V/editors-harness.cjs over the fixture server's /editors pages.
import { describe, expect, test } from 'vitest'
import {
  classifyEditor,
  CLEARED_NOTE,
  CLEARED_PARTLY_NOTE,
  EDITOR_PAGE_FNS,
  sentSign,
  editorLines,
  editorTextMatches,
  GDOCS_NOTE,
  writeEditorText,
  type EditorInfo,
  type RawEditorFacts,
} from '../../src/cdp/input/editors'
import { AbortedError } from '../../src/cdp/errors'

const facts = (over: Partial<RawEditorFacts> = {}): RawEditorFacts => ({
  tag: 'div',
  type: '',
  kind: 'contenteditable',
  designMode: false,
  hostname: 'example.test',
  role: 'textbox',
  ariaLabel: '',
  id: '',
  cls: '',
  attrs: [],
  ancestors: [],
  expando: { pm: false, quill: false, lexical: false, ck: false, cm: false },
  docsCanvas: false,
  inTextEventTarget: false,
  ...over,
})

describe('classifyEditor', () => {
  const cases: Array<[string, Partial<RawEditorFacts>, string, 'text' | 'shift-enter', Partial<EditorInfo>?]> = [
    ['gmail by its g_editable attribute', { attrs: ['g_editable'], cls: 'Am Al editable LW-avf' }, 'gmail', 'text'],
    ['gmail by host name alone', { hostname: 'mail.google.com', role: 'textbox' }, 'gmail', 'text'],
    ['outlook by the UniqueMessageBody id', { id: 'UniqueMessageBody_1' }, 'outlook', 'text'],
    ['outlook by host name', { hostname: 'outlook.office.com', role: 'textbox' }, 'outlook', 'text'],
    ['slack by its message_input ancestor', { cls: 'ql-editor', ancestors: [{ tag: 'div', cls: 'ql-container', role: '', qa: '' }, { tag: 'div', cls: 'c-texty_input', role: '', qa: 'message_input' }] }, 'slack', 'shift-enter'],
    ['notion leaf', { attrs: ['data-content-editable-leaf'] }, 'notion', 'shift-enter', { scope: 'root' }],
    ['notion by class', { cls: 'notion-page-content' }, 'notion', 'shift-enter', { scope: 'root' }],
    ['slate', { attrs: ['data-slate-editor'] }, 'slate', 'shift-enter'],
    ['lexical by attribute', { attrs: ['data-lexical-editor'] }, 'lexical', 'shift-enter'],
    ['lexical by expando', { expando: { pm: false, quill: false, lexical: true, ck: false, cm: false } }, 'lexical', 'shift-enter'],
    ['draft', { cls: 'public-DraftEditor-content' }, 'draft', 'shift-enter'],
    ['draft by its root ancestor', { ancestors: [{ tag: 'div', cls: 'DraftEditor-editorContainer', role: '', qa: '' }] }, 'draft', 'shift-enter'],
    ['tiptap (before prosemirror)', { cls: 'tiptap ProseMirror' }, 'tiptap', 'shift-enter'],
    ['prosemirror by class', { cls: 'ProseMirror' }, 'prosemirror', 'shift-enter'],
    ['prosemirror by pmViewDesc', { expando: { pm: true, quill: false, lexical: false, ck: false, cm: false } }, 'prosemirror', 'shift-enter'],
    ['quill', { cls: 'ql-editor' }, 'quill', 'shift-enter'],
    ['quill by expando on the container', { expando: { pm: false, quill: true, lexical: false, ck: false, cm: false } }, 'quill', 'shift-enter'],
    ['ckeditor 5', { cls: 'ck ck-content ck-editor__editable ck-editor__editable_inline' }, 'ckeditor', 'shift-enter'],
    ['ckeditor 4', { cls: 'cke_editable cke_editable_themed' }, 'ckeditor', 'shift-enter'],
    ['codemirror 6', { cls: 'cm-content' }, 'codemirror', 'text'],
    ['designMode frame (TinyMCE-like)', { designMode: true, tag: 'body', role: '' }, 'designmode', 'text'],
    ['a plain contenteditable', { cls: 'my-box' }, 'contenteditable', 'text'],
  ]
  for (const [name, over, family, breaks, extra] of cases) {
    test(name, () => {
      const info = classifyEditor(facts(over))!
      expect(info.family).toBe(family)
      expect(info.breaks).toBe(breaks)
      expect(info.kind).toBe('contenteditable')
      expect(info.fast).toBe(true)
      expect(info.verifiable).toBe(true)
      expect(info.scope).toBe(extra?.scope ?? 'host')
    })
  }

  test('Slack beats Quill (a Slack composer is a Quill editor) and Notion beats everything built on contenteditable', () => {
    expect(classifyEditor(facts({ cls: 'ql-editor ProseMirror', ancestors: [{ tag: 'div', cls: '', role: '', qa: 'message_input' }] }))!.family).toBe('slack')
    expect(classifyEditor(facts({ cls: 'ProseMirror', attrs: ['data-content-editable-leaf'] }))!.family).toBe('notion')
  })

  test('Google Docs: the text-event frame or the kix canvas, never fast, never verifiable, with a plain note', () => {
    for (const over of [{ inTextEventTarget: true }, { docsCanvas: true }, { hostname: 'docs.google.com', cls: 'kix-x' }]) {
      const info = classifyEditor(facts(over))!
      expect(info).toMatchObject({ family: 'gdocs', fast: false, verifiable: false, breaks: 'shift-enter', note: GDOCS_NOTE })
    }
    expect(GDOCS_NOTE).toMatch(/canvas/)
    expect(GDOCS_NOTE).toMatch(/unverified/)
  })

  test('form controls: <input> is never a rich-text editor (not fast), <textarea> is, and anything else is not a text-entry element', () => {
    expect(classifyEditor(facts({ kind: 'input', tag: 'input' }))).toMatchObject({ family: 'input', kind: 'input', fast: false })
    expect(classifyEditor(facts({ kind: 'textarea', tag: 'textarea' }))).toMatchObject({ family: 'textarea', kind: 'textarea', fast: true, breaks: 'text', verifiable: true })
    expect(classifyEditor(facts({ kind: 'other' }))).toBeUndefined()
  })
})

describe('editorLines / editorTextMatches', () => {
  test('zero-width characters, NBSP, blank lines and runs of spaces do not count; content and line breaks do', () => {
    expect(editorLines('a​\n\n\nb  c\r\n﻿\nd  e ')).toEqual(['a', 'b c', 'd e'])
    expect(editorTextMatches('Hello\n\nWorld\n', 'Hello\nWorld')).toBe(true)
    expect(editorTextMatches('Hello World', 'Hello\nWorld')).toBe(false) // the break was lost
    expect(editorTextMatches('Hello\nWorld\nextra', 'Hello\nWorld')).toBe(false)
    expect(editorTextMatches('Hello\nWorld', 'Hello\nWorlds')).toBe(false)
  })
  test('root scope: the expected lines must appear in order, contiguous, inside a bigger page (block editors keep other blocks)', () => {
    expect(editorTextMatches('title\nA\nB\nrest', 'A\nB', 'root')).toBe(true)
    expect(editorTextMatches('title\nA\nx\nB', 'A\nB', 'root')).toBe(false)
    expect(editorTextMatches('', '', 'root')).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// A fake CDP session that behaves like an editor.
// ---------------------------------------------------------------------------------------------------------------------------------
interface Behaviour {
  /** What Input.insertText("\n") does: a paragraph break, nothing (dropped), or a literal newline the editor flattens to a space. */
  textBreak?: 'ok' | 'dropped' | 'literal'
  /** Shift+Enter inserts a line break. */
  shiftEnter?: 'ok' | 'ignored'
  /** A bulk Input.insertText of more than one character is refused (paste-blocking); per-key characters are accepted. */
  blockBulk?: boolean
  /** Bare Enter sends: the editor empties. (Nothing in the writer may ever do this.) */
  enterSends?: boolean
  /** The DOM shows the old text for this many reads after a write (Lexical / Draft commit on a later tick). */
  lag?: number
  /** Select-all + Backspace does not clear (a stubborn editor): clearField (Ctrl+A) works instead. */
  firstClearFails?: boolean
  initial?: string
  /** The Nth line break entered (text or Shift+Enter) SENDS: the box empties and a send is counted. */
  clearOnBreak?: number
  /** The first text that goes in SENDS right away (the box empties). */
  clearOnInsert?: boolean
}

function fakePage(b: Behaviour = {}) {
  const log: string[] = []
  const sent = { enters: 0, sends: 0 }
  let lines = (b.initial ?? '').split('\n').filter((l, i, a) => !(a.length === 1 && l === ''))
  let current = lines.length ? lines : ['']
  let selection: 'all' | 'end' | 'none' = 'none'
  let lagLeft = 0
  let shown: string | null = null
  const write = () => {
    lagLeft = b.lag ?? 0
  }
  const text = () => current.join('\n')
  const readValue = () => {
    if (lagLeft > 0) {
      lagLeft--
      return shown ?? ''
    }
    return text()
  }
  const addText = (t: string) => {
    if (selection === 'all') {
      current = ['']
      selection = 'end'
    }
    current[current.length - 1] += t
  }
  let breaksSeen = 0
  let insertSent = false
  const newLine = () => {
    breaksSeen++
    if (b.clearOnBreak && breaksSeen === b.clearOnBreak) {
      sent.sends++
      current = ['']
      selection = 'end'
      return
    }
    if (selection === 'all') {
      current = ['']
      selection = 'end'
    }
    current.push('')
  }
  const calls = { gate: 0 }
  const session: any = {
    DOM: { resolveNode: async () => ({ object: { objectId: 'obj' } }) },
    Runtime: {
      callFunctionOn: async ({ functionDeclaration, arguments: args }: any) => {
        if (functionDeclaration === EDITOR_PAGE_FNS.SELECT_ALL_FN) {
          log.push('selectAll')
          selection = 'all'
          return { result: { value: true } }
        }
        if (functionDeclaration === EDITOR_PAGE_FNS.CARET_END_FN) {
          log.push('caretEnd')
          selection = 'end'
          return { result: { value: true } }
        }
        if (functionDeclaration === EDITOR_PAGE_FNS.READ_TEXT_FN) {
          log.push('read:' + (args?.[0]?.value ?? ''))
          shown = text()
          return { result: { value: readValue() } }
        }
        throw new Error('unexpected page function')
      },
    },
    Input: {
      insertText: async ({ text: t }: { text: string }) => {
        log.push(t === '\n' ? 'insert:\\n' : `insert:${t.length > 12 ? t.slice(0, 12) + '...' : t}`)
        if (t === '\n') {
          if (b.textBreak === 'dropped') return write()
          if (b.textBreak === 'literal') addText(' ')
          else newLine()
          return write()
        }
        if (b.blockBulk && t.length > 1) return write()
        addText(t)
        if (b.clearOnInsert && !insertSent) {
          insertSent = true
          sent.sends++
          current = ['']
          selection = 'end'
        }
        write()
      },
      dispatchKeyEvent: async (e: any) => {
        log.push(`key:${e.type}:${e.key}${e.modifiers ? '+' + e.modifiers : ''}`)
        if (e.type === 'keyDown' && e.key === 'Enter') {
          if (e.modifiers & 8) {
            if (b.shiftEnter !== 'ignored') newLine()
          } else {
            sent.enters++
            if (b.enterSends) {
              sent.sends++
              current = ['']
            }
          }
          return write()
        }
        if (e.type === 'keyDown' && e.key === 'Backspace') {
          if (selection === 'all' && !b.firstClearFails) {
            current = ['']
            selection = 'end'
          }
          return write()
        }
        if (e.type === 'keyDown' && e.key === 'a' && (e.commands || []).includes('selectAll')) {
          selection = 'all'
          b = { ...b, firstClearFails: false }
          return
        }
        if (e.type === 'char' && e.text) {
          addText(e.text)
          write()
        }
      },
    },
  }
  return { session, log, sent, calls, text: () => text(), lines: () => [...current] }
}

const info = (family: Parameters<typeof classifyEditor>[0] extends never ? never : string, over: Partial<RawEditorFacts> = {}): EditorInfo => classifyEditor(facts(over))!
const gmail = () => info('gmail', { attrs: ['g_editable'] })
const slate = () => info('slate', { attrs: ['data-slate-editor'] })

const run = (page: ReturnType<typeof fakePage>, editor: EditorInfo, text: string, replace = true, gate?: (k?: 'write' | 'check') => void) =>
  writeEditorText({ session: page.session, keys: page.session, backendNodeId: 1, editor, text, replace, gate })

const dispatches = (log: string[]) => log.filter((l) => l.startsWith('insert:') || l.startsWith('key:'))

describe('writeEditorText', () => {
  test('one insertText per paragraph, breaks as text, no key event at all, verified (Gmail-like)', async () => {
    const page = fakePage({ initial: 'old\nold two' })
    const out = await run(page, gmail(), 'Para one\nPara two\nPara three')
    expect(out).toMatchObject({ verified: true, method: 'insertText', editor: 'gmail', editorLabel: 'Gmail compose box' })
    expect(page.lines()).toEqual(['Para one', 'Para two', 'Para three'])
    const sendLog = dispatches(page.log)
    // the clear is the only key traffic (a trusted Backspace); the text is 3 paragraphs + 2 breaks
    expect(sendLog.filter((l) => l.startsWith('insert:'))).toEqual(['insert:Para one', 'insert:\\n', 'insert:Para two', 'insert:\\n', 'insert:Para three'])
    expect(sendLog.filter((l) => l.startsWith('key:') && !l.includes('Backspace'))).toEqual([])
    expect(page.sent.enters).toBe(0)
  })

  test('2,000 characters in ten paragraphs cost 19 insertText calls, not thousands of key events', async () => {
    const page = fakePage({ initial: 'x' })
    const long = Array.from({ length: 10 }, (_, i) => `P${i} ` + 'lorem ipsum '.repeat(16)).join('\n')
    const out = await run(page, gmail(), long)
    expect(out.verified).toBe(true)
    expect(dispatches(page.log).filter((l) => l.startsWith('insert:'))).toHaveLength(19)
    expect(dispatches(page.log).length).toBeLessThan(30)
  })

  test('a shift-enter family (Slate) gets Shift+Enter between paragraphs: never a bare Enter', async () => {
    const page = fakePage()
    const out = await run(page, slate(), 'a\nb\nc')
    expect(out).toMatchObject({ verified: true, method: 'insertText+shift-enter', editor: 'slate' })
    expect(page.lines()).toEqual(['a', 'b', 'c'])
    expect(page.sent.enters).toBe(0)
    expect(page.log.filter((l) => l.startsWith('key:keyDown:Enter'))).toEqual(['key:keyDown:Enter+8', 'key:keyDown:Enter+8'])
  })

  test('a dropped "\\n" is caught by the verification: clear, retry with Shift+Enter, verified', async () => {
    const page = fakePage({ textBreak: 'dropped' })
    const out = await run(page, gmail(), 'one\ntwo')
    expect(out).toMatchObject({ verified: true, method: 'insertText+shift-enter' })
    expect(page.lines()).toEqual(['one', 'two'])
    expect(page.sent.enters).toBe(0)
  })

  test('a "\\n" the editor flattens to a space: same recovery', async () => {
    const page = fakePage({ textBreak: 'literal' })
    const out = await run(page, gmail(), 'one\ntwo')
    expect(out).toMatchObject({ verified: true, method: 'insertText+shift-enter' })
    expect(page.lines()).toEqual(['one', 'two'])
  })

  test('a box that stays empty after the text went in (a paste-blocking editor, or a composer that sent it) is NOT retried and NOT ok: cleared, with the plain note', async () => {
    const page = fakePage({ blockBulk: true })
    const out = await run(page, gmail(), 'ab\ncd')
    expect(out).toMatchObject({ verified: false, cleared: true, note: CLEARED_NOTE })
    // one attempt: the first paragraph, the first break, the check, and nothing after it (no second clear, no key typing)
    expect(dispatches(page.log)).toEqual(['insert:ab', 'insert:\\n'])
    expect(page.log.filter((l) => l === 'selectAll')).toHaveLength(0)
    expect(page.sent.enters).toBe(0)
    // a single paragraph (no break to check at): the read-back after typing is what tells
    const single = fakePage({ blockBulk: true })
    const out2 = await run(single, gmail(), 'only one line that cannot go in')
    expect(out2).toMatchObject({ verified: false, cleared: true, note: CLEARED_NOTE })
    expect(dispatches(single.log)).toEqual(['insert:only one lin...'])
  })

  test('a composer that SENDS on the first line break (Shift+Enter or text) is stopped after ONE send, never retried, delivery left unknown', async () => {
    for (const [name, editor, behaviour] of [
      ['shift-enter family', slate(), { clearOnBreak: 1 }],
      ['text-break family', gmail(), { clearOnBreak: 1 }],
    ] as const) {
      const page = fakePage(behaviour)
      const out = await run(page, editor, 'one\ntwo\nthree\nfour')
      expect(out, name).toMatchObject({ verified: false, cleared: true, note: CLEARED_NOTE })
      expect(page.sent.sends, name).toBe(1)
      expect(page.sent.enters, name).toBe(0)
      expect(page.text(), name).toBe('') // nothing was typed on top of the emptied box
      expect(dispatches(page.log).filter((l) => l.startsWith('insert:') && l !== 'insert:\\n'), name).toEqual(['insert:one']) // the later paragraphs were never typed
    }
  })

  test('a composer that sends on a LATER break leaves only the tail: partial, cleared, not retried (a retry would send again)', async () => {
    const page = fakePage({ clearOnBreak: 2, initial: 'old' })
    const out = await run(page, gmail(), 'one\ntwo\nthree')
    expect(out).toMatchObject({ verified: false, cleared: true, note: CLEARED_PARTLY_NOTE })
    expect(page.sent.sends).toBe(1)
    expect(page.lines()).toEqual(['three'])
    expect(page.log.filter((l) => l === 'selectAll')).toHaveLength(1) // only the initial clear: no second attempt
  })

  test('a composer that sends right after the text goes in: the read-back is empty, so cleared (one paragraph: no break to check at)', async () => {
    const page = fakePage({ clearOnInsert: true })
    const out = await run(page, gmail(), 'hello there')
    expect(out).toMatchObject({ verified: false, cleared: true, note: CLEARED_NOTE })
    expect(page.sent.sends).toBe(1)
    const multi = fakePage({ clearOnInsert: true })
    const out2 = await run(multi, gmail(), 'hello\nthere')
    expect(out2).toMatchObject({ verified: false, cleared: true })
    expect(multi.sent.sends).toBe(1)
  })

  test('append that empties the box is cleared too; an append that merely fails to match is not', async () => {
    const sendsOnInsert = fakePage({ initial: 'draft', clearOnInsert: true })
    const out = await run(sendsOnInsert, gmail(), ' more', false)
    expect(out).toMatchObject({ verified: false, cleared: true })
    const dropped = fakePage({ initial: 'keep', textBreak: 'dropped' })
    const out2 = await run(dropped, gmail(), ' a\nb', false)
    expect(out2.verified).toBe(false)
    expect(out2.cleared).toBeUndefined()
  })

  test('sentSign: empty, only-the-tail, and neither', () => {
    expect(sentSign('', 'a\nb')).toBe('empty')
    expect(sentSign('\n\n', 'a\nb')).toBe('empty')
    expect(sentSign('b', 'a\nb')).toBe('partial')
    expect(sentSign('c\nd', 'a\nb\nc\nd')).toBe('partial')
    expect(sentSign('a', 'a\nb')).toBeUndefined() // the head is there: not sent, just cut
    expect(sentSign('x', 'a\nb')).toBeUndefined()
    expect(sentSign('a b', 'a\nb')).toBeUndefined()
    expect(sentSign('', '')).toBeUndefined()
    expect(sentSign('', 'a', 'root')).toBe('empty')
    expect(sentSign('page\nb', 'a\nb', 'root')).toBeUndefined() // a block editor read at its root: other blocks are there
  })

  test('when nothing works but the box keeps SOME text, the result says unverified with plain words, and never claims success', async () => {
    const page = fakePage({ shiftEnter: 'ignored', textBreak: 'dropped' })
    const out = await run(page, gmail(), 'ab\ncd')
    expect(out.verified).toBe(false)
    expect(out.cleared).toBeUndefined()
    expect(out.note).toMatch(/did not keep the text as typed/)
    expect(page.sent.enters).toBe(0)
  })

  test('an editor that lags (the DOM shows the old text for a few reads) is polled, not retried', async () => {
    const page = fakePage({ lag: 2, initial: 'old' })
    const out = await run(page, gmail(), 'one\ntwo')
    expect(out).toMatchObject({ verified: true, method: 'insertText' })
    expect(page.log.filter((l) => l.startsWith('selectAll'))).toHaveLength(1) // cleared once: no second attempt
  })

  test('a stubborn editor that ignores select-all + Backspace is cleared with Ctrl+A + Backspace', async () => {
    const page = fakePage({ initial: 'old text', firstClearFails: true })
    const out = await run(page, gmail(), 'fresh')
    expect(out.verified).toBe(true)
    expect(page.lines()).toEqual(['fresh'])
  })

  test('append continues the last line, adds new ones, and verifies old + new; no clear', async () => {
    const page = fakePage({ initial: 'line one\nline two' })
    const out = await run(page, gmail(), ' tail\nnext', false)
    expect(out.verified).toBe(true)
    expect(page.lines()).toEqual(['line one', 'line two tail', 'next'])
    expect(page.log).not.toContain('selectAll')
    expect(page.log).toContain('caretEnd')
  })

  test('append that fails is NOT retried (the old content must not be destroyed): unverified, no clear', async () => {
    const page = fakePage({ initial: 'keep me', textBreak: 'dropped' })
    const out = await run(page, gmail(), ' x\ny', false)
    expect(out.verified).toBe(false)
    expect(page.log).not.toContain('selectAll')
    expect(page.text()).toContain('keep me')
  })

  test('Google Docs: typed key by key (breaks Shift+Enter), reported unverified with the canvas note, no read-back', async () => {
    const page = fakePage()
    const docs = classifyEditor(facts({ inTextEventTarget: true }))!
    const out = await run(page, docs, 'first\nsecond')
    expect(out).toMatchObject({ verified: false, method: 'keys', editor: 'gdocs', note: GDOCS_NOTE })
    expect(page.lines()).toEqual(['first', 'second'])
    expect(page.sent.enters).toBe(0)
    expect(page.log.some((l) => l.startsWith('read:'))).toBe(false)
  })

  test('a composer that sends on Enter is safe: nothing the writer does is an Enter key', async () => {
    const page = fakePage({ enterSends: true, textBreak: 'dropped', shiftEnter: 'ignored', blockBulk: true })
    await run(page, gmail(), 'a\nb\nc')
    expect(page.sent.enters).toBe(0)
    expect(page.sent.sends).toBe(0)
  })

  test('Windows line endings and a lone CR are line breaks too', async () => {
    const page = fakePage()
    const out = await run(page, gmail(), 'a\r\nb\rc')
    expect(out.verified).toBe(true)
    expect(page.lines()).toEqual(['a', 'b', 'c'])
  })

  test('the write gate is asked before every write, and Stop (gate throws) ends the typing at once', async () => {
    const page = fakePage()
    let asked = 0
    await run(page, gmail(), 'a\nb\nc', true, () => {
      asked++
    })
    expect(asked).toBeGreaterThanOrEqual(dispatches(page.log).length - 2)
    const stopped = fakePage()
    let n = 0
    await expect(
      run(stopped, gmail(), 'a\nb\nc\nd\ne', true, () => {
        if (++n > 4) throw new AbortedError()
      }),
    ).rejects.toBeInstanceOf(AbortedError)
    expect(dispatches(stopped.log).length).toBeLessThan(6)
  })

  test('the outcome never carries more than counts and the editor name (no raw typed text beyond the verified lines)', async () => {
    const page = fakePage()
    const out = await run(page, gmail(), 'one\ntwo')
    expect(Object.keys(out).sort()).toEqual(['actual', 'actualLength', 'editor', 'editorLabel', 'expectedLength', 'method', 'verified'])
    expect(out.expectedLength).toBe('one\ntwo'.length)
  })
})
