// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-EFFECTS: the pre-flight probe of an input target (council 109 section 4.1). Static, cheap, deterministic, before acting:
//   - one Runtime.callFunctionOn on the target: tag/type/inputmode/maxlength/pattern, autocomplete tokens, contenteditable and known live editors,
//     single-character code groups (OTP / PIN boxes), the form's shape (fields, a submit control, method, action host), inline on* handler NAMES
//     (and whether their own script calls submit()), canvas / frame / shadow / frame-of-page, the focused editable for a bare key;
//   - DOMDebugger.getEventListeners (the drop-zone pattern of upload-target.ts) on the target, 4 ancestors, its form, and the delegation points
//     (document, window, <body>, <html>, a framework root): a framework's root listener makes the hint "unknown", never "none".
// Attribute ids and counts only: no page text leaves this module. A probe that fails is `unknown` + not inspectable (the guard then holds or asks).

import type { ActionKind, EffectFacts } from '../contracts'
import { combineEffectFacts, effectHintOf, type EffectProbe, type ListenerCensus } from '../quarantine/effect-guard'
import { etldPlusOne } from '../runtime/util'
import type { PageSession } from './page-sessions'
import type { ProtocolApi } from './protocol'

const GROUP = 'acira-effects'
/** Event types the census keeps (everything else a page listens to is irrelevant to "does this send by itself"). */
const KEEP = new Set([
  'input', 'beforeinput', 'change', 'keyup', 'keydown', 'keypress', 'paste', 'compositionend', 'blur', 'focusout', 'focus', 'focusin',
  'mouseover', 'mouseenter', 'pointerenter', 'pointerover', 'click', 'drop', 'dragend', 'dragover', 'pointerup', 'mouseup', 'sortupdate',
])

