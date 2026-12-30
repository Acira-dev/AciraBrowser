// This measured fixture describes the incoming Windows menu.
Object.assign(globalThis,{window:{acira:{platform:'win32'}}});
import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { defaultMenuLayout, isDefaultMenuLayout, menuHeight, menuItemGroups, menuItemLabel, menuSections, moveMenuItem, moveMenuItemToList, normalizeMenuLayout, platformMenuLayout, readMenuLayout, reorderMenuList, savedMenuLayout, setMenuItemHidden, setMenuLayout, type MenuLayout } from '../src/ui/menuPrefs';
import { menuDense, menuDenseHeight, menuDensityFor, menuFullHeight, menuSnugHeight, menuTightHeight, menuLayoutRows, popupNaturalHeight, submenuHeaderHeight } from '../src/ui/popup';
import type { BrowserSnapshot } from '../src/runtime/types';

/** The Acira account's row, first in the menu, and its hairline. */
const ACCOUNT = 30 + 9;
/** More tools: the 454px it had, the row that copies a profile and its hairline (Beta 15.1). */
const MORE = 454 + 30 + 9;
const state = { activeTabId: 'a', tabs: [{ id: 'a', contentKind: 'web', browserProfileId: '' }], bookmarks: [], downloads: [], browserProfiles: [{}] } as unknown as BrowserSnapshot;

test('the default composition is 622px for the main menu (the measured 592px and, Beta 15, the Passwords row; Beta 15.1 moved the transfer row to More tools), More tools with both new rows (Seamless is its own toggle beside Focus, R3-68; Beta 14 R added Take screenshot and S added Zap element, page tools beside Print and Save page)', () => {
  assert.equal(menuHeight(defaultMenuLayout, 'main'), 592 + 30, 'Passwords is one more 30px row in the library group: no new hairline');
  assert.equal(menuHeight(defaultMenuLayout, 'more'), MORE, 'Beta 14: the Task manager row beside Developer tools; Beta 15.1: "Move or copy this profile…" at the foot, a group of its own, so one row and one hairline');
  assert.equal(menuHeight(defaultMenuLayout, 'main', 26), 520 + 26, 'the dense menu at 26px rows: 520px and the Passwords row');
  assert.equal(popupNaturalHeight('menu', state), 592 + 30 + 3 * 30 + ACCOUNT, 'the account row, plus the Layout rows: View, Tabs and Layout settings… (R4-16, R4-19; Sidebar mode is a Tabs answer, not a row of its own)');
  assert.equal(popupNaturalHeight('more-tools', state), MORE);
});

test('every row is in exactly one list and the default layout is stable under normalising', () => {
  const layout = normalizeMenuLayout(undefined);
  assert.deepEqual(layout, defaultMenuLayout);
  assert.equal(isDefaultMenuLayout(layout), true);
  const all = [...layout.main, ...layout.more, ...layout.hidden];
  assert.equal(new Set(all).size, all.length);
  assert.equal(all.length, 32);
});

test('normalising drops unknown rows, keeps the first of a duplicate and puts missing rows back where they belong', () => {
  const messy = normalizeMenuLayout({ main: ['history', 'nope', 'newTab', 'history'], more: ['history', 'vpn'], hidden: ['rewind'] });
  assert.equal(messy.main[0], 'history');
  assert.ok(messy.main.indexOf('newTab') > messy.main.indexOf('history'), 'the saved order is kept');
  assert.equal(messy.main[1], 'recentlyClosed', 'a missing row lands after its nearest default predecessor');
  assert.equal(messy.more.includes('history' as never), false);
  assert.equal(messy.hidden.join(), 'rewind');
  assert.deepEqual(messy.more, defaultMenuLayout.more, 'a lone saved row sits among its restored neighbours');
  const all = [...messy.main, ...messy.more, ...messy.hidden];
  assert.equal(all.length, 32, 'every row is accounted for');
  assert.deepEqual(normalizeMenuLayout(null), defaultMenuLayout);
  assert.deepEqual(normalizeMenuLayout('x'), defaultMenuLayout);
});

test('reorder, move between lists, hide and show', () => {
  let layout: MenuLayout = defaultMenuLayout;
  layout = moveMenuItem(layout, 'history', -1);
  assert.deepEqual(layout.main.slice(11, 13), ['history', 'bookmarks']);
  assert.equal(moveMenuItem(layout, 'newTab', -1), layout, 'the first row cannot move up');
  layout = reorderMenuList(layout, 'main', [...layout.main].reverse());
  assert.equal(layout.main[0], 'passwords', 'reversed: the last row of the menu is Passwords');
  assert.equal(layout.main[1], 'downloads');
  layout = moveMenuItemToList(layout, 'downloads', 'more');
  assert.equal(layout.main.includes('downloads'), false);
  assert.ok(layout.more.includes('downloads'));
  layout = setMenuItemHidden(layout, 'rewind', true);
  assert.deepEqual(layout.hidden, ['rewind']);
  assert.equal([...layout.main, ...layout.more].includes('rewind'), false);
  layout = setMenuItemHidden(layout, 'rewind', false);
  assert.deepEqual(layout.hidden, []);
  assert.ok(layout.main.includes('rewind'), 'a shown row returns to the list it came from');
  assert.equal(isDefaultMenuLayout(layout), false);
});

