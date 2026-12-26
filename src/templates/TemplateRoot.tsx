import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { templateNamed, withDayFrame } from './catalog';
import { lampsIn, mixLook, mixWords } from './words';
import { frameColours } from '../runtime/ownColours';
import type { Settings } from '../runtime/types';
import { readNewTabPreferences, updateNewTabPreferences, type NewTabPreferences } from '../ui/newTabPreferences';
import { getPack } from '../ui/themePacks';

/**
 * Templates (templates/catalog.ts). Always mounted, as Noël's root is, and with no template chosen it does nothing at all: no element, no stylesheet, no
 * attribute, and the engine's chunk is never fetched. With one chosen it renders the frame light's element (a child of .app: the layer lights the
 * window's one frame surface from under everything .app holds), puts the stylesheet in (the cached one at once, so a start with a template chosen has it
 * from the first frame; the engine bakes again only when the build or the sizes differ), sets <html data-template>, and sets the new-tab picture.
 * A theme's own look is Dark. In Light it shows too, its pictures lit for a light surface (LIGHT-TABS: the founder wants the tabs themed in Light as well): two sheets,
 * one per appearance, each cached; switching the appearance swaps the sheet in one frame.
 */
const SHEET_KEY = 'acira-template-sheet', SHEET_KEY_LIGHT = 'acira-template-sheet-light', NT_KEY = 'acira-template-newtab:';
type Cached = { name: string; version: string; sizes: string; css: string };
const sheetKey = (light: boolean) => (light ? SHEET_KEY_LIGHT : SHEET_KEY);
/** The engine's own chunk: this is the one place it is fetched (only once a theme is chosen or about to be). */
const engine = () => import('./engine');
let sheet: CSSStyleSheet | null = null, stopEngine: (() => void) | null = null, running = '', runningLight = false;
const readCache = (light = false): Cached | null => { try { const v = JSON.parse(localStorage.getItem(sheetKey(light)) || 'null'); return v && typeof v.css === 'string' && typeof v.name === 'string' ? v : null; } catch { return null; } };
/** The parts of the theme that are on (the shop's part toggles, 8 Dec): a part switched off has its rules taken out of the layer's sheet (the side light: the frame light's
 *  rules; the tabs: the rows' and the Favorites' rules). The picture part is the new tab's, below. `lastCss` is the whole sheet, to put a part back. */
let parts = { light: true, tabs: true }, lastCss = '';
/** Told when another sheet is in: a theme in a mix reads its words over the new side light. */
const sheetHeard = new Set<() => void>();
const heard = () => { for (const tell of sheetHeard) tell(); };
const LIGHT_RULES = [
  // the light of the sidebar that slides in over the page in Seamless, and the site glow that stands down for it (the layer's section F)
  /\.tpl-slide-light|\.st-glow-rail/,

  // the docked sidebar's side light, and the one round the agent's panel
  /\.tpl-frame-light/,

  // the window's edge in Seamless (the layer's section E)
  /\.tpl-edge-(near|foot)/,
];
/** (a rule in an @container block says how the row's words read on a dark frame, not how the theme dresses it: it stays) */
const TABS_RULE = /\.sb-tab|\.sb-app|\.sb-glide|\.sb-new-tab/;
function keepParts(target: CSSStyleSheet): void {
  if (parts.light && parts.tabs) return;
  try { for (let i = target.cssRules.length - 1; i >= 0; i--) { const text = target.cssRules[i].cssText; if ((!parts.light && LIGHT_RULES.some(rule => rule.test(text))) || (!parts.tabs && TABS_RULE.test(text) && !text.startsWith('@container'))) target.deleteRule(i); } } catch { /* the whole sheet stays */ }
}
function setCss(css: string): void {
  try {
    lastCss = css;
    if (!sheet) { sheet = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; }
    sheet.replaceSync(css); keepParts(sheet); heard();
  } catch { /* no layer: Acira's own look stays */ }
}
/** Puts a sheet already parsed (prepareTemplate's, at the hover) in as the layer's sheet. */
function adopt(ready: CSSStyleSheet, css: string): void {
  try { lastCss = css; keepParts(ready); heard(); const old = sheet; sheet = ready; document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(s => s !== old), ready]; } catch { /* no layer: Acira's own look stays */ }
}
/** While the shop's Try shows a theme for a moment, nothing of it is kept: no cache, no new-tab picture. */
let previewingNow = false;
function takeOff(): void {
  const root = document.documentElement;
  if (stopEngine) { stopEngine(); stopEngine = null; }
  running = '';
  if (sheet) { const mine = sheet; document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== mine); sheet = null; }
  root.removeAttribute('data-template'); root.removeAttribute('data-template-still');
}

