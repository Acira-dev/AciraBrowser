// SPDX-License-Identifier: AGPL-3.0-only
// Rich-text editors (stream V, parity audit #8). Today a fill types one key per character; in a Gmail / Notion / Slack / Docs box that is slow
// (3 CDP calls per character) and a "\n" used to become a bare Enter key, which SENDS the message in most composers.
//
//   detect    one page-side read of the element -> RawEditorFacts -> classifyEditor() walks EDITOR_REGISTRY (first match wins)
//   write     clear (select the editor's contents, trusted Backspace) -> one Input.insertText per PARAGRAPH, paragraph breaks go in as text
//             ("\n" through Input.insertText, which the browser turns into insertParagraph and which fires no keydown) or, for editors that
//             need it, as Shift+Enter. NEVER a bare Enter, whatever the text says.
//   verify    read the editor's text back (polling a few ms: Lexical / Draft / Slate commit on a later tick) and compare line by line
//   fall back if the paragraphs did not land as typed (replace mode only: the whole target is known): clear and retry with the other break
//             style, then with per-character keys (newline = Shift+Enter). Nothing in any attempt presses Enter, so a retry cannot send.
//   cleared   an editor that EMPTIES itself after text went in (read back empty, or only the tail of the text is left) may have SENT it: never retried,
//             never ok: {verified:false, cleared:true} + CLEARED_NOTE, and act reports delivery 'unknown'. The first line break is checked at once, so a
//             composer that treats Shift+Enter (or a pasted line break) as Send gets stopped after one message, not one per paragraph.
//   report    {verified, method, editor, note}: Google Docs draws on a canvas, so its text cannot be read back: typed through the hidden
//             text-event frame, reported unverified with a plain note.
//
// Everything here goes through the same write gate as the rest of the input layer (Stop takes effect before the next CDP write).

import type { WriteGate } from '../errors'
import type { ProtocolApi } from '../protocol'
import { callOnElement } from './geometry'
import { clearField, getKeyInfo, pressCombo } from './keyboard'

export type EditorFamily =
  | 'input'
  | 'textarea'
  | 'gmail'
  | 'outlook'
  | 'slack'
  | 'notion'
  | 'gdocs'
  | 'prosemirror'
  | 'tiptap'
  | 'quill'
  | 'draft'
  | 'ckeditor'
  | 'lexical'
  | 'slate'
  | 'codemirror'
  | 'designmode'
  | 'contenteditable'

export type BreakStyle = 'text' | 'shift-enter'

export interface EditorInfo {
  family: EditorFamily
  /** Plain words for the model and the person ("Gmail compose box"). */
  label: string
  kind: 'input' | 'textarea' | 'contenteditable'
  /** Text goes in as one Input.insertText per paragraph. False: per-character keys (and the text cannot be trusted to read back, see `verifiable`). */
  fast: boolean
  /** The text can be read back from the DOM and compared. */
  verifiable: boolean
  /** Which paragraph break goes in first. The other one is the fallback. */
  breaks: BreakStyle
  /** 'root': read the whole editor (one editable per block, like Notion); 'host': just the editable the ref points at. */
  scope: 'host' | 'root'
  note?: string
}

/** What the page-side probe reports. Plain data, so the classification is testable without a browser. */
export interface RawEditorFacts {
  tag: string
  type: string
  kind: 'input' | 'textarea' | 'contenteditable' | 'other'
  designMode: boolean
  hostname: string
  role: string
  ariaLabel: string
  id: string
  cls: string
  /** Names of attributes on the editing host that identify editors (g_editable, data-slate-editor, data-lexical-editor, data-content-editable-leaf ...). */
  attrs: string[]
  ancestors: Array<{ tag: string; cls: string; role: string; qa: string }>
  expando: { pm: boolean; quill: boolean; lexical: boolean; ck: boolean; cm: boolean }
  docsCanvas: boolean
  inTextEventTarget: boolean
}

interface EditorSpec {
  family: EditorFamily
  label: string
  match: (f: RawEditorFacts) => boolean
  fast?: boolean
  verifiable?: boolean
  breaks?: BreakStyle
  scope?: 'host' | 'root'
  note?: string
}