test('a hairline is drawn wherever the group changes, and the popup height follows the count (R3-43)', () => {
  const sections = menuSections(['newTab', 'newPrivateTab', 'history', 'newWindow']);
  assert.deepEqual(sections.map(section => section.length), [2, 1, 1], 'groups: tabs, library, windows');
  const hideTor = setMenuItemHidden(setMenuItemHidden(defaultMenuLayout, 'newTorTab', true), 'newTorWindow', true);
  assert.equal(menuHeight(hideTor, 'main'), 592 + 30 - 2 * 30, 'two fewer rows, same separators');
  const moved = moveMenuItemToList(defaultMenuLayout, 'downloads', 'more');
  assert.equal(menuHeight(moved, 'main'), 592, 'Downloads leaves, Passwords stays: 622 - 30');
  assert.equal(menuHeight(moved, 'more'), MORE + 30, 'it joins the row of its own kind at the foot: one row more, no new hairline');
  const empty: MenuLayout = { main: [], more: [], hidden: [...defaultMenuLayout.main, ...defaultMenuLayout.more] };
  assert.equal(menuHeight(empty, 'main'), 16 + 30, 'with nothing in More tools its row is not drawn; Settings stays');
  assert.equal(menuHeight({ ...defaultMenuLayout, more: [] }, 'more'), 16);
});

test('a submenu opened from the menu starts with a back row: More tools and Downloads gain one, the others already have a title bar', () => {
  assert.equal(popupNaturalHeight('more-tools', state, { parent: 'menu' }), MORE + submenuHeaderHeight);
  assert.equal(popupNaturalHeight('downloads', state, { parent: 'menu' }), popupNaturalHeight('downloads', state) + submenuHeaderHeight);
  assert.equal(popupNaturalHeight('bookmarks', state, { parent: 'menu' }), popupNaturalHeight('bookmarks', state));
  assert.equal(popupNaturalHeight('recent-closed', state, { parent: 'menu' }), popupNaturalHeight('recent-closed', state), 'Recently closed keeps its title bar: the back row replaces the title');
  assert.equal(popupNaturalHeight('menu', state, { parent: 'menu' }), 592 + 30 + 3 * 30 + ACCOUNT);
});

test('a layout saved before Recently closed replaced "Reopen closed tab" keeps that row\'s place and choice', () => {
  const moved = normalizeMenuLayout({ main: ['newTab', 'reopen', 'history'], more: ['allTabs'], hidden: [] });
  const order = ['newTab', 'recentlyClosed', 'history'].map(id => (moved.main as string[]).indexOf(id));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], 'the saved place is kept under the new id');
  assert.equal(moved.main.filter(id => id === 'recentlyClosed').length, 1);
  assert.equal((moved.main as string[]).includes('reopen'), false);
  const hidden = normalizeMenuLayout({ main: ['newTab'], more: [], hidden: ['reopen'] });
  assert.deepEqual(hidden.hidden, ['recentlyClosed'], 'a hidden row stays hidden');
  const both = normalizeMenuLayout({ main: ['reopen', 'recentlyClosed'] });
  assert.equal(both.main.filter(id => id === 'recentlyClosed').length, 1, 'the old and new id never both appear');
  const all = [...both.main, ...both.more, ...both.hidden];
  assert.equal(new Set(all).size, 32);
  assert.ok(defaultMenuLayout.main.includes('recentlyClosed') && !(defaultMenuLayout.main as string[]).includes('reopen'), 'the default layout carries the new row');
});