const PROBE_FN = `function(kind){
  var el = this, d = el.ownerDocument || document;
  if (kind === 'press' && el === d.body) { var ae = d.activeElement; while (ae && ae.shadowRoot && ae.shadowRoot.activeElement) ae = ae.shadowRoot.activeElement; if (ae) el = ae; }
  var tag = (el.tagName || '').toLowerCase();
  var type = ((el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
  var role = ((el.getAttribute && el.getAttribute('role')) || '').toLowerCase();
  var im = ((el.getAttribute && el.getAttribute('inputmode')) || '').toLowerCase();
  var ml = typeof el.maxLength === 'number' && el.maxLength > 0 ? el.maxLength : 0;
  var pat = (el.getAttribute && el.getAttribute('pattern')) || '';
  var numeric = im === 'numeric' || im === 'decimal' || im === 'tel' || type === 'tel' || type === 'number' || /\\\\d|0-9/.test(pat);
  var ac = (((el.getAttribute && el.getAttribute('autocomplete')) || '') + '').toLowerCase().split(/\\s+/).filter(Boolean).slice(0, 6);
  var ce = !!el.isContentEditable;
  var live = null, M = [['.ProseMirror','prosemirror'],['.ql-editor','quill'],['[data-slate-editor]','slate'],['[data-lexical-editor]','lexical'],['.cm-content,.CodeMirror','codemirror'],['.monaco-editor','monaco'],['.ck-editor__editable','ckeditor'],['.tiptap','tiptap'],['.kix-appview-editor,.docs-texteventtarget-iframe','docs'],['.cell-input,#t-formula-bar-input,.waffle-formula-bar-input','sheets']];
  for (var i = 0; i < M.length && !live; i++) { try { if (el.closest && el.closest(M[i][0])) live = M[i][1]; } catch (e) {} }
  var root = el.getRootNode ? el.getRootNode() : d;
  var inShadow = !!(root && root.host);
  var inFrame = false; try { inFrame = (d.defaultView && d.defaultView !== d.defaultView.top); } catch (e) { inFrame = true; }
  var form = el.form || (el.closest ? el.closest('form') : null);
  var inline = [], inlineSubmit = false, seen = {};
  var scan = function(n){ if (!n || !n.attributes) return; for (var j = 0; j < n.attributes.length; j++) { var a = n.attributes[j]; if (a.name.indexOf('on') === 0 && a.name.length > 2) { if (!seen[a.name]) { seen[a.name] = 1; inline.push(a.name); } if (/(request)?submit\\s*\\(|\\.submit\\b/i.test(a.value || '')) inlineSubmit = true; } } };
  scan(el); var p = el.parentElement; for (var k = 0; k < 4 && p; k++) { scan(p); p = p.parentElement; } if (form) scan(form);
  var group = 0, gi = -1;
  if (tag === 'input' && ml === 1) {
    var box = form || (el.parentElement && el.parentElement.parentElement) || el.parentElement || d;
    var all = box.querySelectorAll ? box.querySelectorAll('input') : [];
    var singles = [];
    for (var q = 0; q < all.length; q++) { var t = (all[q].getAttribute('type') || 'text').toLowerCase(); if (all[q].maxLength === 1 && (t === 'text' || t === 'tel' || t === 'number' || t === 'password' || t === '')) singles.push(all[q]); }
    if (singles.length >= 2) { group = singles.length; gi = singles.indexOf(el); }
  }
  var fshape = null;
  if (form) {
    var fields = 0, texts = 0, els = form.elements || [];
    for (var r = 0; r < els.length; r++) { var f = els[r], ft = ((f.getAttribute && f.getAttribute('type')) || '').toLowerCase(), fg = (f.tagName || '').toLowerCase();
      if (ft === 'hidden' || ft === 'submit' || ft === 'button' || ft === 'reset' || ft === 'image' || fg === 'button' || fg === 'fieldset' || fg === 'output') continue;
      fields++; if (fg === 'textarea' || (fg === 'input' && ['checkbox','radio','file','range','color'].indexOf(ft) < 0)) texts++; }
    var sub = null; try { sub = form.querySelector('button:not([type]),button[type=submit],input[type=submit],input[type=image]'); } catch (e) {}
    if (!sub && form.id) { try { sub = d.querySelector('button[form="' + form.id.replace(/"/g, '') + '"],input[type=submit][form="' + form.id.replace(/"/g, '') + '"]'); } catch (e) {} }
    var host = ''; try { host = new URL(form.getAttribute('action') || '', d.baseURI).hostname; } catch (e) {}
    fshape = { fields: fields, textFields: texts, hasSubmit: !!sub, method: ((form.getAttribute('method') || 'get') + '').toLowerCase(), actionSite: host };
  }
  var ae2 = d.activeElement; while (ae2 && ae2.shadowRoot && ae2.shadowRoot.activeElement) ae2 = ae2.shadowRoot.activeElement;
  var editable = function(n){ if (!n) return false; var nt = (n.tagName || '').toLowerCase(), ty = ((n.getAttribute && n.getAttribute('type')) || 'text').toLowerCase(), rl = ((n.getAttribute && n.getAttribute('role')) || '').toLowerCase();
    return nt === 'textarea' || (nt === 'input' && ['button','submit','reset','checkbox','radio','image','file','range','color'].indexOf(ty) < 0) || !!n.isContentEditable || rl === 'textbox' || rl === 'searchbox' || rl === 'combobox'; };
  var idOf = function(n){ if (!n || !n.getAttribute) return ''; var s = ''; if (n.id) s += '#' + n.id; var nm = n.getAttribute('name'); if (nm) s += '[name=' + nm + ']'; return s; };
  var recipient = false;
  if (!form && el.getAttribute) { var RC = ' to cc bcc recipient recipients invite invitees attendees guests destinataire destinataires para cci cco '; var nm4 = [el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.getAttribute('placeholder'), el.getAttribute('title')]; for (var n4 = 0; n4 < nm4.length; n4++) { var s4 = String(nm4[n4] || '').toLowerCase().replace(/[_.-]+/g, ' ').trim(); if (s4 && (RC.indexOf(' ' + s4.split(' ')[0] + ' ') >= 0 || s4.indexOf('send to') === 0 || s4.indexOf('share with') === 0 || s4.indexOf('add people') === 0)) { recipient = true; break; } } }
  var control;
  if (form) control = 'form' + idOf(form) + '@' + (form.getAttribute('action') || '') + (group ? '|group' : '|' + (idOf(el) || (tag + ':' + Array.prototype.indexOf.call(form.elements || [], el))));
  else if (group) control = 'group@' + idOf(el.parentElement && el.parentElement.parentElement);
  else control = idOf(el) || (tag + (role ? '[role=' + role + ']' : '') + ':' + Array.prototype.indexOf.call(d.getElementsByTagName(tag || '*'), el));
  return { tag: tag, type: type, role: role, inputMode: im, maxLength: ml, numeric: numeric, autocomplete: ac, contentEditable: ce, liveEditor: live,
    canvas: tag === 'canvas', frameElement: tag === 'iframe' || tag === 'frame' || tag === 'object' || tag === 'embed',
    inShadow: inShadow, inFrame: inFrame, inline: inline.slice(0, 12), inlineSubmit: inlineSubmit, group: group, groupIndex: gi, form: fshape,
    recipient: recipient, focusedEditable: (kind === 'press' && this !== d.body) ? editable(el) : (editable(ae2) && ae2 !== d.body), control: String(control).slice(0, 200) };
}`