const has = (text: string, re: RegExp) => re.test(text)
const inAncestors = (f: RawEditorFacts, test: (a: RawEditorFacts['ancestors'][number]) => boolean) => f.ancestors.some(test)
const host = (f: RawEditorFacts, re: RegExp) => re.test(f.hostname)

export const GDOCS_NOTE =
  'Google Docs draws the document on a canvas, so the page cannot read the text back: it was typed through the hidden text frame and its delivery is unverified. Check with a screenshot.'

/**
 * Ordered: the first match wins, so the specific products come before the engines they are built on.
 * `breaks`: how the line breaks between paragraphs go in. 'text' = Input.insertText("\n") (what a paste does; the browser decides between a new block
 * and a soft break) is only reliable where the browser owns the editing (Gmail, Outlook, CodeMirror, plain contenteditable): in <p>-block editors
 * (ProseMirror, Quill, CKEditor) Chromium can leave the caret in the old block after it, and the libraries that keep their own state (Draft, Lexical,
 * Slate, Notion) may take the "\n" as a literal character. Those get Shift+Enter, the universal soft line break (never a bare Enter), which costs
 * 4 CDP calls per break instead of 1 and is the same everywhere. The other style is always the fallback after a failed verification.
 */
export const EDITOR_REGISTRY: readonly EditorSpec[] = [
  {
    family: 'gdocs',
    label: 'Google Docs document',
    match: (f) => f.inTextEventTarget || f.docsCanvas || (host(f, /(^|\.)docs\.google\.com$/) && has(f.cls, /kix|docs-/)),
    fast: false,
    verifiable: false,
    breaks: 'shift-enter',
    note: GDOCS_NOTE,
  },
  { family: 'gmail', label: 'Gmail compose box', match: (f) => f.attrs.includes('g_editable') || (host(f, /(^|\.)mail\.google\.com$/) && f.role === 'textbox') },
  {
    family: 'outlook',
    label: 'Outlook message body',
    match: (f) => f.id.startsWith('UniqueMessageBody') || (host(f, /(^|\.)(outlook\.(office|live|office365)\.com|outlook\.com)$/) && f.role === 'textbox'),
  },
  {
    family: 'slack',
    label: 'Slack message box',
    breaks: 'shift-enter',
    match: (f) => inAncestors(f, (a) => a.qa === 'message_input') || f.attrs.includes('data-qa:texty_input') || (host(f, /(^|\.)slack\.com$/) && has(f.cls, /ql-editor/)),
  },
  {
    family: 'notion',
    label: 'Notion page',
    breaks: 'shift-enter',
    scope: 'root',
    match: (f) => f.attrs.includes('data-content-editable-leaf') || has(f.cls, /notion-/) || inAncestors(f, (a) => has(a.cls, /notion-(page-content|app-inner|frame)/)),
  },
  { family: 'slate', breaks: 'shift-enter', label: 'Slate editor', match: (f) => f.attrs.includes('data-slate-editor') },
  { family: 'lexical', breaks: 'shift-enter', label: 'Lexical editor', match: (f) => f.attrs.includes('data-lexical-editor') || f.expando.lexical },
  {
    family: 'draft',
    label: 'Draft.js editor',
    breaks: 'shift-enter',
    match: (f) => has(f.cls, /public-DraftEditor-content/) || inAncestors(f, (a) => has(a.cls, /DraftEditor-(root|editorContainer)/)),
  },
  { family: 'tiptap', breaks: 'shift-enter', label: 'Tiptap editor', match: (f) => has(f.cls, /(^|\s)tiptap(\s|$)/) },
  { family: 'prosemirror', breaks: 'shift-enter', label: 'ProseMirror editor', match: (f) => has(f.cls, /ProseMirror/) || f.expando.pm },
  { family: 'quill', breaks: 'shift-enter', label: 'Quill editor', match: (f) => has(f.cls, /ql-editor/) || f.expando.quill },
  { family: 'ckeditor', breaks: 'shift-enter', label: 'CKEditor', match: (f) => has(f.cls, /ck-editor__editable|ck-content|cke_editable/) || f.expando.ck },
  { family: 'codemirror', label: 'CodeMirror editor', match: (f) => has(f.cls, /cm-content|CodeMirror/) || f.expando.cm },
  { family: 'designmode', label: 'rich-text frame', match: (f) => f.designMode },
]

