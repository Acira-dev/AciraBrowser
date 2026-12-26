import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { BrowserSnapshot } from '../src/runtime/types';
import { setShownOffer } from '../src/features/easyFiles/layout';
import { measuredPopupKinds, menuDense, menuDenseFor, popupGeometry, popupContentHeight, popupNaturalHeight } from '../src/ui/popup';

// The checked-in measured menu includes the Windows-only Tor row.
Object.assign(globalThis, { window: { acira: { platform: 'win32' } } });
// The measured 'switcher' cases are the names list (Settings > Tabs > While switching, show > Names only); the viewer with pictures has its own layout, checked below (tests/picture-switcher.test.ts).
Object.assign(globalThis, { localStorage: { getItem: (key: string) => key === 'acira-ctrl-tab-show' ? JSON.stringify('names') : null, setItem() {}, removeItem() {} } });

// Heights measured in the real app by qa/b-popup-heights.mjs (re-run it after changing a popup's rows, padding or content).
interface MeasuredCase { kind: string; label: string; measured: number; state: { history?: number; easyFiles?: { pictures: number; downloads: number; multiple?: boolean }; tabs: number; web: boolean; bookmarks: number; downloads: number; profiles: number; recent: number; target?: string; workspaces?: number; parent?: string; /** R3-38: the newest workspace is secured and locked (its switcher shows Unlock). */ locked?: boolean } }
const cases: MeasuredCase[] = JSON.parse(fs.readFileSync(new URL('./popup-heights.json', import.meta.url), 'utf8'));

const snapshot = (state: MeasuredCase['state']) => ({
  activeTabId: 'active',
  tabs: Array.from({ length: state.tabs }, (_, index) => ({ id: index ? `tab-${index}` : 'active', contentKind: index || state.web ? 'web' : 'internal', history: Array.from({ length: (!index && state.history) || 1 }, () => 'https://example.com/') })),
  bookmarks: Array.from({ length: state.bookmarks }, (_, index) => `https://example.com/${index}`),
  downloads: Array.from({ length: state.downloads }, () => ({})),
  // Every ordinary profile has at least one workspace (R4-48: the profile panel lists them; the switcher popover counts them).
  activeBrowserProfileId: 'profile-0',
  browserProfiles: Array.from({ length: state.profiles }, (_, index) => ({ id: `profile-${index}` })),
  workspaces: Array.from({ length: state.workspaces ?? 1 }, (_, index) => ({ id: `workspace-${index}`, name: index ? `W${index}` : '', browserProfileId: 'profile-0', ...(state.locked && index && index === (state.workspaces ?? 1) - 1 ? { secured: true } : {}) })),
  // The rig ends on its newest workspace (not the first), so the switcher it measures shows R3-38's "Lock this workspace" row.
  activeWorkspaceId: `workspace-${(state.workspaces ?? 1) - 1}`,
}) as unknown as BrowserSnapshot;

test('every popup estimate matches the height measured in the app, so its first frame opens at its final size', () => {
  assert.ok(cases.length >= 30, 'the measured set covers every popup kind in several states');
  for (const { kind, label, measured, state } of cases) {
    // Easy Files counts its height from the offer main sent (the number of picture tiles and download rows, one extra row when several files are allowed).
    if (state.easyFiles) setShownOffer({ multiple: Boolean(state.easyFiles.multiple), items: [...Array.from({ length: state.easyFiles.pictures }, (_, index) => ({ id: `p${index}`, section: index ? 'screenshots' : 'clipboard', name: `p${index}`, bytes: 1, modified: 0 })), ...Array.from({ length: state.easyFiles.downloads }, (_, index) => ({ id: `d${index}`, section: 'downloads', name: `d${index}`, bytes: 1, modified: 0 }))] as never });
    const estimate = popupContentHeight(kind, popupNaturalHeight(kind, snapshot(state), { recent: state.recent, target: state.target ? { contentKind: state.target } : undefined, parent: state.parent }));
    setShownOffer(null);
    assert.ok(Math.abs(estimate - measured) <= 1, `${kind} (${label}): estimated ${estimate}px, measured ${measured}px`);
  }
});

