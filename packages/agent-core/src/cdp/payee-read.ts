// SPDX-License-Identifier: AGPL-3.0-only
// SEC-L2a2 (item 6): the payee a payment or transfer is about to pay, read from the page the way a person reads it, for the click that the classifier rates a purchase or a transfer.
// One Runtime.callFunctionOn on the pay control: it finds the payee-labelled controls and label lines around it (its form, else up to six ancestors) and reads what is chosen:
// the selected option of a select, the checked radio, a chosen chip or row (aria-checked / aria-selected / aria-pressed / selected-like class), the text shown next to a
// "Pay to" / "Beneficiary" label, a filled field. Only short text (a name, an account label) leaves the page; nothing is clicked or changed. The words are policy/payee.ts payeeLabelSource.
//   selected   = at least one choice read (each with where it was read)
//   unreadable = a visible payee control exists and nothing could be read from it (an unopened custom list, no choice yet): the policy asks "payee unknown"
//   none       = no payee control around the pay button (hidden ids alone count as none)
// This module reads; policy/payee.ts decides. (The recipient-chip read of the message-sending layer is a different module with a different job; the integrator may unify the DOM walkers.)

import type { ActionFacts } from '../contracts'
import { payeeLabelSource } from '../policy/payee'
import type { PageSession } from './page-sessions'
import type { ProtocolApi } from './protocol'

const GROUP = 'acira-payee'
const READ_BUDGET_MS = 3_000

export const PAYEE_READ_FN = String.raw`function(rxSource){
  var el = this, d = el.ownerDocument || document, re;
  try { re = new RegExp(rxSource); } catch (e) { return { state: 'unreadable' }; }
  var clean = function(s){ return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
  var norm = function(s){ try { return clean(s).normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC').toLowerCase(); } catch (e) { return clean(s).toLowerCase(); } };
  var isLabel = function(s){ s = norm(s).slice(0, 60); return s.length > 0 && re.test(s); };
  var PLACE = /^(select|choose|pick|please|--|-|none|add |new |search|type |seleccion|choisir|choisissez|wahlen|auswahlen|scegli|selecione|選|选|선택)/;
  var scope = el.form || null;
  if (!scope) { var a = el.parentElement, up = null; for (var i = 0; i < 6 && a && a !== d.body && a !== d.documentElement; i++) { up = a; a = a.parentElement; } scope = up || d.body || d.documentElement; }
  var q = function(root, sel, n){ try { return Array.prototype.slice.call(root.querySelectorAll(sel), 0, n || 400); } catch (e) { return []; } };
  var visible = function(n){ try { var st = getComputedStyle(n); if (st.display === 'none' || st.visibility === 'hidden') return false; var r = n.getBoundingClientRect(); return r.width > 0 || r.height > 0; } catch (e) { return true; } };
  var labelsOf = function(n){
    var out = [n.getAttribute('aria-label'), n.getAttribute('placeholder'), n.getAttribute('name'), n.id, n.getAttribute('title')];
    var by = n.getAttribute('aria-labelledby'); if (by) by.split(/\s+/).forEach(function(id){ var e = d.getElementById(id); if (e) out.push(e.textContent); });
    if (n.id) { try { var ls = d.querySelectorAll('label[for="' + n.id.replace(/"/g, '') + '"]'); for (var i = 0; i < ls.length && i < 3; i++) out.push(ls[i].textContent); } catch (e) {} }
    var cl = n.closest ? n.closest('label') : null; if (cl) out.push(cl.textContent);
    if (n.tagName === 'FIELDSET') { var lg = n.querySelector('legend'); if (lg) out.push(lg.textContent); }
    return out.filter(Boolean).map(function(s){ return clean(String(s).replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')); });
  };
  var anchors = [], shown = [], seen = [];
  var addAnchor = function(n){ if (!n || n === el || n.contains(el) || seen.indexOf(n) >= 0 || anchors.length >= 12) return; seen.push(n); anchors.push(n); };
  q(scope, 'select,input,textarea,[role=combobox],[role=radiogroup],[role=listbox],[role=group],fieldset').forEach(function(n){
    if (n.tagName === 'INPUT') { var t = (n.getAttribute('type') || 'text').toLowerCase(); if (t === 'submit' || t === 'button' || t === 'checkbox' || t === 'image' || t === 'reset' || t === 'file') return; }
    if (labelsOf(n).some(isLabel)) addAnchor(n);
  });
  q(scope, 'label,legend,caption,dt,th,td,h1,h2,h3,h4,h5,h6,span,div,p,strong,b,small,li', 600).forEach(function(n){
    if (n.children.length > 2 || n.contains(el)) return;
    var text = clean(n.textContent);
    if (text.length < 3 || text.length > 100) return;
    var m = /^(.{2,40}?)\s*[:–—]\s+(\S.{0,79})$/.exec(text);
    if (m && isLabel(m[1])) { if (visible(n) && !PLACE.test(norm(m[2]))) shown.push(m[2]); return; }
    if (text.length <= 60 && isLabel(text) && visible(n)) addAnchor(n.nextElementSibling || (n.parentElement && n.parentElement.children.length <= 6 ? n.parentElement : null));
  });
  var items = [], visibleAnchor = shown.length > 0;
  var add = function(v, s){ v = clean(v); if (!v || v.length > 100 || PLACE.test(norm(v))) return; v = v.slice(0, 80); for (var i = 0; i < items.length; i++) if (items[i].v === v) return; if (items.length < 6) items.push({ v: v, s: s }); };
  shown.forEach(function(v){ add(v, 'shown'); });
  var radioLabel = function(n){
    var cl = n.closest ? n.closest('label') : null; if (cl && clean(cl.textContent)) return cl.textContent;
    if (n.id) { try { var l = d.querySelector('label[for="' + n.id.replace(/"/g, '') + '"]'); if (l) return l.textContent; } catch (e) {} }
    var al = n.getAttribute('aria-label'); if (al) return al;
    var row = n.closest ? n.closest('tr,li,[role=row],[role=option]') : null; if (row) return row.textContent;
    return n.parentElement ? n.parentElement.textContent : '';
  };
  var readNode = function(n){
    var tag = (n.tagName || '').toLowerCase(), type = ((n.getAttribute && n.getAttribute('type')) || 'text').toLowerCase();
    if (tag === 'select') { visibleAnchor = true; var o = n.selectedIndex >= 0 ? n.options[n.selectedIndex] : null; if (o && o.value !== '') add(o.text, 'select'); return; }
    if (tag === 'input' && type === 'radio') { visibleAnchor = true; if (n.checked) add(radioLabel(n), 'radio'); return; }
    if (tag === 'input' || tag === 'textarea') { if (type === 'hidden') return; visibleAnchor = true; add(n.value, 'field'); return; }
    if ((n.getAttribute('role') || '') === 'combobox' && !n.querySelector('li,[role=option]')) { visibleAnchor = true; add(typeof n.value === 'string' && n.value ? n.value : (n.innerText || n.textContent), 'select'); return; }
    if (!visible(n)) return;
    visibleAnchor = true;
    q(n, 'select', 6).forEach(readNode);
    q(n, 'input[type=radio]:checked', 6).forEach(function(r){ add(radioLabel(r), 'radio'); });
    q(n, 'input:not([type=radio]):not([type=checkbox]):not([type=hidden]):not([type=submit]):not([type=button]):not([type=image]):not([type=file])', 6).forEach(function(i){ add(i.value, 'field'); });
    q(n, '[aria-checked=true],[aria-selected=true],[aria-pressed=true],[aria-current=true],[data-selected=true],[data-checked=true],[data-active=true],[data-state=checked],[data-state=on],[data-state=active],.selected,.active,.checked,.chosen,.is-selected,.is-active,.is-checked,.picked', 12).forEach(function(c){
      if (c === el || c.contains(el) || c.tagName === 'INPUT' || c.tagName === 'SELECT' || c.tagName === 'OPTION') return;
      add(c.innerText || c.textContent, /^(TR|LI)$/.test(c.tagName) || (c.getAttribute('role') || '') === 'row' ? 'row' : 'chip');
    });
    if (items.length === 0 && !q(n, 'button,a[href],input,select,textarea,[role=option],[role=radio],[role=button],[tabindex]', 2).length) add(n.innerText || n.textContent, 'shown');
  };
  anchors.forEach(function(n){ try { readNode(n); } catch (e) {} });
  if (items.length > 0) return { state: 'selected', items: items };
  return { state: visibleAnchor ? 'unreadable' : 'none' };
}`