const NATIVE: Record<'input' | 'textarea' | 'contenteditable', Pick<EditorInfo, 'family' | 'label' | 'fast' | 'verifiable' | 'breaks' | 'scope'>> = {
  input: { family: 'input', label: 'text field', fast: false, verifiable: true, breaks: 'text', scope: 'host' },
  textarea: { family: 'textarea', label: 'text area', fast: true, verifiable: true, breaks: 'text', scope: 'host' },
  contenteditable: { family: 'contenteditable', label: 'rich-text box', fast: true, verifiable: true, breaks: 'text', scope: 'host' },
}

/** Which editor is this? undefined = not a text-entry element (the caller keeps its own path). */
export function classifyEditor(facts: RawEditorFacts): EditorInfo | undefined {
  if (facts.kind === 'other') return undefined
  if (facts.kind === 'input') return { ...NATIVE.input, kind: 'input' }
  if (facts.kind === 'textarea') return { ...NATIVE.textarea, kind: 'textarea' }
  for (const spec of EDITOR_REGISTRY) {
    if (!spec.match(facts)) continue
    return {
      family: spec.family,
      label: spec.label,
      kind: 'contenteditable',
      fast: spec.fast ?? true,
      verifiable: spec.verifiable ?? true,
      breaks: spec.breaks ?? 'text',
      scope: spec.scope ?? 'host',
      ...(spec.note ? { note: spec.note } : {}),
    }
  }
  return { ...NATIVE.contenteditable, kind: 'contenteditable' }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Page-side functions. `this` is the element the ref points at; resolveHost() finds the editing host from it (the ref may be a wrapper
// such as .ql-container or an inner node). Plain ES5 on purpose.
// ---------------------------------------------------------------------------------------------------------------------------------

const HOST_JS = `
function resolveHost(el){
  var tag=(el.tagName||'').toLowerCase();
  if(tag==='textarea'||tag==='input')return el;
  if(el.isContentEditable){var h=el;while(h.parentElement&&h.parentElement.isContentEditable)h=h.parentElement;return h}
  var inner=el.querySelector&&el.querySelector('[contenteditable]:not([contenteditable="false"])');
  return inner||el;
}`

export const RAW_FACTS_FN = `function(){
 try{${HOST_JS}
  var el=this,doc=el.ownerDocument,win=doc.defaultView||window,h=resolveHost(el),tag=(h.tagName||'').toLowerCase();
  var cn=function(n){var c=n&&n.className;if(c&&typeof c==='object')c=c.baseVal;return String(c||'').slice(0,240)};
  var kind=tag==='input'?'input':tag==='textarea'?'textarea':(h.isContentEditable||doc.designMode==='on')?'contenteditable':'other';
  var attrs=[];if(h.attributes)for(var i=0;i<h.attributes.length&&attrs.length<24;i++){var n=h.attributes[i].name;
   if(n==='g_editable'||/^data-(slate|lexical|content-editable|gramm)/.test(n))attrs.push(n);
   if(n==='data-qa')attrs.push('data-qa:'+String(h.attributes[i].value).slice(0,40))}
  var anc=[];for(var p=h.parentElement,k=0;p&&k<6;p=p.parentElement,k++)anc.push({tag:(p.tagName||'').toLowerCase(),cls:cn(p),role:String(p.getAttribute&&p.getAttribute('role')||'').slice(0,30),qa:String(p.getAttribute&&p.getAttribute('data-qa')||'').slice(0,40)});
  var fe=null;try{fe=win.frameElement}catch(e){}
  var docsCanvas=false;try{docsCanvas=!!(doc.querySelector('.kix-appview-editor')||(fe&&fe.ownerDocument.querySelector('.kix-appview-editor')))}catch(e){}
  var tet=false;try{tet=!!(fe&&/docs-texteventtarget-iframe/.test(String(fe.className||'')))}catch(e){}
  return{tag:tag,type:String(h.type||'').toLowerCase(),kind:kind,designMode:doc.designMode==='on',hostname:String(win.location&&win.location.hostname||'').toLowerCase(),
   role:String(h.getAttribute&&h.getAttribute('role')||'').toLowerCase(),ariaLabel:String(h.getAttribute&&h.getAttribute('aria-label')||'').slice(0,80),id:String(h.id||'').slice(0,60),cls:cn(h),attrs:attrs,ancestors:anc,
   expando:{pm:!!h.pmViewDesc,quill:!!(h.__quill||(h.parentElement&&h.parentElement.__quill)),lexical:!!h.__lexicalEditor,ck:!!h.ckeditorInstance,cm:!!h.cmView},
   docsCanvas:docsCanvas,inTextEventTarget:tet}
 }catch(e){return null}
}`

/** Focus the editing host and select everything in it. */
const SELECT_ALL_FN = `function(){${HOST_JS}
  var h=resolveHost(this),t=(h.tagName||'').toLowerCase();
  try{h.focus({preventScroll:true})}catch(e){}
  if(t==='textarea'||t==='input'){try{h.select()}catch(e){}return true}
  var d=h.ownerDocument,s=d.defaultView.getSelection(),r=d.createRange();r.selectNodeContents(h);s.removeAllRanges();s.addRange(r);return true}`

/** Focus the editing host and put the caret after its last character (append): inside the last text node, not between the host's children. */
const CARET_END_FN = `function(){${HOST_JS}
  var h=resolveHost(this),t=(h.tagName||'').toLowerCase();
  try{h.focus({preventScroll:true})}catch(e){}
  if(t==='textarea'||t==='input'){try{h.setSelectionRange(h.value.length,h.value.length)}catch(e){}return true}
  var d=h.ownerDocument,s=d.defaultView.getSelection(),r=d.createRange();
  var w=d.createTreeWalker(h,NodeFilter.SHOW_TEXT),n,last=null;
  while((n=w.nextNode())){if(String(n.data).replace(/[\\ufeff\\u200b]/g,'').length)last=n}
  if(last){r.setStart(last,last.data.length);r.collapse(true)}else{r.selectNodeContents(h);r.collapse(false)}
  s.removeAllRanges();s.addRange(r);return true}`

/** The editor's text. scope 'root': the closest block-editor root (Notion keeps one editable per block). */
const READ_TEXT_FN = `function(scope){${HOST_JS}
  var h=resolveHost(this),t=(h.tagName||'').toLowerCase();
  if(t==='textarea'||t==='input')return String(h.value||'');
  var root=h;
  if(scope==='root'&&h.closest){var r=h.closest('.notion-page-content,[data-content-editable-root]');if(r)root=r}
  var s=root.innerText;if(typeof s!=='string')s=root.textContent||'';
  return s}`

// ---------------------------------------------------------------------------------------------------------------------------------
// Text comparison
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Lines of a text as an editor would show them: zero-width characters gone, NBSP = space, runs of whitespace collapsed, blank lines dropped
 * (innerText of <p> blocks adds a blank line between paragraphs, Slate adds U+FEFF, Gmail adds NBSP for double spaces). What must match is the
 * CONTENT and where the line breaks are.
 */
export function editorLines(text: string): string[] {
  return String(text)
    .replace(/[​-‍⁠﻿]/g, '')
    .replace(/ /g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function containsSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return true
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    let ok = true
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false
        break
      }
    }
    if (ok) return true
  }
  return false
}