test('every kind trusted over a remembered height has been measured', () => {
  const measured = new Set(cases.map(item => item.kind));
  for (const kind of measuredPopupKinds) assert.ok(measured.has(kind), `${kind} has no measured case`);
});

test('the Mac menu estimate includes both supported Tor rows and View/Tabs rows', () => {
  const win = (globalThis as any).window;
  win.acira.platform = 'darwin';
  try { assert.equal(popupNaturalHeight('menu', snapshot(cases[0].state)), 777, 'Beta 15: the Passwords row'); }
  finally { win.acira.platform = 'win32'; }
});

test('the palette caps at about 13 rows and scrolls; compact menus may be shorter than panels', () => {
  assert.equal(popupContentHeight('palette', 1834), 514);
  assert.equal(popupContentHeight('palette', 266), 266);
  assert.equal(popupContentHeight('find', 56), 56);
  assert.equal(popupContentHeight('zoom', 44), 44);
});


test('menu density and geometry use the supported platform rows at short heights', () => {
  const win=(globalThis as any).window,anchor={x:840,y:48,width:32,height:24},state=snapshot(cases[0].state);
  try {
    win.acira.platform='darwin';
    assert.equal(menuDenseFor(state,650,anchor),true,'Mac Tor rows require compact density in the558px drop');
    assert.equal(popupGeometry('menu',state,{width:900,height:650},anchor).contentHeight,589);
    assert.equal(menuDenseFor(state,600,anchor),true);
    assert.equal(popupGeometry('menu',state,{width:900,height:600},anchor).contentHeight,589,'compact Mac includes both Tor rows and View/Tabs');
    win.acira.platform='win32';
    assert.equal(menuDenseFor(state,600,anchor),true,'777px Windows menu needs compact rows in 508px');
    assert.equal(popupGeometry('menu',state,{width:900,height:600},anchor).contentHeight,589);
    // The full rows need 869px of window under this anchor (777px of menu, 39 of them the account's row and its hairline; Beta 15: the Passwords row); shorter windows take the compact rows.
    assert.equal(menuDenseFor(state,868,anchor),true);
    assert.equal(popupGeometry('menu',state,{width:900,height:800},anchor).contentHeight,681,'compact rows where those fit');
    assert.equal(popupGeometry('menu',state,{width:900,height:773},anchor).contentHeight,681);
    assert.equal(popupGeometry('menu',state,{width:900,height:772},anchor).contentHeight,589,'tight rows only where compact ones would scroll');
    assert.equal(menuDenseFor(state,869,anchor),false);
  } finally { win.acira.platform='win32'; }
});

test('the profile menu opens at the height of its account block: signed out, signed in to Acira\'s AI only, signed in, in a private window, and in a build without accounts', async () => {
  const { accountBlockHeight } = await import('../src/features/accounts/menuBlockHeight');
  const { NO_ACCOUNT, seedAccountViewForTests } = await import('../src/runtime/account');
  assert.equal(accountBlockHeight('p1', false), 54, 'before main has answered the way in is what is drawn');
  seedAccountViewForTests('p1', { ...NO_ACCOUNT, signIn: true });
  assert.equal(accountBlockHeight('p1', false), 54);
  seedAccountViewForTests('p1', { ...NO_ACCOUNT, signIn: true, agent: { email: 'ana@example.com' } });
  assert.equal(accountBlockHeight('p1', false), 84);
  seedAccountViewForTests('p1', { ...NO_ACCOUNT, signIn: true, signedIn: true, email: 'ana@example.com' });
  assert.equal(accountBlockHeight('p1', false), 30, 'the key to sign in is gone; Sign out is one row');
  assert.equal(accountBlockHeight('p1', true), 53);
  seedAccountViewForTests('p1', NO_ACCOUNT);
  assert.equal(accountBlockHeight('p1', false), 0);
});