/**
 * The theme's reveal (the shop's morph) needs the whole look in one frame: this makes the theme's sheet ready before the theme is turned on (the cached one when it is
 * this theme's, otherwise a bake), so the frame that turns it on puts the sheet in at once (the layout effect below reads the cache). False past the cap: the theme then
 * goes on as before, with no motion.
 */
/** Sheets made ready for a theme not (yet) in use: kept in memory only, so the cached sheet of the theme in use (the next start's first frame) is never replaced by one
 *  that was only pointed at. The one that is turned on is written to the cache then. */
const prepared = new Map<string, Cached & { ready?: CSSStyleSheet }>();
const preparedKey = (name: string, light: boolean) => `${light ? 'light' : 'dark'}:${name}`, PREPARED_MAX = 3;
/** The shop is left: the sheets made ready there go with it (art lead, round 3, S3: nothing it held stays after the page). */
export function forgetPrepared(): void { prepared.clear(); }
export async function prepareTemplate(name: string, capMs = 600, light = false): Promise<boolean> {
  if (!templateNamed(name)) return false;
  const have = readCache(light); if ((have && have.name === name) || prepared.has(preparedKey(name, light))) return true;
  // parsed here, at the hover (art lead, round 4): the press then only adopts a ready sheet, so the parse is never in the frame that puts the theme on
  const made = engine().then(({ prepareSheet }) => prepareSheet(name, light)).then(record => {
    let ready: CSSStyleSheet | undefined; try { ready = new CSSStyleSheet(); ready.replaceSync(record.css); } catch { ready = undefined; }
    // at most PREPARED_MAX kept (the ones pointed at last): a pass along the shop's grid holds three themes' sheets, not ten
    prepared.delete(preparedKey(name, light)); prepared.set(preparedKey(name, light), { ...record, ready });
    while (prepared.size > PREPARED_MAX) prepared.delete(prepared.keys().next().value!);
    return true;
  }, () => false);
  return Promise.race([made, new Promise<boolean>(resolve => window.setTimeout(() => resolve(false), capMs))]);
}

/** The new-tab picture: set to the template's while it is on (the person's own choices kept), put back when it goes. A choice the person makes meanwhile wins.
 *  14.10 (founder, 15 Dec: a theme "overrides everything"): the WHOLE picture, not only which painting. The person's own picture ("My artworks"), their video, a collection
 *  and the picture switched off all came before the theme's on the new tab (NewTabPage.tsx), so the theme's picture never showed for someone with a background of their own.
 *  `art` is the picture switch (modules.artwork). */