test('R4-16 + R4-19: the Layout rows ride with the page group and the menu still fits without scrolling', () => {
  assert.equal(menuLayoutRows(defaultMenuLayout.main), 3, 'View, Tabs and Layout settings… (Sidebar mode is a Tabs answer, not a row)');
  assert.equal(menuLayoutRows(defaultMenuLayout.main.filter(id => !['find', 'zoom', 'split'].includes(id))), 0, 'no page group, no rows');
  assert.equal(menuFullHeight, popupNaturalHeight('menu', state));
  // 1080p at 150% (about 680 CSS px of window): since the account's row the 26px rows no longer fit there, and the tight ones do.
  assert.equal(menuDense(680), true);
  assert.equal(menuSnugHeight, 16 + 23 * 28 + 5 * 9, 'one step down first: 28px rows');
  assert.equal(menuDenseHeight, 16 + 23 * 26 + 5 * 9, 'twenty-three rows and five hairlines');
  assert.equal(menuTightHeight, 16 + 23 * 23 + 5 * 5, 'the tight rows are 23px');
  const button = { x: 1200, y: 4, width: 28, height: 28 };   // the toolbar's own button: the menu may take what is left under it (628 px, measured in the app)
  assert.equal(menuDensityFor(state, 680, button), 'tight');
  assert.ok(32 + menuTightHeight + 20 + 24 <= 680, 'and the Sidebar row, where there is one, fits too');
  assert.equal(menuDensityFor(state, 84 + menuDenseHeight + 20), 'compact', 'no tighter than it has to be');
  assert.equal(menuDensityFor(state, 84 + menuSnugHeight + 20), 'snug', 'a window a little too short for the 30px rows (Beta 15.1)');
  assert.equal(menuDensityFor(state, 84 + menuFullHeight + 20), undefined);
});

test('Beta 15.1: "Move or copy this profile to another computer…" rests at the foot of More tools, a group of its own, and the main menu ends with Passwords', () => {
  assert.equal(menuItemGroups.transfer, 'library');
  assert.equal(defaultMenuLayout.main.includes('transfer' as never), false, 'a profile syncs with the account now: the row left the main menu');
  assert.equal(defaultMenuLayout.more.at(-1), 'transfer');
  assert.equal(menuItemLabel('transfer'), 'Move or copy this profile to another computer…', 'the customizer lists it by the menu\'s own words');
  assert.deepEqual(menuSections(defaultMenuLayout.main).at(-1), ['bookmarks', 'history', 'recentlyClosed', 'rewind', 'downloads', 'passwords']);
  assert.deepEqual(menuSections(defaultMenuLayout.more).at(-1), ['transfer']);
  assert.equal(menuSections(defaultMenuLayout.main).length, 4, 'the four sections the main menu always had: tabs, windows, page, library');
});

test('a menu saved before 15.1 gives the row to More tools once; a place chosen since then stays, and nothing else moves', () => {
  const before = { main: ['newTab', 'history', 'downloads', 'passwords', 'transfer', 'zoom'], more: ['vpn', 'print'], hidden: ['rewind'] };
  const now = savedMenuLayout(before), whole = normalizeMenuLayout(before);
  assert.equal(now.more.at(-1), 'transfer');
  assert.deepEqual(now.main, whole.main.filter(id => id !== 'transfer'), 'the person\'s own order of every other row is kept');
  assert.deepEqual(now.more.slice(0, -1), whole.more);
  assert.deepEqual(now.hidden, ['rewind']);
  assert.deepEqual(savedMenuLayout({ ...before, v: 2 }), whole, 'saved by 15.1: the person\'s own choice');
  assert.deepEqual(savedMenuLayout({ main: ['newTab'], more: [], hidden: ['transfer'] }).hidden, ['transfer'], 'a hidden row stays hidden');
  const stock = { main: [...defaultMenuLayout.main, 'transfer'], more: defaultMenuLayout.more.filter(id => id !== 'transfer'), hidden: [] };
  assert.equal(isDefaultMenuLayout(savedMenuLayout(stock)), true, 'the stock menu of Beta 15, saved whole, is the stock menu of 15.1');
  for (const broken of [undefined, null, 'x', { v: 'two' }, { v: 2 }]) assert.deepEqual(savedMenuLayout(broken), defaultMenuLayout);
});

test('the saved record says it is from 15.1, and Beta 15 still reads it', () => {
  const store = new Map<string, string>(), win = (globalThis as any).window, had = (globalThis as any).localStorage;
  (globalThis as any).localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } };
  win.dispatchEvent = () => true;
  try {
    store.set('acira-menu-layout:a', JSON.stringify({ main: ['newTab', 'transfer'], more: [], hidden: [] }));
    assert.equal(readMenuLayout('a').main.includes('transfer'), false, 'the old record: the row is in More tools');
    assert.equal(JSON.parse(store.get('acira-menu-layout:a')!).v, undefined, 'and reading writes nothing');
    setMenuLayout(moveMenuItemToList(readMenuLayout('a'), 'transfer', 'main'), 'a');
    assert.ok(readMenuLayout('a').main.includes('transfer'), 'put back by hand it stays');
    const raw = JSON.parse(store.get('acira-menu-layout:a')!);
    assert.equal(raw.v, 2);
    assert.deepEqual(normalizeMenuLayout(raw), readMenuLayout('a'), 'the version is one more field, which the older reader leaves out');
  } finally { (globalThis as any).localStorage = had; delete win.dispatchEvent; }
});

