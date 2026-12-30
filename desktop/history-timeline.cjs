'use strict';
// The page timeline on Back and Forward (Beta 14.6): the tab's whole history, first page to last forward page, and how to go to one of its stops.
//
// A tab's history is Acira's own list (tab.history), which holds the app pages (acira://) and, merged into it, each stretch of web pages as the page
// view's own history has it (runtime/core.ts nativeHistory). The rows are that list, with the stretch the tab is on taken from the page view itself, so each
// of its stops carries the page's title and can be reached with the view's own history (goToIndex, as the swipe list does: swipe-nav.cjs historyRows).
// A stop outside that stretch (the other side of an app page) is reached the way Back and Forward cross one: the tab's own history, by that many steps.
const MAX_ROWS = 120;   // Chromium keeps at most 50 entries a view; app pages come on top
const appPage = url => String(url || '').startsWith('acira://');

/**
 * state: {history, historyIndex, contentKind}; view: {entries, active} (the page view's navigationHistory.getAllEntries() and getActiveIndex()) or null.
 * Returns {rows, current} (current = the index in rows of the page on screen), each row {url, title, app (index in tab.history) | native (index in the view's entries)}. Pure.
 */
function timelineRows(tab, view) {
  const history = Array.isArray(tab?.history) ? tab.history.map(String) : [];
  const at = Number.isInteger(tab?.historyIndex) && tab.historyIndex >= 0 && tab.historyIndex < history.length ? tab.historyIndex : history.length - 1;
  if (!history.length) return {rows: [], current: -1};
  const entries = Array.isArray(view?.entries) ? view.entries : [];
  const active = Number.isInteger(view?.active) && view.active >= 0 && view.active < entries.length ? view.active : -1;
  const titles = new Map();
  for (const entry of entries) if (entry?.url && entry.title) titles.set(String(entry.url), String(entry.title));
  const appRow = index => ({url: history[index], title: titles.get(history[index]) || '', app: index});
  let rows, current;
  if (tab.contentKind === 'web' && active >= 0 && !appPage(history[at])) {
    let start = at, end = at + 1;
    while (start > 0 && !appPage(history[start - 1])) start--;
    while (end < history.length && !appPage(history[end])) end++;
    const before = [], after = [];
    for (let i = 0; i < start; i++) before.push(appRow(i));
    for (let i = end; i < history.length; i++) after.push(appRow(i));
    const own = entries.map((entry, index) => ({url: String(entry?.url || ''), title: String(entry?.title || ''), native: index})).filter(row => row.url);
    const here = own.findIndex(row => row.native === active);
    if (here < 0) return {rows: history.map((_, index) => appRow(index)), current: at};
    rows = [...before, ...own, ...after];
    current = before.length + here;
  } else {
    rows = history.map((_, index) => appRow(index));
    current = at;
  }
  // A very long list keeps the stops around the page on screen.
  if (rows.length > MAX_ROWS) {
    const from = Math.max(0, Math.min(current - Math.floor(MAX_ROWS / 2), rows.length - MAX_ROWS));
    rows = rows.slice(from, from + MAX_ROWS);
    current -= from;
  }
  return {rows, current};
}

/** Is there anything to show: a page behind or ahead of the one on screen? (The same test the buttons themselves use to be on or off, plus the app's own list.) */
function hasTimeline(tab) {
  return Boolean(tab && ((Array.isArray(tab.history) && tab.history.length > 1) || tab.canGoBack || tab.canGoForward));
}

/**
 * How to go to rows[index], for a list made now from the tab and its view: {kind:'here'} (the page on screen), {kind:'view', index} (the view's own history),
 * {kind:'tab', direction, steps} (the tab's own history), or {kind:'stale'} when the list has changed under the person (the row is gone or is another address).
 */
function routeTo(tab, view, index, url) {
  const {rows, current} = timelineRows(tab, view);
  const row = Number.isInteger(index) ? rows[index] : undefined;
  if (!row || row.url !== url) return {kind: 'stale'};
  if (index === current) return {kind: 'here'};
  if (row.native !== undefined) return {kind: 'view', index: row.native};
  const steps = row.app - tab.historyIndex;
  return steps ? {kind: 'tab', direction: steps < 0 ? -1 : 1, steps: Math.abs(steps)} : {kind: 'here'};
}

/**
 * The two requests the interface makes (acira:service): 'history.timeline' {tabId} for the rows, 'history.go' {tabId, index, url, newTab?} to go to one (or to open it in a
 * background tab beside this one). deps: tabOf(id), contentsOf(id) (the tab's page view contents, or null), visits() (the browsing history, for titles), activeTabId(), dispatch(action).
 * nameOf(title), when given, is the name as it may be shown (Privacy mode). Nothing is kept: every answer is made from the tab as it is now, and a row is only used when it is still the same address in the same place.
 */
function serve(request, deps) {
  const tab = typeof request.tabId === 'string' ? deps.tabOf(request.tabId) : undefined;
  const viewOf = contents => {
    try { if (!contents || contents.isDestroyed()) return null; const own = contents.navigationHistory; return {entries: own.getAllEntries(), active: own.getActiveIndex()}; } catch { return null; }
  };
  if (request.type === 'history.timeline') {
    if (!tab) return {timeline: {tabId: String(request.tabId || ''), rows: [], current: -1}};
    const {rows, current} = timelineRows(tab, viewOf(deps.contentsOf(tab.id)));
    const visits = deps.visits() || [];
    return {timeline: {tabId: tab.id, current, rows: rows.map(row => {
      // an address in another stretch of the list has no title in the page view: the one the history kept for this profile
      const title = row.title || (appPage(row.url) ? '' : visits.find(visit => visit.url === row.url && visit.browserProfileId === tab.browserProfileId)?.title || '');
      return {url: row.url, title: String(deps.nameOf ? deps.nameOf(title) : title).slice(0, 300)};
    })}};
  }
  if (!tab) return {went: false};
  const contents = deps.contentsOf(tab.id);
  const route = routeTo(tab, viewOf(contents), request.index, request.url);
  if (route.kind === 'stale') return {went: false};
  if (request.newTab === true) {
    deps.dispatch({type: 'tab.new', url: request.url, background: true, afterId: tab.id, browserProfileId: tab.browserProfileId, ...(tab.privacy ? {privacy: tab.privacy} : {})});
    return {went: true};
  }
  if (route.kind === 'here') return {went: true};
  if (deps.activeTabId() !== tab.id) deps.dispatch({type: 'tab.select', id: tab.id});
  if (route.kind === 'view') contents.navigationHistory.goToIndex(route.index);
  else deps.dispatch({type: 'tab.history', direction: route.direction, steps: route.steps});
  return {went: true};
}

module.exports = {MAX_ROWS, timelineRows, hasTimeline, routeTo, serve};
