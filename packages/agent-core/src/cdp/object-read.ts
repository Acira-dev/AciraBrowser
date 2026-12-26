// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD12 (fault C, real run own16, ws-cleanup-bin): the approval card for "Move to bin" / "Delete" showed the clicked menu item and not WHAT is deleted, so the test person (rightly) refused. The object of a click on a menu
// item or a short button is read from the page the way a person sees it, at decision time, and again right before the click: the owner of the open menu (the control that opened it, and its row), else the selected rows
// (aria-selected / aria-checked rows and options, a selected-like class on a row), else the focused row. One Runtime.callFunctionOn on the clicked control; nothing is clicked or changed. Only short text leaves the page
// (the name of a row, at most OBJECT_NAME_CHARS + 1 characters), shown on the card as QUOTED PAGE TEXT and bound to the approval (runtime/material.ts); it never creates clearance and never changes the verdict (nothing in policy reads it).
//   read       = at least one item (with how many there are in all)
//   unreadable = nothing could be read, or the page did not answer: the card says "Acira cannot see which item is selected"
// This module reads; runtime/material.ts binds it; the panel shows it.

import type { PageSession } from './page-sessions'
import type { ProtocolApi } from './protocol'

const GROUP = 'acira-object'
const READ_BUDGET_MS = 3_000
/** How many names the binding looks at (the card shows the first 5 and the count; "Show all" opens every one). */
export const OBJECT_MAX_NAMES = 200
/** The longest name the card can hold whole. The page sends one character more of a longer one, so that a cut name can be told (the card then offers no Allow). */
export const OBJECT_NAME_CHARS = 500

export interface ActedObject {
  state: 'read' | 'unreadable'
  /** The names read (short page text, at most OBJECT_MAX_NAMES; the card shows the first few). */
  names: string[]
  /** How many items there are in all (can be larger than names.length). */
  count: number
  source?: 'owner' | 'selected' | 'focused'
}

export const OBJECT_READ_FN = String.raw`function(max){
  var el = this, d = el.ownerDocument || document;
  var clean = function(s){ return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
  var q = function(root, sel, n){ try { return Array.prototype.slice.call(root.querySelectorAll(sel), 0, n || 400); } catch (e) { return []; } };
  var visible = function(n){ try { var st = getComputedStyle(n); if (st.display === 'none' || st.visibility === 'hidden') return false; var r = n.getBoundingClientRect(); return r.width > 0 || r.height > 0; } catch (e) { return true; } };
  var ROW = '[role=row],[role=listitem],[role=option],[role=treeitem],[role=gridcell],tr,li,article,[data-id],[data-item-id],[data-row-id]';
  var layer = el.closest ? el.closest('[role=menu],[role=dialog],[role=alertdialog],[role=listbox],[popover]') : null;
  var outside = function(n){ return !layer || (n !== layer && !layer.contains(n) && !n.contains(layer)); };
  var nameOf = function(n){
    if (!n) return '';
    var a = clean(n.getAttribute && n.getAttribute('aria-label')); if (a) return a.slice(0, 501);
    var t = String(n.innerText || n.textContent || '').split(/\n+/).map(clean).filter(Boolean)[0] || '';
    return t.slice(0, 501);
  };
  var rowOf = function(n){ return n && n.closest ? (n.closest(ROW) || n) : n; };
  var out = [], seen = [];
  var add = function(n){ var r = rowOf(n); if (!r || seen.indexOf(r) >= 0) return; seen.push(r); var s = nameOf(r); if (s) out.push(s); };
  // 1. the control that opened the menu this item is in (aria-controls / aria-owns, else the one expanded trigger), and its row
  var menu = el.closest ? el.closest('[role=menu]') : null;
  if (menu) {
    var owner = null;
    if (menu.id) { try { owner = d.querySelector('[aria-controls="' + menu.id.replace(/"/g, '') + '"],[aria-owns="' + menu.id.replace(/"/g, '') + '"]'); } catch (e) {} }
    if (!owner) { var open = q(d, '[aria-haspopup][aria-expanded=true]', 3).filter(function(n){ return n !== el && !menu.contains(n); }); if (open.length === 1) owner = open[0]; }
    if (owner) { var row = owner.closest ? owner.closest(ROW) : null; if (row && row !== owner) { add(row); if (out.length) return { state: 'read', source: 'owner', count: out.length, names: out }; } }
  }
  // 2. the selected rows (not inside the menu or dialog the control is in)
  var sel = q(d, '[role=row][aria-selected=true],[role=option][aria-selected=true],[role=treeitem][aria-selected=true],[role=gridcell][aria-selected=true],[role=listitem][aria-selected=true],tr[aria-selected=true],li[aria-selected=true],[role=row][aria-checked=true],[role=option][aria-checked=true],tr.selected,li.selected,[role=row].selected,[data-selected=true]', 1000).filter(function(n){ return outside(n) && visible(n) && !/^(tab|menuitem|menuitemradio|menuitemcheckbox)$/.test(n.getAttribute('role') || ''); });
  var total = 0; var counted = [];
  sel.forEach(function(n){ var r = rowOf(n); if (counted.indexOf(r) >= 0) return; counted.push(r); total++; if (out.length < max) add(r); });
  if (total > 0) return { state: 'read', source: 'selected', count: total, names: out };
  // 3. the focused row
  var f = d.activeElement;
  if (f && f !== d.body && f !== d.documentElement && f !== el && outside(f)) { add(f); if (out.length) return { state: 'read', source: 'focused', count: 1, names: out }; }
  return { state: 'unreadable' };
}`