export function editorTextMatches(actual: string, expected: string, scope: 'host' | 'root' = 'host'): boolean {
  const a = editorLines(actual)
  const e = editorLines(expected)
  if (scope === 'root') return containsSequence(a, e)
  if (a.length !== e.length) return false
  return a.every((line, i) => line === e[i])
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------------------------------------------

export interface EditorOutcome {
  verified: boolean
  expectedLength: number
  actualLength: number
  actual: string
  editor: EditorFamily
  editorLabel: string
  /** How the text went in. */
  method: 'insertText' | 'insertText+shift-enter' | 'keys'
  /** Plain words when delivery could not be confirmed or the editor is special (Google Docs). */
  note?: string
  /** The editor emptied itself after the text went in (or lost its first lines): it may have SENT the text. The caller reports delivery 'unknown'. */
  cleared?: boolean
}

export interface WriteEditorArgs {
  /** The element's own session (page-side functions run here). */
  session: ProtocolApi
  /** The page session Input.* goes through (it reaches whatever the focus moved to, OOPIF included). */
  keys: ProtocolApi
  backendNodeId: number
  editor: EditorInfo
  text: string
  replace: boolean
  gate?: WriteGate
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function detectEditor(session: ProtocolApi, backendNodeId: number): Promise<EditorInfo | undefined> {
  const raw = (await callOnElement(session, backendNodeId, RAW_FACTS_FN)) as RawEditorFacts | null
  if (!raw || typeof raw !== 'object') return undefined
  return classifyEditor(raw)
}

const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, '\n')

async function readEditor(session: ProtocolApi, id: number, scope: 'host' | 'root'): Promise<string> {
  try {
    return String((await callOnElement(session, id, READ_TEXT_FN, [scope])) ?? '')
  } catch {
    return ''
  }
}

async function pressBackspace(keys: ProtocolApi, gate?: WriteGate): Promise<void> {
  gate?.()
  const info = getKeyInfo('Backspace')
  await keys.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Backspace', code: info.code, windowsVirtualKeyCode: info.keyCode })
  await keys.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Backspace', code: info.code, windowsVirtualKeyCode: info.keyCode })
}

/** Editor-safe clear: select the editing host's contents through the DOM, then a trusted Backspace; Ctrl+A + Backspace as the second try. */
async function clearEditor(args: WriteEditorArgs, force = false): Promise<boolean> {
  const { session, keys, backendNodeId, editor, gate } = args
  const empty = async () => editorLines(await readEditor(session, backendNodeId, editor.scope === 'root' ? 'host' : editor.scope)).length === 0
  // `force`: after a failed attempt the editor may hold blank paragraphs that no line comparison sees; clear them too.
  if (!force && (await empty())) return true
  gate?.()
  await callOnElement(session, backendNodeId, SELECT_ALL_FN)
  await pressBackspace(keys, gate)
  if (await empty()) return true
  await clearField(keys, gate)
  if (await empty()) return true
  gate?.()
  await callOnElement(session, backendNodeId, SELECT_ALL_FN)
  const info = getKeyInfo('Delete')
  await keys.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Delete', code: info.code, windowsVirtualKeyCode: info.keyCode })
  await keys.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Delete', code: info.code, windowsVirtualKeyCode: info.keyCode })
  return empty()
}

/**
 * One Input.insertText per paragraph; between paragraphs a break as text or Shift+Enter. Never Enter.
 * `afterFirstBreak` runs once, right after the first break: true means the editor emptied itself (a composer that treats that break as Send), and the
 * typing STOPS there, so at most one message went out instead of one per paragraph.
 */
async function insertParagraphs(
  keys: ProtocolApi,
  paragraphs: string[],
  breaks: BreakStyle,
  gate?: WriteGate,
  afterFirstBreak?: () => Promise<boolean>,
): Promise<'done' | 'cleared'> {
  for (let i = 0; i < paragraphs.length; i++) {
    if (i > 0) {
      gate?.()
      if (breaks === 'text') await keys.Input.insertText({ text: '\n' })
      else await pressCombo(keys, 'Shift+Enter', gate)
      if (i === 1 && afterFirstBreak && paragraphs[0] && (await afterFirstBreak())) return 'cleared'
    }
    const paragraph = paragraphs[i]!
    if (paragraph) {
      gate?.()
      await keys.Input.insertText({ text: paragraph })
    }
  }
  return 'done'
}

/** Right after the first line break: is the editor empty although text went in (it polls a few ms for editors that commit on a later tick)? */
async function emptiedAfterFirstBreak(session: ProtocolApi, id: number, scope: 'host' | 'root'): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    if (editorLines(await readEditor(session, id, scope)).length > 0) return false
    if (i < 2) await sleep(25)
  }
  return true
}