/** [target, 4 ancestors, form, document, window, body, html, framework root]; null where there is none. */
const NODES_FN = `function(kind){
  var el = this, d = el.ownerDocument || document;
  if (kind === 'press' && el === d.body) { var ae = d.activeElement; while (ae && ae.shadowRoot && ae.shadowRoot.activeElement) ae = ae.shadowRoot.activeElement; if (ae) el = ae; }
  var out = [el], a = el.parentElement;
  for (var i = 0; i < 4; i++) { out.push(a || null); a = a ? a.parentElement : null; }
  out.push(el.form || (el.closest ? el.closest('form') : null));
  out.push(d); out.push(d.defaultView || null); out.push(d.body || null); out.push(d.documentElement || null);
  var r = null; try { r = d.querySelector('#root,#app,#__next,#__nuxt,[data-reactroot],[ng-version],[data-v-app]'); } catch (e) {}
  out.push(r);
  return out;
}`

/** SEC-L2a2 (5a): typing / leaving handlers whose own source waits before it acts. A handler that only calls another function says nothing here (the dispatcher then trusts the listener types alone). */
const TIMER_SRC = /\b(?:setTimeout|setInterval|debounce[d]?|throttle[d]?|requestIdleCallback|clearTimeout)\b|\.delay\(/
const TIMED_TYPES = new Set(['input', 'beforeinput', 'keyup', 'keydown', 'keypress', 'change', 'paste', 'compositionend', 'blur', 'focusout'])
const SOURCE_FN = 'function(){ try { return Function.prototype.toString.call(this).slice(0, 6000) } catch (e) { return "" } }'

async function listenersOf(session: ProtocolApi, objectId: string, timers?: { hit: boolean }): Promise<string[]> {
  const res = await session.DOMDebugger.getEventListeners({ objectId, depth: 0, ...(timers ? { objectGroup: GROUP } : {}) })
  const list = (res?.listeners as Array<{ type?: string; handler?: { objectId?: string } }> | undefined) ?? []
  if (timers && !timers.hit) {
    // at most four handlers per node, only the typing ones: a plain field with no listeners costs nothing here
    for (const l of list.filter((x) => TIMED_TYPES.has(String(x.type ?? '')) && x.handler?.objectId).slice(0, 4)) {
      try {
        const r = await session.Runtime.callFunctionOn({ functionDeclaration: SOURCE_FN, objectId: l.handler!.objectId as string, returnByValue: true })
        if (TIMER_SRC.test(String(r?.result?.value ?? ''))) {
          timers.hit = true
          break
        }
      } catch {
        /* unreadable handler: no timer evidence from it */
      }
    }
  }
  return [...new Set(list.map((l) => String(l.type ?? '')).filter((t) => KEEP.has(t)))]
}

async function census(session: ProtocolApi, objectId: string, kind: ActionKind): Promise<ListenerCensus | undefined> {
  try {
    const arr = await session.Runtime.callFunctionOn({ functionDeclaration: NODES_FN, objectId, arguments: [{ value: kind }], returnByValue: false, objectGroup: GROUP })
    const holder = arr?.result?.objectId as string | undefined
    if (!holder) return undefined
    const props = await session.Runtime.getProperties({ objectId: holder, ownProperties: true })
    const at = (i: number): string | undefined => {
      const v = (props?.result as Array<{ name: string; value?: { objectId?: string; subtype?: string } }> | undefined)?.find((p) => p.name === String(i))?.value
      return v && v.subtype !== 'null' ? v.objectId : undefined
    }
    const timers = { hit: false }
    const read = async (ids: Array<string | undefined>, watch = false): Promise<string[]> => {
      const out = new Set<string>()
      for (const id of ids) if (id) for (const t of await listenersOf(session, id, watch ? timers : undefined)) out.add(t)
      return [...out]
    }
    const seen = new Set<string>()
    const uniq = (ids: Array<string | undefined>): Array<string | undefined> => ids.filter((id) => !!id && !seen.has(id) && (seen.add(id), true))
    const target = await read(uniq([at(0)]), true)
    // a node that is also a delegation point (body, html, the framework root) is counted as root, not as an ancestor
    const rootIds = [at(6), at(7), at(8), at(9), at(10)]
    const ancestors = await read(uniq([at(1), at(2), at(3), at(4)]).filter((id) => !rootIds.includes(id)), true)
    const form = await read(uniq([at(5)]), true)
    const root = await read(uniq(rootIds))
    return { target, ancestors, form, root, ...(timers.hit ? { timers: true } : {}) }
  } catch {
    return undefined
  }
}

async function probeObject(session: ProtocolApi, objectId: string, kind: ActionKind, key: string | undefined): Promise<EffectFacts> {
  let probe: EffectProbe | undefined
  try {
    const r = await session.Runtime.callFunctionOn({ functionDeclaration: PROBE_FN, objectId, arguments: [{ value: kind }], returnByValue: true, objectGroup: GROUP })
    probe = (r?.result?.value as EffectProbe | undefined) ?? undefined
    if (probe?.form?.actionSite) probe = { ...probe, form: { ...probe.form, actionSite: etldPlusOne(`https://${probe.form.actionSite}/`) || probe.form.actionSite } }
  } catch {
    probe = undefined
  }
  const listeners = probe ? await census(session, objectId, kind) : undefined
  return effectHintOf(kind, key, probe, listeners)
}

/** The pre-flight facts of the element behind `ref` (or of the focused element for a key press without a ref). Never throws. */
export async function collectEffectFacts(page: PageSession, refs: readonly string[], kind: ActionKind, key?: string): Promise<EffectFacts> {
  const started = Date.now()
  const out: EffectFacts[] = []
  let session: ProtocolApi | undefined
  try {
    if (refs.length === 0) {
      // a key with no target: the page's document body (the probe follows document.activeElement from there)
      const h = await page.getSession()
      session = h.session
      const body = await session.Runtime.evaluate({ expression: 'document.body', returnByValue: false, objectGroup: GROUP })
      const id = body?.result?.objectId as string | undefined
      out.push(id ? await probeObject(session, id, kind, key) : effectHintOf(kind, key, undefined, undefined))
    } else {
      for (const ref of refs.slice(0, 8)) {
        try {
          const resolved = await page.observer.resolveRef(ref)
          session = resolved.session
          const node = await session.DOM.resolveNode({ backendNodeId: resolved.backendNodeId, objectGroup: GROUP })
          const id = node?.object?.objectId as string | undefined
          out.push(id ? await probeObject(session, id, kind, key) : effectHintOf(kind, key, undefined, undefined))
        } catch {
          out.push(effectHintOf(kind, key, undefined, undefined))
        } finally {
          void session?.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
        }
      }
    }
  } catch {
    out.push(effectHintOf(kind, key, undefined, undefined))
  } finally {
    if (refs.length === 0) void session?.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
  }
  const f = combineEffectFacts(out) ?? effectHintOf(kind, key, undefined, undefined)
  return { ...f, reasons: [...f.reasons, `probe_ms:${Math.min(9999, Date.now() - started)}`].slice(0, 12) }
}