/**
 * What the page shows as the object of the action behind `ref` (the clicked menu item / button). Never throws: anything that goes wrong is `unreadable` (the card then says Acira cannot see which item it is, and
 * the approval is bound to that fact: when the page does show an object at the click, the question is asked again).
 */
export async function readActedObject(page: PageSession, ref: string): Promise<ActedObject> {
  let session: ProtocolApi | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = async (): Promise<ActedObject> => {
    const resolved = await page.observer.resolveRef(ref)
    session = resolved.session
    const node = await session.DOM.resolveNode({ backendNodeId: resolved.backendNodeId, objectGroup: GROUP })
    const objectId = node?.object?.objectId as string | undefined
    if (!objectId) return { state: 'unreadable', names: [], count: 0 }
    const r = await session.Runtime.callFunctionOn({ functionDeclaration: OBJECT_READ_FN, objectId, arguments: [{ value: OBJECT_MAX_NAMES }], returnByValue: true, objectGroup: GROUP })
    return normalizeObject(r?.result?.value)
  }
  try {
    return await Promise.race([read(), new Promise<ActedObject>((resolve) => { timer = setTimeout(() => resolve({ state: 'unreadable', names: [], count: 0 }), READ_BUDGET_MS) })])
  } catch {
    return { state: 'unreadable', names: [], count: 0 }
  } finally {
    if (timer) clearTimeout(timer)
    void session?.Runtime.releaseObjectGroup({ objectGroup: GROUP }).catch(() => undefined)
  }
}

/** The page's answer, trusted for nothing but its shape: bounded short strings, control characters removed, a closed set of sources. */
export function normalizeObject(raw: unknown): ActedObject {
  const o = raw as { state?: string; names?: unknown; count?: unknown; source?: unknown } | null | undefined
  const none: ActedObject = { state: 'unreadable', names: [], count: 0 }
  if (!o || typeof o !== 'object' || o.state !== 'read' || !Array.isArray(o.names)) return none
  // eslint-disable-next-line no-control-regex
  const names = o.names.filter((n): n is string => typeof n === 'string').map((n) => n.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, OBJECT_NAME_CHARS + 1)).filter(Boolean).slice(0, OBJECT_MAX_NAMES)
  if (names.length === 0) return none
  const count = typeof o.count === 'number' && Number.isFinite(o.count) ? Math.max(names.length, Math.min(Math.floor(o.count), 100000)) : names.length
  const source = o.source === 'owner' || o.source === 'selected' || o.source === 'focused' ? o.source : undefined
  return { state: 'read', names, count, ...(source ? { source } : {}) }
}