/**
 * Did the editor empty itself after the text went in? 'empty': nothing left. 'partial': what is left is only the TAIL of what was typed, so the first
 * lines went somewhere (a composer sent them when a line break was entered). Never for a block editor read at its root (other blocks are there).
 */
export function sentSign(actual: string, expected: string, scope: 'host' | 'root' = 'host'): 'empty' | 'partial' | undefined {
  const a = editorLines(actual)
  const e = editorLines(expected)
  if (e.length === 0) return undefined
  if (a.length === 0) return 'empty'
  if (scope === 'root') return undefined
  if (a.length < e.length && a.every((line, i) => line === e[e.length - a.length + i])) return 'partial'
  return undefined
}

/** What the caller is told when a composer emptied itself (it may have SENT the text). delivery is 'unknown'; a retry needs a fresh decision. */
export const CLEARED_NOTE = 'The message box emptied after typing — it may have been sent. Check before retrying.'
export const CLEARED_PARTLY_NOTE = 'The message box lost the first lines while typing — part of the message may have been sent. Check before retrying.'

/** Per-character typing for the editors that cannot take a bulk insert. A line break is Shift+Enter, never Enter. */
export async function typeTextNoEnter(keys: ProtocolApi, text: string, gate?: WriteGate): Promise<void> {
  for (const char of normalizeNewlines(text)) {
    gate?.()
    if (char === '\n') {
      await pressCombo(keys, 'Shift+Enter', gate)
      continue
    }
    const code = char.codePointAt(0) ?? 0
    if (!(code >= 0x20 && code <= 0x7e)) {
      await keys.Input.insertText({ text: char })
      continue
    }
    const info = getKeyInfo(char)
    await keys.Input.dispatchKeyEvent({ type: 'keyDown', key: char, code: info.code, windowsVirtualKeyCode: info.keyCode })
    await keys.Input.dispatchKeyEvent({ type: 'char', text: char, key: char })
    await keys.Input.dispatchKeyEvent({ type: 'keyUp', key: char, code: info.code, windowsVirtualKeyCode: info.keyCode })
  }
}

