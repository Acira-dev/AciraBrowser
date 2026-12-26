// SPDX-License-Identifier: AGPL-3.0-only
// Element picker for agent rules ("Select an element for agent rules", approval-card "Always ask before this button" /
// "Never let Acira click this"). Wraps Acira's own target picker (target-picker.cjs: a trusted overlay in a private
// session, observational only, the selected element is never activated) and returns what an Element rule matches on:
// { origin, role, name, urlPath }. The picker runs in Electron main; the result goes to the trusted panel over IPC
// ('acira-agent:elements.pick', and 'acira:target-select' from the shield) and becomes a rule only when the person
// confirms it. Page-derived strings are bounded, stripped of control characters and treated as data everywhere.
//
// createElementPicker({WebContentsView, session, getWindow}) -> { pick({resolveSource, admissible}), cancel(), place(), active }
//   resolveSource(): { contents, bounds, profileId, tabId, generation } for the active web tab, or null (same contract as
//                    the legacy desktop/main.cjs resolveAgenticTargetSource).
//   admissible():    () => boolean, false once the selection must be abandoned (panel closed, Stop, ...).

'use strict';

const { createTargetPicker } = require('./target-picker.cjs');

const MAX_NAME = 120;
const MAX_PATH = 200;
/** Ids that frameworks generate per render (React :r1:, Ember ember123, MUI / Radix / Headless UI, long hex / digit runs): not stable. */
const VOLATILE_ID = /^(?::r|ember\d|react-|mui-|radix-|headlessui-|downshift-|rc-|__)|\d{4,}|^[0-9a-f-]{16,}$/i;

function clean(value, max) {
  return String(value == null ? '' : value)
    // control characters, zero-width and bidi controls
    // eslint-disable-next-line no-control-regex
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * W-GAPS-C: fingerprint of a form's field set, the SAME algorithm as policy/element-rules.ts `fieldSetFingerprint` and the page function in cdp/target-facts.ts (a test compares all three).
 * Sorted `type:name` of every control (no values), FNV-1a over UTF-16 code units with two seeds, 16 hex digits. undefined = no controls or more than 64.
 */
function fieldSetFingerprint(fields) {
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > 64) return undefined;
  const text = fields.map(f => String((f && f.type) || '').toLowerCase().slice(0, 128) + ':' + String((f && f.name) || '').slice(0, 128)).sort().join('\n');
  const fnv = seed => {
    let x = seed >>> 0;
    for (let i = 0; i < text.length; i++) { x ^= text.charCodeAt(i); x = Math.imul(x, 16777619) >>> 0; }
    return x.toString(16).padStart(8, '0');
  };
  return fnv(2166136261) + fnv(0x9747b28c);
}

/** Pure: turns the picker payload into the rule-shaped pick. Returns null for anything unusable. */
function normalizePick(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const source = payload.source;
  const target = payload.target;
  if (!source || typeof source.origin !== 'string' || !target || typeof target !== 'object') return null;
  if (!/^https?:\/\//i.test(source.origin)) return null;
  const role = clean(target.role_computed || target.role || '', 40).toLowerCase();
  const name = clean(target.accessible_name || '', MAX_NAME);
  const urlPath = typeof target.href_path === 'string' && target.href_path.startsWith('/') ? clean(target.href_path, MAX_PATH) : undefined;
  // S2 (RU-2): stable attributes (id when it does not look generated, form-control name, test id, aria-label)
  const attrs = {};
  const id = clean(target.dom_id || '', 120);
  if (id && !VOLATILE_ID.test(id)) attrs.id = id;
  const nameAttr = clean(target.name || '', 120);
  if (nameAttr) attrs.nameAttr = nameAttr;
  const testId = clean(target.test_id || '', 120);
  if (testId) attrs.testId = testId;
  const ariaLabel = clean(target.aria_label || '', 120);
  if (ariaLabel) attrs.ariaLabel = ariaLabel;
  // W-GAPS-C (8.2 / N13): what the control did when the person picked it: where its form posts / its link points (origin + path) and the form's field set. An Allow rule saved from this pick
  // matches only a control that still does the same (policy/element-rules.ts); a redesign behind the same label is not the control that was allowed.
  const form = target.form && typeof target.form === 'object' ? target.form : null;
  if (form && typeof form.destination_origin === 'string' && typeof form.destination_path === 'string') attrs.formAction = clean(String(form.destination_origin) + String(form.destination_path), 300).toLowerCase();
  const fieldSet = form && Array.isArray(form.fields) ? fieldSetFingerprint(form.fields) : undefined;
  if (fieldSet) attrs.fieldSet = fieldSet;
  const hrefTarget = typeof target.href_target === 'string' && /^https?:\/\//i.test(target.href_target) ? clean(target.href_target, 300).toLowerCase() : undefined;
  if (hrefTarget) attrs.hrefTarget = hrefTarget;
  const hasAttrs = Object.keys(attrs).length > 0;
  // what identifies the element itself (the bindings above only say what it did): an unnamed button in a form is still "nothing but the role"
  const hasStable = Boolean(attrs.id || attrs.nameAttr || attrs.testId || attrs.ariaLabel);
  if (!role && !name && !urlPath && !hasAttrs) return null;
  const rect = target.rect && typeof target.rect === 'object' ? { x: target.rect.x | 0, y: target.rect.y | 0, width: target.rect.width | 0, height: target.rect.height | 0 } : undefined;
  return {
    origin: String(source.origin),
    role: role || 'generic',
    name,
    ...(urlPath ? { urlPath } : {}),
    ...(hasAttrs ? { attrs } : {}),
    // S2 (RU-2): false = nothing but the role identifies it; the Rules UI refuses to save such a pick (it would match every element of the role)
    identifiable: Boolean(name || urlPath || hasStable),
    tag: typeof target.tag === 'string' ? target.tag : 'other',
    ...(rect ? { rect } : {}),
    profileId: typeof source.profile_id === 'string' ? source.profile_id : undefined,
    tabId: typeof source.tab_id === 'string' ? source.tab_id : undefined,
  };
}

function createElementPicker({ WebContentsView, session, getWindow }) {
  let currentSource = null;
  const picker = createTargetPicker({
    WebContentsView,
    session,
    getWindow,
    resolveSource: () => (currentSource ? currentSource() : null),
  });

  async function pick({ resolveSource, admissible } = {}) {
    if (typeof resolveSource !== 'function') throw new Error('TARGET_SOURCE_UNAVAILABLE');
    if (picker.active) throw new Error('TARGET_SELECTION_ACTIVE');
    currentSource = resolveSource;
    try {
      const held = await picker.choose(typeof admissible === 'function' ? admissible : () => true);
      try {
        const result = normalizePick(held.payload);
        if (!result) throw new Error('TARGET_METADATA_UNSUPPORTED');
        return result;
      } finally {
        // The legacy flow keeps the hold until a receipt is written; a rule pick has no receipt, so release at once.
        held.release();
      }
    } finally {
      currentSource = null;
    }
  }

  return {
    pick,
    cancel: (reason) => picker.cancel(reason),
    place: () => picker.place(),
    get active() {
      return picker.active;
    },
  };
}

module.exports = { createElementPicker, normalizePick, fieldSetFingerprint };
