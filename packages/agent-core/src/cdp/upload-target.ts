// SPDX-License-Identifier: AGPL-3.0-only
// Where do the files go? (AC-12) Modern UIs hide the real <input type="file"> (display:none, opacity 0, off-screen) behind a label,
// a styled button or a drop zone, so the model can only ever see and ref the visible control. This resolves what that control is
// wired to, from the page itself, without clicking anything (a click would open a native file dialog):
//   1. the element IS a file input;
//   2. a <label> whose control is a file input, or an element that contains / is aria-controls-linked to one;
//   3. the nearest ancestor (<= 6 levels) holding exactly ONE file input, or the page's only file input, when the pointed-at element
//      is clickable-looking (not a text field) and talks about uploading, attaching or files;
//   4. a drop zone: the element (or an ancestor <= 3 levels) has a `drop` event listener (DOMDebugger.getEventListeners).
// The file input gets DOM.setFileInputFiles; a drop zone gets real trusted drag events with the files (Input.dispatchDragEvent).
// Nothing here widens what may be uploaded: only the tool's `files` (which policy limits to files the person picked) are used.

import { CdpToolError, type WriteGate } from './errors'
import { freshFileChooser, looksLikeUploadControl } from './file-chooser'
import { getElementCenter, scrollIntoView } from './input/geometry'
import type { PageSession } from './page-sessions'
import type { ProtocolApi } from './protocol'
import { describeElement } from './target-facts'
import type { TargetFacts } from '../contracts'

export type UploadTarget =
  | { kind: 'input'; session: ProtocolApi; backendNodeId: number; how: 'self' | 'label' | 'inside' | 'controls' | 'nearby' | 'only-input' | 'chooser'; multiple: boolean; accept: string }
  | { kind: 'dropzone'; session: ProtocolApi; backendNodeId: number }

/** Words on a clickable element that say "this opens a file picker". */
export const UPLOADISH = /upload|attach|browse|choose|select\s+(a\s+)?file|add\s+(a\s+)?(file|photo|image|document|attachment)|file|photo|image|picture|document|resume|cv\b|drop|drag|from\s+(my\s+|your\s+)?(computer|device|pc|disk)|import\s+(from|file|files|photo|image|document)|importer|joindre|télécharger|hochladen|anhang|datei|adjuntar|subir|carregar|anexar|allegare|carica/i

const FIND_INPUT_FN = `function(uploadish){
  var UP = new RegExp(uploadish, 'i');
  function isFile(n){ return !!n && n.tagName === 'INPUT' && String(n.type || '').toLowerCase() === 'file'; }
  function deepAll(root, out){
    out = out || [];
    var list = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (isFile(n)) out.push(n);
      if (n.shadowRoot) deepAll(n.shadowRoot, out);
    }
    return out;
  }
  function info(n, how){ return { node: n, how: how, multiple: !!n.multiple, accept: String(n.accept || '') }; }
  var el = this;
  var tag = (el.tagName || '').toLowerCase();
  if (isFile(el)) return info(el, 'self');
  // A text field (or select / textarea) is never an upload control: never guess a file input for it.
  if (tag === 'textarea' || tag === 'select' || (tag === 'input' && String(el.type || 'text').toLowerCase() !== 'button' && String(el.type || '').toLowerCase() !== 'submit')) return null;
  if (tag === 'label' && el.control && isFile(el.control)) return info(el.control, 'label');
  var inner = deepAll(el);
  if (inner.length === 1) return info(inner[0], 'inside');
  if (inner.length > 1) return null;
  var ctl = el.getAttribute && el.getAttribute('aria-controls');
  if (ctl) { var c = document.getElementById(ctl); if (isFile(c)) return info(c, 'controls'); if (c) { var ci = deepAll(c); if (ci.length === 1) return info(ci[0], 'controls'); } }
  var words = [el.getAttribute && el.getAttribute('aria-label'), el.getAttribute && el.getAttribute('title'), el.textContent, el.className && String(el.className), el.id].join(' ');
  if (!UP.test(words)) return null;
  var p = el.parentElement;
  for (var i = 0; p && i < 6; i++, p = p.parentElement) {
    var list = deepAll(p);
    if (list.length === 1) return info(list[0], 'nearby');
    if (list.length > 1) return null;
  }
  var all = deepAll(document);
  if (all.length === 1) return info(all[0], 'only-input');
  return null;
}`

