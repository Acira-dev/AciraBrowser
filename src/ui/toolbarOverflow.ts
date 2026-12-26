import { useLayoutEffect } from 'react';
import type { ToolbarItemId } from './toolbarPrefs';
import { compactLeadFloor, fitMetrics, fitToolbar, hideOrder, type FitItem } from './toolbarFit';

const px = (value: string) => Number.parseFloat(value) || 0;
const FIT = 'data-fit-hidden', REFIT = 'acira-toolbar-refit';
const shown = (node: Element) => getComputedStyle(node).display !== 'none';
const sideBy = (nodes: Element[], gap: number) => nodes.reduce((sum, node) => sum + node.getBoundingClientRect().width, 0) + Math.max(0, nodes.length - 1) * gap;

/** A row whose width changes without a render (the sidebar's drag or its slide, a zoom change) asks for a new fit. The
 * observer adopts each toolbar the first time a check meets it, so a row that mounts late is watched too. */
let watcher: ResizeObserver | undefined, watchFrame = 0;
function watch(toolbar: Element) {
  if (typeof ResizeObserver !== 'function') return;
  watcher ??= new ResizeObserver(() => { cancelAnimationFrame(watchFrame); watchFrame = requestAnimationFrame(() => dispatchEvent(new Event(REFIT))); });
  watcher.observe(toolbar);
}

/** Toolbar fit (ui/toolbarFit.ts): the row is [leading] [address] [actions] [caption buttons]. Measure the real row, ask the
 * pure model what must leave so the address field keeps a sane minimum, and mark those controls `data-fit-hidden`
 * (CSS hides them; the » below then gathers them). The Acira menu and the caption buttons never move.
 * Runs in the frame after a change, once per distinct width/content (a signature on the row skips repeats). */