const NT_FIELDS = ['artwork', 'artStyle', 'daily', 'perTab', 'hourly', 'collection', 'ownImages', 'ownVideo', 'art'] as const;
/** The fields that say WHICH picture shows; the others only how and how often. */
const NT_SOURCE: readonly NtField[] = ['artwork', 'collection', 'ownImages', 'ownVideo', 'art'];
type NtField = typeof NT_FIELDS[number];
type NtPart = Pick<NewTabPreferences, Exclude<NtField, 'art'>> & { art: boolean };
/** A record from before 14.10 has the first five fields only: the others were never taken and are never put back. */
type NtRecord = { name: string; set: Partial<NtPart>; saved: Partial<NtPart> };
const pick = (p: NewTabPreferences): NtPart => ({ artwork: p.artwork, artStyle: p.artStyle, daily: p.daily, perTab: p.perTab, hourly: p.hourly, collection: p.collection, ownImages: p.ownImages, ownVideo: p.ownVideo, art: p.modules.artwork });
const THEME_PICTURE = (name: string): NtPart => ({ artwork: 'template:' + name, artStyle: 'full', daily: false, perTab: false, hourly: false, collection: 'built-in', ownImages: 'off', ownVideo: false, art: true });
/** A part as new-tab preferences (the picture switch is one of the modules). */
const asPrefs = (profile: string, part: Partial<NtPart>): Partial<NewTabPreferences> => { const { art, ...rest } = part; return typeof art === 'boolean' ? { ...rest, modules: { ...readNewTabPreferences(profile).modules, artwork: art } } : rest; };
const readRecord = (profile: string): NtRecord | null => { try { return JSON.parse(localStorage.getItem(NT_KEY + profile) || 'null'); } catch { return null; } };
const writeRecord = (profile: string, record: NtRecord): void => { try { localStorage.setItem(NT_KEY + profile, JSON.stringify(record)); } catch { /* the picture stays the template's until changed by hand */ } };
export function applyTemplateNewTab(profile: string, name: string): void {
  const entry = templateNamed(name); if (!entry || !profile) return;
  const record = readRecord(profile), set = THEME_PICTURE(name), now = pick(readNewTabPreferences(profile));
  if (record && record.name === name) {
    // the same theme, on since a build that took five fields: the rest is taken now, unless the person has chosen another picture since (then it is theirs)
    const missing = NT_FIELDS.filter(f => !Object.hasOwn(record.set ?? {}, f));
    if (!missing.length || now.artwork !== record.set?.artwork) return;
    const add = Object.fromEntries(missing.map(f => [f, set[f]])) as Partial<NtPart>;
    updateNewTabPreferences(profile, asPrefs(profile, add));
    writeRecord(profile, { name, set: { ...record.set, ...add }, saved: { ...record.saved, ...Object.fromEntries(missing.map(f => [f, now[f]])) } });
    return;
  }
  // from one theme to another: the person's picture as the first one kept it; a field that one never took is still theirs as it is now
  const saved = record ? { ...Object.fromEntries(NT_FIELDS.filter(f => !Object.hasOwn(record.set ?? {}, f)).map(f => [f, now[f]])), ...record.saved } : now;
  updateNewTabPreferences(profile, asPrefs(profile, set));
  writeRecord(profile, { name, set, saved });
}
/** What taking the theme off writes back. Nothing changed meanwhile: all of the person's picture, exactly. A picture they chose meanwhile (any of the fields that say which
 *  picture shows): that choice stands as they made it, and only the theme's own picture id, if it is still the one named, gives way to theirs. How and how often (style,
 *  rotation): each field they did not touch comes back. Pure. */
export function newTabPutBack(record: NtRecord, now: NtPart): Partial<NtPart> {
  const { set, saved } = record, taken = NT_FIELDS.filter(f => Object.hasOwn(set, f) && Object.hasOwn(saved, f));
  const chose = NT_SOURCE.some(f => taken.includes(f) && now[f] !== set[f]);
  const back: Partial<NtPart> = {};
  for (const f of taken) if (now[f] === set[f] && (!chose || !NT_SOURCE.includes(f) || f === 'artwork')) (back as Record<string, unknown>)[f] = saved[f];
  return back;
}
/** A new-tab record, or a cached sheet, that names a theme this build does not have. */
function leftByRemovedTheme(): boolean {
  try {
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(NT_KEY)) { const r = readRecord(k.slice(NT_KEY.length)); if (r && !templateNamed(r.name)) return true; } }
    for (const k of [SHEET_KEY, SHEET_KEY_LIGHT]) { const c = JSON.parse(localStorage.getItem(k) || 'null'); if (c && typeof c.name === 'string' && !templateNamed(c.name)) return true; }
  } catch { /* nothing to put back */ }
  return false;
}
/** `only`: put back only the records it accepts (a theme taken out of the shop: never another profile's theme that is still on). */
export function restoreTemplateNewTab(only?: (record: NtRecord) => boolean): void {
  const profiles: string[] = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(NT_KEY)) profiles.push(k.slice(NT_KEY.length)); } } catch { return; }
  for (const profile of profiles) {
    const record = readRecord(profile);
    if (only && !(record && only(record))) continue;
    try { localStorage.removeItem(NT_KEY + profile); } catch { /* nothing more to do */ }
    if (!record || !record.set || !record.saved) continue;
    const patch = newTabPutBack(record, pick(readNewTabPreferences(profile)));
    if (Object.keys(patch).length) updateNewTabPreferences(profile, asPrefs(profile, patch));
  }
}