test('a layout saved before the Passwords row existed gets it after Downloads, or after the nearest row it does have', () => {
  const reordered = normalizeMenuLayout({ main: ['downloads', 'newTab', 'history'], more: ['allTabs'], hidden: [] });
  assert.equal(reordered.main[reordered.main.indexOf('downloads') + 1], 'passwords', 'beside Downloads, wherever the person put it');
  const away = normalizeMenuLayout({ main: ['newTab', 'history', 'rewind'], more: ['downloads', 'allTabs'], hidden: [] });
  assert.equal(away.main[away.main.indexOf('rewind') + 1], 'passwords', 'Downloads moved to More tools: it follows the nearest default row still in the menu');
  assert.ok(away.more.includes('downloads'));
  assert.ok(away.more.includes('transfer'), 'and the row that copies a profile is in More tools');
});

test('the transfer row hides, moves and comes back like any other row of the customizer', () => {
  let layout: MenuLayout = setMenuItemHidden(defaultMenuLayout, 'transfer', true);
  assert.deepEqual(layout.hidden, ['transfer']);
  assert.equal([...layout.main, ...layout.more].includes('transfer'), false);
  assert.equal(menuHeight(layout, 'more'), 454, 'a hidden row is not counted, nor its hairline');
  layout = setMenuItemHidden(layout, 'transfer', false);
  assert.deepEqual(layout.hidden, []);
  assert.equal(layout.more.at(-1), 'transfer', 'shown again where it was, in More tools');
  layout = moveMenuItemToList(layout, 'transfer', 'main');
  assert.deepEqual(layout.main.slice(-2), ['passwords', 'transfer'], 'moved to the main menu it lands beside its group');
  layout = moveMenuItem(layout, 'transfer', -1);
  assert.deepEqual(layout.main.slice(-2), ['transfer', 'passwords'], 'reordered by one place');
  layout = moveMenuItemToList(layout, 'transfer', 'more');
  assert.equal(layout.main.includes('transfer' as never), false);
  assert.equal(layout.more.at(-1), 'transfer', 'More tools has no library row, so it lands at the foot');
  assert.deepEqual(normalizeMenuLayout(layout), layout, 'and the choice survives normalising');
});

test('a private or Tor window never draws or counts the transfer row, wherever the person put it', () => {
  const blocked = platformMenuLayout(defaultMenuLayout, true);
  assert.equal(blocked.more.includes('transfer' as never), false);
  assert.equal(menuHeight(blocked, 'more'), 454, 'the row and its hairline are not counted either');
  assert.equal(platformMenuLayout(defaultMenuLayout, false), defaultMenuLayout, 'an ordinary window keeps the very same layout');
  assert.equal(platformMenuLayout(defaultMenuLayout), defaultMenuLayout, 'and so does a caller that does not say');
  const moved = moveMenuItemToList(defaultMenuLayout, 'transfer', 'main');
  assert.equal(platformMenuLayout(moved, true).main.includes('transfer' as never), false, 'also from the main menu');
  assert.equal(platformMenuLayout(moved, false).main.at(-1), 'transfer');
  const hidden = setMenuItemHidden(defaultMenuLayout, 'transfer', true);
  assert.deepEqual(platformMenuLayout(hidden, true).hidden, [], 'the customizer\'s hidden list is the person\'s own; a blocked window does not list it');
});

test('Beta 15: Passwords is a row of the main menu beside History and Downloads, opening Settings › Passwords; a layout saved before it gets it after Downloads', () => {
  assert.equal(menuItemGroups.passwords, 'library');
  assert.equal(menuItemLabel('passwords'), 'Passwords');
  assert.ok(defaultMenuLayout.main.indexOf('passwords') > defaultMenuLayout.main.indexOf('history'));
  const old = normalizeMenuLayout({ main: defaultMenuLayout.main.filter(id => id !== 'passwords'), more: defaultMenuLayout.more, hidden: [] });
  assert.deepEqual(old, defaultMenuLayout, 'a stock layout saved before the row exists comes back exactly, with the row');
  assert.deepEqual(normalizeMenuLayout({ main: ['newTab'], more: [], hidden: ['passwords'] }).hidden, ['passwords'], 'hidden stays hidden');
  const menu = fs.readFileSync(new URL('../src/components/BrowserMenu.tsx', import.meta.url), 'utf8');
  assert.match(menu, /passwords:row\(t\('section\.passwords'\),KeyRound,\(\)=>p\.openSettingsAt\?\.\(\{section:'Passwords'\}\)\),/, 'the same page as Settings › Passwords');
  assert.match(fs.readFileSync(new URL('../src/features/BrowserSettings.tsx', import.meta.url), 'utf8'), /browsing = \[[^\]]*"Passwords"/, 'Passwords is a Settings section of that name');
});
