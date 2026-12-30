import test from 'node:test';
import assert from 'node:assert/strict';
import { MENU_BASE_WIDTH, MENU_WIDTHS, localeMenuWidth, popupGeometry } from '../src/ui/popup';
import { LOCALES } from '../src/i18n/locales';
import type { BrowserSnapshot } from '../src/runtime/types';

// The compact menus are 260 wide (the toolbar menu 300) in English. A language whose longest row (label + shortcut) needs more
// gets a measured width (qa/tab-group-menu-i18n.mjs and qa/context-menus-i18n.mjs print each language's need), so no row is cut
// with an ellipsis.
const codes = new Set(LOCALES.map(locale => locale.code));
const COMPACT: Record<string, number> = { 'tab-context': 260, 'strip-context': 260, 'page-context': 260, 'toolbar-context': 300, 'split-context': 260, 'workspace-context': 240 };
// The Acira menu and the Protection panel are in the table too (an Arabic "Tabs" label and a Japanese note were cut by an ellipsis).
const BASE: Record<string, number> = { ...COMPACT, menu: MENU_BASE_WIDTH, protection: 320, 'workspace-menu': 280, 'more-tools': MENU_BASE_WIDTH };

test('every language-specific menu width is for a real language, wider than the menu it widens, and narrower than the main menu', () => {
  for (const [kind, widths] of Object.entries(MENU_WIDTHS)) {
    assert.ok(kind in BASE, `${kind} has a base width in this test`);
    for (const [code, width] of Object.entries(widths)) {
      assert.ok(codes.has(code as never), `${kind}: ${code} is a shipped language`);
      assert.notEqual(code, 'en', `${kind}: English is the base width, it needs no entry`);
      // 18 Nov 2026: the Acira menu's Sidebar row (three text columns) makes German 410 (qa/menu-fit/rig.mjs); every other kind stays within 360.
      const cap = kind === 'menu' ? 420 : 360;
      assert.ok(width! > BASE[kind] && width! <= cap, `${kind}/${code}: ${width} is between ${BASE[kind]} and ${cap}`);
      assert.equal(width! % 10, 0, `${kind}/${code}: widths are rounded up to 10`);
    }
  }
});

test('English keeps the base widths, and a widened kind gets its width in the geometry', () => {
  for (const [kind, base] of Object.entries(BASE)) assert.equal(localeMenuWidth(kind), 0, `${kind}: tests run in English`);
  const state = { tabs: [], tabGroups: [], settings: {}, windowUi: {}, workspaces: [] } as unknown as BrowserSnapshot;
  const viewport = { width: 1200, height: 800 };
  for (const [kind, base] of Object.entries(COMPACT)) assert.equal(popupGeometry(kind, state, viewport, { x: 100, y: 60, width: 2, height: 2 }, 300).bounds.width, base + 8, `${kind} is ${base} wide in English, and 4 more on each side (Beta 15.1: 8px of room, the rows keep their width)`);
  assert.equal(localeMenuWidth('tab-context', 'de'), 330);
  assert.equal(localeMenuWidth('menu', 'ar'), 360);
  assert.equal(localeMenuWidth('protection', 'ja'), 330);
  // 3 Nov (measured in the app, 13 languages): the workspace menu's "Need other sign-ins for a site?" row and the Protection panel's
  // "Saved for this site" line were cut in German and Russian among others; Russian "Delete workspace" by 1px.
  assert.equal(localeMenuWidth('workspace-menu', 'de'), 340);
  assert.equal(localeMenuWidth('workspace-menu', 'es'), 360);
  assert.equal(localeMenuWidth('workspace-menu', 'ru'), 300);
  assert.equal(localeMenuWidth('protection', 'de'), 330);
  assert.equal(localeMenuWidth('protection', 'ru'), 350);
  assert.equal(localeMenuWidth('workspace-context', 'ru'), 270);
  assert.equal(MENU_BASE_WIDTH, 350, 'English "Move or copy this profile to another computer" needs 340.6');
  assert.equal(localeMenuWidth('menu', 'tr'), 0, 'Turkish "Sekmeler" beside the Top / Sidebar switch holds in the 350 base');
  assert.equal(localeMenuWidth('menu', 'de'), 410, 'German "Seitenleiste" beside the three Sidebar choices (Öffnen, Mini, Ausgeblendet)');
  assert.equal(localeMenuWidth('menu', 'ru'), 360);
  assert.equal(localeMenuWidth('more-tools', 'fr'), 360, 'French "Effacer les données de navigation…"');
  assert.equal(localeMenuWidth('group-context', 'de'), 0, 'the group menu fits 260 in every language');
});