/** Reads the editor until it matches or the polls run out (editors commit on a later tick: Lexical, Draft, Slate, a timer-based mask). */
async function settleAndRead(
  session: ProtocolApi,
  id: number,
  expected: string,
  scope: 'host' | 'root',
): Promise<{ matched: boolean; text: string }> {
  let text = ''
  for (let i = 0; i < 4; i++) {
    text = await readEditor(session, id, scope)
    if (editorTextMatches(text, expected, scope)) return { matched: true, text }
    if (i < 3) await sleep(i === 0 ? 12 : 30)
  }
  return { matched: false, text }
}

function outcome(
  args: WriteEditorArgs,
  expected: string,
  read: { matched: boolean; text: string },
  method: EditorOutcome['method'],
  note?: string,
): EditorOutcome {
  const expectedLines = editorLines(expected)
  const actualLines = editorLines(read.text)
  const verified = args.editor.verifiable && read.matched
  return {
    verified,
    expectedLength: expectedLines.join('\n').length,
    actualLength: actualLines.join('\n').length,
    actual: actualLines.join('\n'),
    editor: args.editor.family,
    editorLabel: args.editor.label,
    method,
    ...(note ? { note } : {}),
  }
}

/**
 * Types `text` into the editor and reports whether the editor now holds it. replace=true clears the editor first; replace=false appends at
 * the end. The caller has already focused the element with a real click.
 */