function fitRow(toolbar: HTMLElement) {
  // Sidebar mode's morph moves the row's width for a few hundred ms: it is fitted once, when the morph has settled.
  if (document.documentElement.hasAttribute('data-sm-morph')) return;
  // Sidebar + address: the row is the block in the sidebar, which is not fitted (address-in-sidebar.css: every button has its place there, and what is marked is SHOWN). A mark left from the bar must not
  // travel into it: with the interface at 150 % the bar had hidden Home and the tab overview for want of room, and the block then showed both, Home under the sidebar button at Narrow and the tab overview
  // where the window's buttons are (D82; after a switch and with Reduce motion alike). The block carries no marks.
  if (toolbar.closest('.browser-root.addr-side')) { for (const node of toolbar.querySelectorAll(`[${FIT}], [data-agent-compact]`)) { node.removeAttribute(FIT); node.removeAttribute('data-agent-compact'); } delete toolbar.dataset.fitKey; return; }
  const actions = toolbar.querySelector<HTMLElement>(':scope > .toolbar-actions');
  const leading = toolbar.querySelector<HTMLElement>(':scope > .acira-leading-controls');
  if (!actions || !leading || !toolbar.getClientRects().length) return;
  const style = getComputedStyle(toolbar), grid = style.display === 'grid';
  const space = toolbar.querySelector<HTMLElement>(':scope > .compact-caption-space');
  const caption = space && shown(space) ? space.getBoundingClientRect().width : 0;
  const reserve = grid ? px(getComputedStyle(actions).marginRight) : 0;
  const inner = toolbar.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - reserve;
  const gap = px(style.columnGap) || 12;
  const overview = leading.querySelector<HTMLElement>('.toolbar-tab-overview'), home = leading.querySelector<HTMLElement>('[data-toolbar-item="home"]');
  const children = [...actions.children] as HTMLElement[];
  const candidates = children.filter(node => node.hasAttribute('data-toolbar-item') || node.classList.contains('native-extension-actions') || node.classList.contains('toolbar-sites'));
  // What the answer depends on, plus how many controls are marked right now (a re-created button loses its mark).
  const signature = () => [Math.round(toolbar.clientWidth * 10), grid ? toolbar.querySelectorAll('.acira-compact-tab').length > 1 : '', Math.round(caption * 10), Math.round(reserve), grid ? 'g' : 'f', children.map(node => node.className + node.getAttribute('data-toolbar-item') + (node.getAttribute('data-count') ?? '')).join(','), leading.querySelectorAll('button').length, overview ? 1 : 0, home ? 1 : 0, toolbar.style.getPropertyValue('--fit-lead') ? 1 : 0, toolbar.querySelectorAll('[data-fit-hidden]').length].join('|');
  if (toolbar.dataset.fitKey === signature()) return;
  // Measure the natural row: clear last answer, then see what the CSS shows and how wide it is.
  for (const node of [...candidates, ...(overview ? [overview] : []), ...(home ? [home] : [])]) node.removeAttribute(FIT);
  // AF: the side panel sites' icons that left on the last pass come back for the measure too.
  for (const node of toolbar.querySelectorAll(':scope > .toolbar-actions > .toolbar-sites > [data-fit-hidden]')) node.removeAttribute(FIT);
  const items: FitItem[] = [], fixed: number[] = [fitMetrics.control];
  const present = new Map<string, HTMLElement>();
  for (const node of candidates) {
    if (!shown(node)) continue;
    const pinned = node.classList.contains('native-extension-actions'), sites = node.classList.contains('toolbar-sites');
    const id = pinned ? 'pinned' : sites ? 'sites' : node.getAttribute('data-toolbar-item') || '';
    const width = pinned ? node.getBoundingClientRect().width : fitMetrics.control;
    if (!width) continue;
    if (!id || !hideOrder.includes(id)) { fixed.push(width); continue; }
    // The pinned extension buttons leave first, and for the field's comfort: they never take it below `addressComfort` (ui/toolbarFit.ts).
    items.push({ id, width, ...(pinned ? { room: fitMetrics.addressComfort } : {}), ...(sites ? { room: fitMetrics.addressComfort, slots: { count: node.querySelectorAll(':scope > [data-slot]').length, plus: !!node.querySelector(':scope > .toolbar-site-add') } } : {}) }); present.set(id, node);
  }
  // Round 101 (N1): the labelled Agent button. Its word is the first thing to go when the row is tight (ui/toolbarFit.ts `agent`); the width WITH the word comes from the label's text, not from the button, which may be half way through its 120/160 ms change.
  const agentButton = children.find(node => node.matches('.icon-button:has(.acira-agent-badge:not([data-hidden=true]))') && shown(node)) ?? null;
  const agentLabel = agentButton?.querySelector<HTMLElement>('.acira-agent-label') ?? null;
  // R101 final (founder rule: the word folds FIRST): below 1000 px the browser's own rule hides every toolbar action but the last by CSS (frost-preview.css), so the row is already narrow whatever the fit's arithmetic says: an action that is in the row but not shown there means the word has gone too.
  const narrowRuleHid = !!agentButton && window.matchMedia('(max-width: 1000px)').matches && candidates.some(node => node.hasAttribute('data-toolbar-item') && !shown(node));
  const agent = agentButton && agentLabel ? { full: fitMetrics.agentFixed + Math.ceil(agentLabel.scrollWidth), collapsed: fitMetrics.control, ...(narrowRuleHid ? { tight: true } : {}) } : undefined;
  for (const node of children) {
    if (node === agentButton && agent) continue;
    if (candidates.includes(node) || node.classList.contains('toolbar-menu-control') || !shown(node) || node.matches('.toolbar-overflow,.toolbar-overflow-profile')) continue;
    const width = node.getBoundingClientRect().width;
    if (width) fixed.push(width);
  }
  const navGap = 6;
  const kids = grid ? [...leading.querySelectorAll<HTMLElement>('.compact-navigation > *')].filter(node => shown(node)) : [];
  const leadingWidth = grid
    ? kids.reduce((sum, node) => sum + (node.classList.contains('acira-compact-tabs') ? fitMetrics.stripFolded : node.getBoundingClientRect().width), 0) + Math.max(0, kids.length - 1) * navGap
    : leading.getBoundingClientRect().width;
  // Beta 14 AA: with the one chip of Focus (tabs on top) the tab-list button is the only way to the other tabs, so a tight row folds the chip to its icon and shrinks the address field but never drops the button.
  const single = !!leading.querySelector('.acira-compact-tabs[data-single]');
  const overviewShown = overview && shown(overview) && overview.getBoundingClientRect().width > 0;
  const homeShown = home && shown(home) && home.getBoundingClientRect().width > 0;
  const result = fitToolbar({ inner, caption, gap, leading: leadingWidth, tabViewer: overviewShown && !single ? overview!.getBoundingClientRect().width + navGap : 0, home: homeShown ? home!.getBoundingClientRect().width + 4 : 0, items, fixed, ...(agent ? { agent } : {}) });
  if (agentButton) { if (result.labelCollapsed) agentButton.setAttribute('data-agent-compact', ''); else agentButton.removeAttribute('data-agent-compact'); }
  for (const id of result.hidden) present.get(id)?.setAttribute(FIT, '');
  // AF: the icons beyond the ones that stay (the "+" first, then the last site) leave one at a time; with none left the whole group is hidden above.
  if (result.sites && result.sites.visible > 0 && result.sites.visible < result.sites.count) for (const button of present.get('sites')?.querySelectorAll<HTMLElement>(':scope > [data-slot]') ?? []) if (Number(button.dataset.slot) >= result.sites.visible) button.setAttribute(FIT, '');
  if (result.hidden.includes('home')) home?.setAttribute(FIT, '');
  if (result.dropTabViewer && overview && !single) overview.setAttribute(FIT, '');
  // Compact and Focus: the left column never gets narrower than its controls, and keeps the tab strip at its usable minimum
  // while the address field can make that room (ui/toolbarFit.ts compactLeadFloor); otherwise the strip can fold to its +.
  const strip = kids.some(node => node.classList.contains('acira-compact-tabs'));
  if (grid) toolbar.style.setProperty('--fit-lead', `${Math.ceil(compactLeadFloor(leadingWidth - (result.dropTabViewer && overviewShown ? overview!.getBoundingClientRect().width + navGap : 0), result.address, strip, toolbar.querySelectorAll('.acira-compact-tab').length))}px`);
  toolbar.dataset.fitKey = signature();
  actions.dataset.fitPinned = result.hidden.includes('pinned') ? '1' : '';
}

