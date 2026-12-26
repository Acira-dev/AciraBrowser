import { describe, expect, test } from 'vitest'
import { RAW_FACTS_FN, type RawEditorFacts } from '../../src/cdp/input/editors'
import type { ProtocolApi } from '../../src/cdp/protocol'
import { describeElement, type RawElementInfo } from '../../src/cdp/target-facts'

// TargetFacts.breakMethod: how a line break goes into an editable target, from V's editor registry (editors.ts).

const info = (over: Partial<RawElementInfo> = {}): RawElementInfo => ({
  tag: 'div',
  type: '',
  autocomplete: '',
  id: '',
  name: '',
  placeholder: '',
  ariaLabel: '',
  title: '',
  inputMode: '',
  labelsText: '',
  roleAttr: '',
  isEditable: false,
  ...over,
})

const editorFacts = (over: Partial<RawEditorFacts> = {}): RawEditorFacts => ({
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

function fakeSession(element: RawElementInfo, editor: RawEditorFacts | null | Error) {
  const calls = { editorProbes: 0, elementReads: 0 }
  const session = {
    Runtime: {
      callFunctionOn: async (params: { functionDeclaration: string }) => {
        if (params.functionDeclaration === RAW_FACTS_FN) {
          calls.editorProbes++
          if (editor instanceof Error) throw editor
          return { result: { value: editor } }
        }
        calls.elementReads++
        return { result: { value: element } }
      },
    },
  } as unknown as ProtocolApi
  return { session, calls }
}

const describe1 = (element: RawElementInfo, editor: RawEditorFacts | null | Error = null) => {
  const { session, calls } = fakeSession(element, editor)
  return describeElement({ session, objectId: 'o1', backendNodeId: 7, ref: 'e1' }).then((facts) => ({ facts, calls }))
}

describe('TargetFacts.breakMethod', () => {
  test('single-line <input>: no line break exists, field absent, no editor probe', async () => {
    const { facts, calls } = await describe1(info({ tag: 'input', type: 'text' }))
    expect(facts.breakMethod).toBeUndefined()
    expect('breakMethod' in facts).toBe(false)
    expect(calls.editorProbes).toBe(0)
  })

  test('<textarea>: insert_text, without an extra page call', async () => {
    const { facts, calls } = await describe1(info({ tag: 'textarea' }))
    expect(facts.breakMethod).toBe('insert_text')
    expect(calls.editorProbes).toBe(0)
  })

  test('plain contenteditable and text-break registry editors (Gmail, CodeMirror): insert_text', async () => {
    for (const editor of [editorFacts(), editorFacts({ attrs: ['g_editable'] }), editorFacts({ cls: 'cm-content' })]) {
      const { facts, calls } = await describe1(info({ isEditable: true, roleAttr: 'textbox' }), editor)
      expect(facts.breakMethod).toBe('insert_text')
      expect(calls.editorProbes).toBe(1)
    }
  })

  test('Shift+Enter editors (Slack, Notion, Slate, Lexical, ProseMirror, Quill, Google Docs): shift_enter', async () => {
    const shift: Array<Partial<RawEditorFacts>> = [
      { cls: 'ql-editor', ancestors: [{ tag: 'div', cls: 'c-texty_input', role: '', qa: 'message_input' }] },
      { attrs: ['data-content-editable-leaf'] },
      { attrs: ['data-slate-editor'] },
      { attrs: ['data-lexical-editor'] },
      { cls: 'ProseMirror' },
      { cls: 'ql-editor' },
      { inTextEventTarget: true },
    ]
    for (const over of shift) {
      const { facts } = await describe1(info({ isEditable: true }), editorFacts(over))
      expect(facts.breakMethod, JSON.stringify(over)).toBe('shift_enter')
    }
  })

  test('role=textbox without contenteditable that the probe calls "other": unknown (absent)', async () => {
    const { facts } = await describe1(info({ roleAttr: 'textbox' }), editorFacts({ kind: 'other' }))
    expect(facts.breakMethod).toBeUndefined()
  })

  test('not text entry (button, link, checkbox): absent, no probe', async () => {
    for (const element of [info({ tag: 'button', type: 'submit' }), info({ tag: 'a' }), info({ tag: 'input', type: 'checkbox' })]) {
      const { facts, calls } = await describe1(element)
      expect(facts.breakMethod).toBeUndefined()
      expect(calls.editorProbes).toBe(0)
    }
  })

  test('a probe that fails, returns null or returns nonsense never breaks the other facts: field absent', async () => {
    for (const editor of [new Error('detached'), null, { kind: 'weird' } as unknown as RawEditorFacts]) {
      const { facts } = await describe1(info({ isEditable: true, ariaLabel: 'Message' }), editor)
      expect(facts.breakMethod).toBeUndefined()
      expect(facts.name).toBe('Message')
      expect(facts.backendNodeId).toBe(7)
    }
  })
})