export function TemplateRoot({ template, tweaks, previewing = false, dark, worn, colors, profileId, privateMode }: { template?: string; tweaks?: Settings['themeTweaks']; previewing?: boolean; dark: boolean; /** the look the window wears and its tokens, for the words of a theme in a mix (words.ts) */ worn?: Settings; colors?: Record<string, string>; profileId: string; privateMode: boolean }) {
  const entry = templateNamed(template), name = entry ? entry.name : '', shown = !!entry, mine = (name && tweaks?.[name]) || {};
  // the bake follows the window's appearance, as the frame, its ink and the New Tab picture do. Look: Always dark puts Acira's Dark on with the theme (catalog.ts themeSettings); a person who then sets Light
  // by hand has a light window, and the night's side light on its day frame left the sidebar's quiet words at 1.8 to 2.3:1 (24 Dec, tests/readable-themes.test.ts)
  // a deep finish chosen while the theme is on makes the frame dark in Light too: the theme's night light and rows are the ones made for it
  const light = !dark && colors?.['--sidebar-tone'] !== 'dark';
  previewingNow = previewing;
  // the parts on: changing them puts the whole sheet back and takes the parts off again, in this frame
  const partLight = mine.parts?.light !== false, partTabs = mine.parts?.tabs !== false, partPicture = mine.parts?.picture !== false;
  // Light and Grain (Make it yours): two values the layer reads on <html>; as made (100 %), nothing is set
  const dial = shown && typeof mine.light === 'number' ? mine.light / 100 : 1;
  // a theme in a mix: the frame under its side light is not the theme's own, so its words are read over the one that is there. As made: nothing is set, the sheet's own figures hold
  const made = entry && worn ? withDayFrame({ ...entry.settings, template: name } as Settings, light) : null, mixed = !!made && !!worn && !!colors && (frameColours(worn).join() !== frameColours(made).join() || worn.frameMaterial !== made.frameMaterial);
  // heard before the first paint: the cached sheet goes in from the layout effect further down, and its side light is what the words are read under
  const [, sheetChanged] = useState(0); useLayoutEffect(() => { if (!mixed) return; const on = () => sheetChanged(n => n + 1); sheetHeard.add(on); return () => { sheetHeard.delete(on); }; }, [mixed]);
  // reckoned once for a look and a side light, not on every redraw of the window: `worn` and `colors` are new objects each time, so it goes by what they say (mixLook)
  const lamps = useMemo(() => (mixed ? lampsIn(lastCss) : null), [mixed, lastCss]), look = mixed ? mixLook(worn!, colors!, dark, dial) : '';
  const mix = useMemo(() => (lamps ? mixWords(lamps, worn!, colors!, dark, dial) : null), [lamps, look]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { const style = document.documentElement.style; for (const [id, value] of [['word', mix?.word], ['count', mix?.count]] as const) { if (value === undefined) style.removeProperty(`--tpl-mix-${id}`); else style.setProperty(`--tpl-mix-${id}`, String(value)); } }, [mix?.word, mix?.count]);
  const lightNow = mix ? mix.light : dial, lightK = shown && lightNow !== 1 ? lightNow : null, grainK = shown && typeof mine.grain === 'number' && mine.grain !== 100 ? mine.grain / 100 : null;
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    if (lightK === null) style.removeProperty('--tpl-light-k'); else style.setProperty('--tpl-light-k', String(lightK));
    if (grainK === null) style.removeProperty('--tpl-grain-k'); else style.setProperty('--tpl-grain-k', String(grainK));
  }, [lightK, grainK]);
  useLayoutEffect(() => {
    if (parts.light === partLight && parts.tabs === partTabs) return;
    parts = { light: partLight, tabs: partTabs };
    if (sheet && lastCss) setCss(lastCss);
  }, [partLight, partTabs]);
  // before the first paint: the cached sheet and the mark, so a template chosen is there from the first frame
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!shown) { if (running || sheet || root.hasAttribute('data-template')) takeOff(); return; }
    if (running === name && runningLight === light) return;
    if (running === name) {
      // only the appearance changed: the other sheet in this frame (it is cached: the engine bakes it when the window is idle), then the engine for this appearance
      if (stopEngine) { stopEngine(); stopEngine = null; }
      const other = readCache(light);
      if (other && other.name === name) setCss(other.css);
    } else {
      takeOff(); running = name;
      let cache = readCache(light);
      const ready = prepared.get(preparedKey(name, light));
      if ((!cache || cache.name !== name) && ready) { const { ready: _parsed, ...record } = ready; void _parsed; cache = record; try { localStorage.setItem(sheetKey(light), JSON.stringify(record)); } catch { /* baked again next start */ } }
      prepared.clear();
      if (ready?.ready && cache && cache.name === name && ready.css === cache.css) { adopt(ready.ready, ready.css); root.setAttribute('data-template', name); }
      else if (cache && cache.name === name) { setCss(cache.css); root.setAttribute('data-template', name); }
    }
    runningLight = light;
    let live = true;
    void engine().then(({ startEngine }) => {
      if (!live || running !== name || runningLight !== light) return;
      stopEngine = startEngine(name, {
        setCss: css => { if (running !== name || runningLight !== light) return; setCss(css); root.setAttribute('data-template', name); },
        save: e => { if (previewingNow) return; try { localStorage.setItem(sheetKey(!!e.light), JSON.stringify(e)); } catch { /* baked again next start */ } },
        cached: look => { const c = readCache(look); return c && c.name === name && (look !== light || sheet) ? c : null; },
      }, light);
    });
    return () => { live = false; };
  }, [shown, name, light]);
  // the new-tab picture follows the choice (not in a private window: its new-tab choices are its own and go with it)
  // (with none chosen, nothing runs here either: the put-back happens only when a template is taken off while this window is open)
  const was = useRef('');
  useEffect(() => {
    if (previewing) return;   // a theme worn for a moment leaves the new tab's picture as it is
    const before = was.current; was.current = name;
    if (privateMode) return;
    if (name && !partPicture) { restoreTemplateNewTab(); return; }   // the picture part off: the person's own new-tab picture
    // a new-tab record (or a cached sheet) left by a theme this build does not have (taken out of the shop): that theme can never be on, so the person's own picture comes back now
    if (!name && leftByRemovedTheme()) { restoreTemplateNewTab(r => !templateNamed(r.name)); try { for (const k of [SHEET_KEY, SHEET_KEY_LIGHT]) { const c = JSON.parse(localStorage.getItem(k) || 'null'); if (c && !templateNamed(c.name)) localStorage.removeItem(k); } } catch { /* baked again if chosen again */ } }
    if (name) { applyTemplateNewTab(profileId, name); void getPack(name, 'base'); }   // 14.9: a theme worn (not tried) has its full-size pictures come down if they are not here
    else if (before) { restoreTemplateNewTab(); try { localStorage.removeItem(SHEET_KEY); localStorage.removeItem(SHEET_KEY_LIGHT); } catch { /* baked again if chosen again */ } }
  }, [name, profileId, privateMode, previewing, partPicture]);
  // 14.9: a theme worn with its Live on has its loops come down if they are not here (chosen before another theme was worn, or changed by a newer index since)
  const liveOn = !!name && mine.live === true;
  useEffect(() => { if (liveOn && !previewing && !privateMode) void getPack(name, 'live'); }, [name, liveOn, previewing, privateMode]);
  // the same side light, mirrored, on the frame round the agent's side panel (template-layer.css .tpl-frame-light-side; the panel paints its own ground
  // the same way, agent-panel ui/ground): shown only while the panel is open beside the page
  return shown ? <><i className="tpl-frame-light" aria-hidden="true"/><i className="tpl-frame-light-side" aria-hidden="true"/>{/* the light on the window's edge in Seamless (the layer's section E) */}<i className="tpl-edge-near" aria-hidden="true"/><i className="tpl-edge-foot" aria-hidden="true"/></> : null;
}