export async function writeEditorText(args: WriteEditorArgs): Promise<EditorOutcome> {
  const { session, keys, backendNodeId, editor, replace, gate } = args
  const text = normalizeNewlines(args.text)
  const paragraphs = text.split('\n')
  const scope = editor.scope

  // Google Docs and friends: cannot be read back. Type it (line breaks = Shift+Enter) and say so.
  if (!editor.fast) {
    if (replace) {
      gate?.()
      await callOnElement(session, backendNodeId, SELECT_ALL_FN).catch(() => undefined)
      await pressBackspace(keys, gate)
    } else {
      gate?.()
      await callOnElement(session, backendNodeId, CARET_END_FN).catch(() => undefined)
    }
    await typeTextNoEnter(keys, text, gate)
    const read = editor.verifiable ? await settleAndRead(session, backendNodeId, text, scope) : { matched: false, text: '' }
    return outcome(args, text, read, 'keys', editor.note)
  }

  const before = replace ? '' : await readEditor(session, backendNodeId, scope)
  if (replace) await clearEditor(args)
  else {
    gate?.()
    await callOnElement(session, backendNodeId, CARET_END_FN)
  }
  // Appending: the caret is at the end, so the new text continues the last line of what was there.
  const expected = before + text

  // An editor that EMPTIES itself after text went in may have SENT it (a composer: Enter, Shift+Enter or a pasted line break can mean Send). That is
  // never retried (a second try could send again) and never reported as success: `cleared`, delivery 'unknown'.
  const clearedOutcome = (expectedText: string, read: { matched: boolean; text: string }, how: EditorOutcome['method'], sign: 'empty' | 'partial') => ({
    ...outcome(args, expectedText, read, how, sign === 'empty' ? CLEARED_NOTE : CLEARED_PARTLY_NOTE),
    verified: false,
    cleared: true,
  })
  const emptied = () => emptiedAfterFirstBreak(session, backendNodeId, scope)

  let breaks: BreakStyle = editor.breaks
  let method: EditorOutcome['method'] = breaks === 'text' ? 'insertText' : 'insertText+shift-enter'
  const first = await insertParagraphs(keys, paragraphs, breaks, gate, emptied)
  if (first === 'cleared') return clearedOutcome(expected, { matched: false, text: await readEditor(session, backendNodeId, scope) }, method, 'empty')
  let read = await settleAndRead(session, backendNodeId, expected, scope)
  if (read.matched) return outcome(args, expected, read, method)
  const sign = sentSign(read.text, expected, scope)
  if (sign) return clearedOutcome(expected, read, method, sign)
  if (!replace) return outcome(args, expected, read, method)

  // From here: replace mode only (we know the whole target, so starting over is safe). Nothing here presses Enter: the retries differ only in how
  // line breaks go in (the other style) and, last, in typing key by key (breaks = Shift+Enter).
  const attempts: Array<{ breaks: BreakStyle } | { keys: true }> = []
  if (paragraphs.length > 1) attempts.push({ breaks: breaks === 'text' ? 'shift-enter' : 'text' })
  attempts.push({ keys: true })
  for (const attempt of attempts) {
    const cleared = await clearEditor(args, true)
    if (!cleared) break
    if ('keys' in attempt) {
      gate?.()
      await callOnElement(session, backendNodeId, CARET_END_FN)
      await typeTextNoEnter(keys, text, gate)
      method = 'keys'
    } else {
      breaks = attempt.breaks
      method = breaks === 'text' ? 'insertText' : 'insertText+shift-enter'
      const again = await insertParagraphs(keys, paragraphs, breaks, gate, emptied)
      if (again === 'cleared') return clearedOutcome(text, { matched: false, text: await readEditor(session, backendNodeId, scope) }, method, 'empty')
    }
    read = await settleAndRead(session, backendNodeId, text, scope)
    if (read.matched) return outcome(args, text, read, method)
    const again = sentSign(read.text, text, scope)
    if (again) return clearedOutcome(text, read, method, again)
  }
  return outcome(
    args,
    text,
    read,
    method,
    `The ${editor.label} did not keep the text as typed (it may have reformatted, trimmed or merged the lines). Read the box before continuing.`,
  )
}

/** The page-side functions, so tests can tell which one a fake CDP session is asked to run. */
export const EDITOR_PAGE_FNS = { RAW_FACTS_FN, SELECT_ALL_FN, CARET_END_FN, READ_TEXT_FN } as const