/** P09 (M): narrow windows hide toolbar buttons (the compact and Focus rows drop Extensions below 1000px, the study's
 * toolbar keeps only its last icon button there). The » overflow gathers whatever its row hides, Chrome-style, so
 * nothing is out of reach in the smallest window. This marks each actions row with the ids of its enabled buttons that
 * are hidden right now (`data-overflow="extensions.history"`); CSS shows » only while the list is not empty, and » opens
 * a menu of exactly those. Re-checked after every render and whenever the window resizes (width rules hide them).
 * Toolbar fit adds the width rule that matters most: a row too narrow for its controls hides the lowest-priority
 * ones (fitRow above), so the address field keeps room and the menu stays on screen.
 * After a render the check waits for the next frame: read inside the commit, getClientRects forced a full style recalc
 * there (a theme switch restyles ~700 elements, then the frame restyled them again: F04's long frame), while in the
 * frame's animation callbacks it shares the one recalc the frame does anyway. */
export function useToolbarOverflow(items: readonly { id: ToolbarItemId; label: string }[]) {
  const key = items.map(item => item.id).join('.');
  useLayoutEffect(() => {
    const mark = () => {
      // One row that cannot be measured never stops the overflow bookkeeping below.
      for (const toolbar of document.querySelectorAll<HTMLElement>('.acira-shell .acira-persistent-toolbar')) { watch(toolbar); try { fitRow(toolbar); } catch (error) { console.error('toolbar fit failed', error); } }
      for (const row of document.querySelectorAll<HTMLElement>('.acira-shell :is(.toolbar-actions,.focus-actions)')) {
        const hiddenIds: string[] = items.filter(item => { const node = row.querySelector(`:scope > [data-toolbar-item="${item.id}"]`); return !!node && !node.getClientRects().length; }).map(item => item.id);
        // Pinned extension buttons that left the row are reached through the Extensions entry, even when the toolbar has no Extensions button.
        if (row.dataset.fitPinned === '1' && !hiddenIds.includes('extensions')) hiddenIds.push('extensions');
        // AF: the side panel sites whose icons the fit took out of the row are rows of the » menu, named by their places in the list, one token for all of them (`sp035`: the 1st, 4th and 6th): a site's own id is 41 characters, and the popup's
        // context may be 120 in all (the "+" has no row: the palette and the menus pin).
        const behind = [...row.querySelectorAll<HTMLElement>(':scope > .toolbar-sites > [data-site-id]')].filter(button => !button.getClientRects().length).map(button => button.dataset.slot).filter(slot => /^\d$/.test(slot ?? ''));
        if (behind.length) hiddenIds.push(`sp${behind.join('')}`);
        // R4-26: Home lives with back and forward; when the fit moves it out, it joins this row's » menu.
        if (row.parentElement?.querySelector(':scope > .acira-leading-controls [data-toolbar-item="home"][data-fit-hidden]')) hiddenIds.unshift('home');
        const hidden = hiddenIds.join('.');
        if (hidden) { if (row.dataset.overflow !== hidden) row.dataset.overflow = hidden; } else if (row.dataset.overflow !== undefined) delete row.dataset.overflow;
      }
    };
    let ran = false;
    const frame = requestAnimationFrame(() => { ran = true; mark(); });
    // A page the window system is not painting (occluded, minimized, mid-restore) gets no animation frames: a timer is the
    // fallback, so the row is fitted for the window it will show when it is next seen.
    const timer = setTimeout(() => { if (!ran) mark(); }, 200);
    addEventListener('resize', mark);
    addEventListener(REFIT, mark);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); removeEventListener('resize', mark); removeEventListener(REFIT, mark); };
  });
  return key;
}
