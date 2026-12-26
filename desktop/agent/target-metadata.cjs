// SPDX-License-Identifier: MIT
// Adapted from apps/desktop/shared/target-metadata.cjs (Acira). Extended with the fixed, observational fields the
// element rules need (computed role, accessible name, link path); still no input values and no caller code.
'use strict';
// Shared fixed observational extractor, moved from Acira target selection.
// No activation, text, input values or caller scripts. Serialized into an isolated world.
function inspectElement(element) {
  const bounded = value => {
    if (value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) throw Error('TARGET_METADATA_UNSUPPORTED');
    return value;
  };
  if (element.getRootNode() !== document || element.closest('[contenteditable="true"]')) throw Error('TARGET_UNSUPPORTED');
  const bounds = element.getBoundingClientRect();
  if (![bounds.x,bounds.y,bounds.width,bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) throw Error('TARGET_UNAVAILABLE');
  const rect = {x:Math.floor(bounds.x),y:Math.floor(bounds.y),width:Math.ceil(bounds.width),height:Math.ceil(bounds.height)};
  if (Object.values(rect).some(value => Math.abs(value) > 16384)) throw Error('TARGET_UNSUPPORTED');
  const kind = element.tagName.toLowerCase(), tag = ['a','button','input','select','textarea','form'].includes(kind) ? kind : 'other';
  const formElement = element.form || (kind === 'form' ? element : element.closest('form'));
  let form = null;
  if (formElement) {
    const controls = Array.from(formElement.elements);
    // Acira rules picker: a big form is still pickable (the form summary is simply omitted); legacy threw here.
    if (controls.length > 64) { form = null; } else {
    const methodValue = (element.getAttribute('formmethod') || formElement.getAttribute('method') || 'get').toLowerCase();
    const method = ['get','post','dialog'].includes(methodValue) ? methodValue : 'unknown';
    const destination = new URL(element.getAttribute('formaction') || formElement.getAttribute('action') || location.href, document.baseURI);
    if (!['https:','http:'].includes(destination.protocol) || destination.username || destination.password || destination.pathname.length > 2048) throw Error('TARGET_DESTINATION_UNSUPPORTED');
    form = {method,destination_origin:destination.origin,destination_path:destination.pathname,has_query:!!(destination.search || destination.hash),fields:controls.map(control => ({name:bounded(control.getAttribute('name')) || '',type:bounded(control.getAttribute('type')) || control.tagName.toLowerCase()}))};
    }
  }
  // ---- Acira additions: what the policy engine matches element rules against (role + accessible name + link path).
  // Fixed program: reads attributes, labels and visible text of the picked element only. Never an input's value.
  const clean = (value, max) => String(value == null ? '' : value).replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const attr = (el, name) => el.getAttribute(name) || '';
  const typeAttr = attr(element, 'type').toLowerCase();
  const explicitRole = attr(element, 'role').trim().toLowerCase().split(/\s+/)[0] || '';
  let implicitRole = 'generic';
  if (kind === 'a' && element.hasAttribute('href')) implicitRole = 'link';
  else if (kind === 'button') implicitRole = 'button';
  else if (kind === 'select') implicitRole = 'combobox';
  else if (kind === 'textarea') implicitRole = 'textbox';
  else if (kind === 'input') {
    if (['button','submit','reset','image'].includes(typeAttr)) implicitRole = 'button';
    else if (typeAttr === 'checkbox') implicitRole = 'checkbox';
    else if (typeAttr === 'radio') implicitRole = 'radio';
    else if (typeAttr === 'search') implicitRole = 'searchbox';
    else if (typeAttr === 'range') implicitRole = 'slider';
    else if (typeAttr === 'number') implicitRole = 'spinbutton';
    else implicitRole = 'textbox';
  } else if (/^h[1-6]$/.test(kind)) implicitRole = 'heading';
  const textOf = el => el.innerText || el.textContent || '';
  let accessibleName = '';
  const labelledby = attr(element, 'aria-labelledby');
  if (labelledby) accessibleName = clean(labelledby.split(/\s+/).map(id => { const n = document.getElementById(id); return n ? textOf(n) : ''; }).join(' '), 120);
  if (!accessibleName) accessibleName = clean(attr(element, 'aria-label'), 120);
  if (!accessibleName && (kind === 'img' || (kind === 'input' && typeAttr === 'image'))) accessibleName = clean(attr(element, 'alt'), 120);
  if (!accessibleName && element.labels && element.labels.length) accessibleName = clean(Array.from(element.labels).map(textOf).join(' '), 120);
  if (!accessibleName && kind === 'input' && ['button','submit','reset'].includes(typeAttr)) accessibleName = clean(attr(element, 'value') || (typeAttr === 'reset' ? 'Reset' : 'Submit'), 120);
  if (!accessibleName && kind !== 'input' && kind !== 'textarea' && kind !== 'select') accessibleName = clean(textOf(element), 120);
  if (!accessibleName) accessibleName = clean(attr(element, 'title') || attr(element, 'placeholder'), 120);
  let hrefPath = null, hrefTarget = null; // W-GAPS-C (8.2): the link's origin + path too, so an Allow rule binds where the link went when it was made
  const link = element.closest('a[href],area[href]');
  if (link) {
    try {
      const target = new URL(link.getAttribute('href'), document.baseURI);
      if (['https:','http:'].includes(target.protocol)) { hrefPath = target.pathname.slice(0, 200); hrefTarget = (target.origin + target.pathname).toLowerCase().slice(0, 300); }
    } catch (error) { hrefPath = null; }
  }
  // S2 (RU-2): stable attributes so an element rule still recognises a relabelled element (test ids, aria-label). Attribute reads only.
  const testId = clean(attr(element, 'data-testid') || attr(element, 'data-test-id') || attr(element, 'data-test') || attr(element, 'data-qa') || attr(element, 'data-cy'), 120);
  const ariaLabel = clean(attr(element, 'aria-label'), 120);
  const domId = clean(attr(element, 'id'), 120);
  const nameAttr = clean(attr(element, 'name'), 120);
  return {tag,role:bounded(element.getAttribute('role')) || '',dom_id:domId || null,name:nameAttr || null,rect,form,unknown_dynamic:true,role_computed:explicitRole || implicitRole,accessible_name:accessibleName,href_path:hrefPath,href_target:hrefTarget,test_id:testId || null,aria_label:ariaLabel || null};
}
module.exports={inspectElement};
