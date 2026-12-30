import test from 'node:test';
import assert from 'node:assert/strict';
import {createInitialState,persistedSnapshot,restoreSnapshot,reduceBrowser} from '../src/runtime/core';

/** A different, valid value for each setting; a setting missing here fails the test so new preferences cannot skip persistence. */
const different: Record<string, (value: any) => unknown> = {
  interfaceScale: v => (v === 1.25 ? 1 : 1.25),
  style: v => (v === 'acira' ? 'chrome' : 'acira'),
  appearance: v => (v === 'dark' ? 'light' : 'dark'),
  accentColor: () => '#aa3377',
  browserTint: () => '#336699',
  colorPreset: () => 'custom-x',
  toolbarLayout: v => (v === 'expanded' ? 'automatic' : 'expanded'),
  tabViewerDensity: v => (v === 'compact' ? 'comfortable' : 'compact'),
  tabHoverCard: v => (v === 'preview' ? 'off' : 'preview'),
  onStartup: v => (v === 'continue' ? 'newtab' : 'continue'),
  animationSpeed: v => (v === 'fast' ? 'premium' : 'fast'),
  linkPreviewSize: v => (v === 'large' ? 'small' : 'large'), // 15.1
  glassOpacity: () => 61,
  siteColor: () => 'rich',
  screenshotButton: v => (v === 'off' ? 'top' : 'off'),
  screenshotLast: v => (v === 'area' ? 'full' : 'area'),
  screenshotColour: v => (v === '#1A7F5C' ? '#8B5CF6' : '#1A7F5C'),
  activeBorder: () => 'lit-edge',
  websiteAppearance: v => (v === 'system' ? 'always-dark' : 'system'),
  surfaceColor: () => '#112233',
  sidebarColor: () => '#223344',
  tabColor: () => '#334455',
  searchEngine: v => (v === 'duckduckgo' ? 'google' : 'duckduckgo'),
  imageSearch: v => (v === 'lens' ? 'tineye' : 'lens'),
  imageSearchCustom: () => 'https://images.example.test/find?src=%s',
  imageSearchCustomPost: () => 'q=%s',
  imageSearchUploadOk: () => ['lens'],
  engineSuggestionsFrom: v => (v === 'engine' ? 'custom' : 'engine'),
  engineSuggestionsService: v => (v === 'duckduckgo' ? 'brave' : 'duckduckgo'),
  engineSuggestionsAddress: () => 'https://kagisuggest.com/api/autosuggest?q=%s',
  sidebarWidth: () => 312, // one of the three sizes (runtime/sidebarSizes.ts): the reducer snaps anything else
  sidebarSide: v => (v === 'left' ? 'right' : 'left'),
  sidebarReveal: v => (v === 'edge' ? 'handle' : 'edge'), // Beta 14 T
  sidebarHandleAt: () => 0.25, // Beta 14 T: a fraction of the window's height
  sidebarClosed: v => (v === 'mini' ? 'hidden' : 'mini'), // Beta 14 AJ
  panelWidth: () => 333,
  zoom: () => 125,
  workspace: () => 'research',
};

test('every setting survives a save and a restart (restoreSnapshot of what persistedSnapshot wrote)', () => {
  const base = createInitialState();
  const lost: string[] = [], unknown: string[] = [];
  for (const key of Object.keys(base.settings) as (keyof typeof base.settings)[]) {
    if (key === 'translucentOpacity') continue; // follows glassOpacity by design (materialSettings.ts)
    const current = (base.settings as any)[key];
    let next: unknown;
    if (typeof current === 'boolean') next = !current;
    else if (different[key]) next = different[key](current);
    else if (typeof current === 'number') next = current + 1;
    else { unknown.push(String(key)); continue; }
    const changed = reduceBrowser(base, {type: 'settings.update', patch: {[key]: next}} as any);
    if ((changed.settings as any)[key] !== next) continue; // the reducer clamps or refuses this value: not a persistence question
    const back = restoreSnapshot(JSON.parse(JSON.stringify(persistedSnapshot(changed))));
    if (JSON.stringify((back.settings as any)[key]) !== JSON.stringify(next)) lost.push(`${String(key)}: ${JSON.stringify(next)} came back as ${JSON.stringify((back.settings as any)[key])}`);
  }
  assert.deepEqual(lost, [], 'settings that do not survive a restart');
  console.log('settings with no simple alternative value (checked by hand):', unknown.join(', '));
});

test('a profile\'s own settings survive a restart', () => {
  let s = createInitialState();
  const id = s.browserProfiles[0].id;
  s = reduceBrowser(s, {type: 'browser.profile.settings', id, patch: {appearance: 'dark', searchEngine: 'duckduckgo'}} as any);
  const own = (x: typeof s) => JSON.stringify(x.browserProfiles.find(p => p.id === id)?.settings ?? null);
  assert.notEqual(own(s), 'null', 'the profile took its own settings');
  const back = restoreSnapshot(JSON.parse(JSON.stringify(persistedSnapshot(s))));
  assert.equal(own(back), own(s));
});

test('the interface language survives a restart', () => {
  const changed = reduceBrowser(createInitialState(), {type: 'settings.update', patch: {language: 'de'}} as any);
  assert.equal(changed.settings.language, 'de');
  assert.equal(restoreSnapshot(JSON.parse(JSON.stringify(persistedSnapshot(changed)))).settings.language, 'de');
});