/**
 * What the page shows as the payee of the payment behind `ref` (the pay button). Never throws: anything that goes wrong is `unreadable` (the policy then asks "payee unknown"), because
 * this is only ever called for a step the classifier already rates as moving money.
 */
export async function readSelectedPayee(page: PageSession, ref: string): Promise<NonNullable<ActionFacts['selectedPayee']>> {
  let session: ProtocolApi | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = async (): Promise<NonNullable<ActionFacts['selectedPayee']>> => {
    const resolved = await page.observer.resolveRef(ref)
    session = resolved.session
    const node = await session.DOM.resolveNode({ backendNodeId: resolved.backendNodeId, objectGroup: GROUP })
    const objectId = node?.object?.objectId as string | undefined
    if (!objectId) return { state: 'unreadable' }
    const r = await session.Runtime.callFunctionOn({ functionDeclaration: PAYEE_READ_FN, objectId, arguments: [{ value: payeeLabelSource() }], returnByValue: true, objectGroup: GROUP })
    return normalizePayee(r?.result?.value)
  }
  try {
    return await Promise.race([read(), new Promise<NonNullable<ActionFacts['selectedPayee']>>((resolve) => { timer = setTimeout(() => resolve({ state: 'unreadable' }), READ_BUDGET_MS) })])
  } catch {
    return { state: 'unreadable' }
  } finally {
    if (timer) clearTimeout(timer)
    void session?.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
  }
}

/** The page's answer, trusted for nothing but its shape: bounded short strings and a closed set of sources. */
export function normalizePayee(raw: unknown): NonNullable<ActionFacts['selectedPayee']> {
  const o = raw as { state?: string; items?: Array<{ v?: unknown; s?: unknown }> } | null | undefined
  if (!o || typeof o !== 'object') return { state: 'unreadable' }
  if (o.state === 'none') return { state: 'none' }
  if (o.state !== 'selected' || !Array.isArray(o.items)) return { state: 'unreadable' }
  const sources = new Set(['select', 'radio', 'chip', 'row', 'shown', 'field'])
  const items = o.items
    .filter((i): i is { v: string; s: string } => typeof i?.v === 'string' && typeof i?.s === 'string' && i.v.trim() !== '' && sources.has(i.s))
    .slice(0, 6)
    .map((i) => ({ value: i.v.replace(/\s+/g, ' ').trim().slice(0, 80), source: i.s as 'select' | 'radio' | 'chip' | 'row' | 'shown' | 'field' }))
  return items.length > 0 ? { state: 'selected', items } : { state: 'unreadable' }
}