/** Resolves what the element behind `ref` uploads to. Throws stale_ref (via resolveRef) when the ref is gone; undefined when nothing is wired. */
export async function locateUploadTarget(page: PageSession, ref: string): Promise<{ target: UploadTarget; pointed: { session: ProtocolApi; backendNodeId: number }; documentId?: string } | undefined> {
  const resolved = await page.observer.resolveRef(ref)
  const { session, backendNodeId } = resolved
  const pointed = { session, backendNodeId }
  const documentId = resolved.documentId ?? page.observer.currentScope?.documentId
  const node = await session.DOM.resolveNode({ backendNodeId, objectGroup: 'acira-upload' })
  const objectId = node?.object?.objectId as string | undefined
  if (!objectId) throw new CdpToolError('stale_ref', `Ref ${ref} no longer exists. Take a new snapshot.`)
  try {
    const found = await session.Runtime.callFunctionOn({
      functionDeclaration: FIND_INPUT_FN,
      objectId,
      arguments: [{ value: UPLOADISH.source }],
      returnByValue: false,
      objectGroup: 'acira-upload',
    })
    const holder = found?.result
    if (holder && holder.subtype !== 'null' && holder.objectId) {
      const props = await session.Runtime.getProperties({ objectId: holder.objectId, ownProperties: true })
      const get = (name: string): { value?: unknown; objectId?: string } | undefined => props?.result?.find((p: { name: string }) => p.name === name)?.value
      const inputObj = get('node')?.objectId
      if (inputObj) {
        const described = await session.DOM.describeNode({ objectId: inputObj })
        const inputNodeId = described?.node?.backendNodeId as number | undefined
        if (inputNodeId) {
          return {
            target: {
              kind: 'input',
              session,
              backendNodeId: inputNodeId,
              how: (get('how')?.value as never) ?? 'nearby',
              multiple: get('multiple')?.value === true,
              accept: String(get('accept')?.value ?? ''),
            },
            pointed,
            ...(documentId ? { documentId } : {}),
          }
        }
      }
    }
    // No file input wired to it, but the click just before opened a file picker (intercepted, see file-chooser.ts): a script-made input.
    const chooser = freshFileChooser(page)
    // F9: the picker this very ref's click opened (any name, any language), or an upload-looking control's
    if (chooser && (chooser.ref === ref || looksLikeUploadControl(page, ref))) {
      return {
        target: { kind: 'input', session: page.api, backendNodeId: chooser.backendNodeId, how: 'chooser', multiple: chooser.mode === 'selectMultiple', accept: '' },
        pointed,
        ...(documentId ? { documentId } : {}),
      }
    }
    // No file input: a drop zone?
    const dz = await findDropZone(session, objectId)
    if (dz) return { target: { kind: 'dropzone', session, backendNodeId: dz }, pointed, ...(documentId ? { documentId } : {}) }
    return undefined
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-upload' }).catch(() => undefined)
  }
}

/** The element (the pointed one or an ancestor <= 3 levels up) that has a `drop` listener, as a backendNodeId. */
async function findDropZone(session: ProtocolApi, objectId: string): Promise<number | undefined> {
  let current: string | undefined = objectId
  for (let depth = 0; current && depth < 4; depth++) {
    try {
      const listeners = await session.DOMDebugger.getEventListeners({ objectId: current })
      const has = (listeners?.listeners as Array<{ type?: string }> | undefined)?.some((l) => l.type === 'drop')
      if (has) {
        const d = await session.DOM.describeNode({ objectId: current })
        const id = d?.node?.backendNodeId as number | undefined
        if (id) return id
      }
    } catch {
      return undefined
    }
    const parent: { result?: { objectId?: string; subtype?: string } } | undefined = await session.Runtime.callFunctionOn({
      functionDeclaration: 'function(){return this.parentElement}',
      objectId: current,
      returnByValue: false,
      objectGroup: 'acira-upload',
    }).catch(() => undefined)
    current = parent?.result && parent.result.subtype !== 'null' ? parent.result.objectId : undefined
  }
  return undefined
}

/** TargetFacts of the element that will actually receive the files (bound into the approval digest and re-checked right before the upload). */
export async function describeUploadTarget(target: { session: ProtocolApi; backendNodeId: number }, ref: string, documentId?: string): Promise<TargetFacts> {
  const { session, backendNodeId } = target
  const node = await session.DOM.resolveNode({ backendNodeId, objectGroup: 'acira-facts' })
  const objectId = node?.object?.objectId as string | undefined
  if (!objectId) throw new CdpToolError('stale_ref', `The upload target for ${ref} no longer exists. Take a new snapshot.`)
  try {
    const live = await session.Accessibility.getPartialAXTree({ backendNodeId, fetchRelatives: false }).catch(() => undefined)
    const ax = live?.nodes?.[0] as { role?: { value?: unknown }; name?: { value?: unknown } } | undefined
    return await describeElement({
      session,
      objectId,
      backendNodeId,
      ref,
      ...(typeof ax?.role?.value === 'string' ? { role: ax.role.value } : {}),
      ...(typeof ax?.name?.value === 'string' ? { name: ax.name.value } : {}),
      ...(documentId ? { documentId } : {}),
    })
  } finally {
    void session.Runtime.releaseObjectGroup({ objectGroup: 'acira-facts' }).catch(() => undefined)
  }
}

/** Puts the files into a file input and reports what the input now holds. */
export async function setInputFiles(target: Extract<UploadTarget, { kind: 'input' }>, files: string[], gate: WriteGate): Promise<{ names: string[] }> {
  if (files.length > 1 && !target.multiple) {
    throw new CdpToolError('invalid_args', 'This upload control accepts one file at a time. Pass a single file.')
  }
  gate()
  await target.session.DOM.setFileInputFiles({ files, backendNodeId: target.backendNodeId })
  const node = await target.session.DOM.resolveNode({ backendNodeId: target.backendNodeId })
  const objectId = node?.object?.objectId as string | undefined
  if (!objectId) return { names: [] }
  const r = await target.session.Runtime.callFunctionOn({ functionDeclaration: 'function(){return Array.prototype.map.call(this.files||[],function(f){return f.name})}', objectId, returnByValue: true })
  return { names: Array.isArray(r?.result?.value) ? (r.result.value as string[]) : [] }
}

/** Real (trusted) drag-and-drop of the files onto a drop zone: dragEnter, dragOver, drop at the element's centre. */
export async function dropFiles(target: Extract<UploadTarget, { kind: 'dropzone' }>, files: string[], gate: WriteGate): Promise<void> {
  const { session, backendNodeId } = target
  await scrollIntoView(session, backendNodeId)
  const { x, y } = await getElementCenter(session, backendNodeId)
  const data = { items: [], files, dragOperationsMask: 1 }
  gate()
  await session.Input.dispatchDragEvent({ type: 'dragEnter', x, y, data })
  gate('check')
  await session.Input.dispatchDragEvent({ type: 'dragOver', x, y, data })
  gate('check')
  await session.Input.dispatchDragEvent({ type: 'drop', x, y, data })
}
