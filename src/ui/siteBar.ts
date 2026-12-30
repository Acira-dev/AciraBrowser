import { useLayoutEffect, useRef } from 'react';
import { contrast, fromOklch, rgb, toOklch } from './colorMath';
import { awayFrom, BOX_QUIET, FIELD, fillAway, inkFloor, KEY, over, ratio, WORDS } from './readableFloor';
import { type PlateInk, turnNames } from './plateNames';
import { frequentSpeed, scaled } from './sharedMotion';
import { useSiteIconColor } from './siteIconColor';

// 15.1, tabs along the top: the open tab and the toolbar row under it take the open site's colour as one surface (Settings > Site color, the same Off / Soft / Rich).
// It is the "Toolbar color" surface in the site's colour (styles/site-bar.css): the same tokens, worked out here and set on `.browser-shell` ALONE, so a change of site restyles the bar and
// nothing else (never on the root or `.app`: a property there restyles the whole window). Pure: colour in, tokens out.
// Soft is a gentle tint of the site's BRAND colour (tab.siteColor). Rich blends into the page (the member: "blend into the site as much as possible"): the bar IS the page's colour along its top
// edge, white and black too (tab.siteEdge), and the ink does the work, never the surface: a surface moved for its ink was a step between bar and page. The address field has no plate at rest
// there either (another member: "hide its background until hover"): the address stands on the page's colour; under the pointer and in use the field is what it was.

type RGB = [number, number, number];
/** `level` and `tokens` for a site with a colour; neither for one without, where the bar is the theme's own but can turn into a site's colour and back. */
export type SiteBar = { level?: 'soft' | 'rich'; tokens?: Record<string, string>; /** Rich, while a change of colour runs: which letters switch in it (siteTurn), and a number, new for every change. */ turn?: string };
type Worked = Required<Pick<SiteBar, 'level' | 'tokens'>>;
type Tab = { url: string; siteColor?: string; siteEdge?: string; privacy?: unknown; sleeping?: boolean; risk?: unknown; error?: unknown };
type Settings = { siteColor?: string; toolbarColor?: string; template?: unknown; noelOn?: boolean; colorPreset?: string; ambientMode?: boolean; animationSpeed?: string; reducedMotion?: boolean };

/** Whether a site may colour the bar at all: not with Site color off, and not where the person chose the bar's look (a toolbar colour, a theme from the shop, Noël, or Ambient mode, whose
 *  light is the page's colour already). The tab keeps its coloured ring there, as before. */
export const siteBarOn = (settings: Settings) => settings.siteColor !== 'off' && !settings.toolbarColor && !settings.template && !settings.ambientMode && !(settings.noelOn === true && settings.colorPreset !== 'Own');

/** The colour the bar wears, or none (then it is the theme's own bar). Main's colour stays on a tab across a navigation until the next site is read (desktop/site-colour.cjs), so the bar
 *  goes from one site's colour straight to the next one's. Soft: for a tab main has not read yet the icon's colour stands in. Rich: `null`, not known yet: the bar stays as it is until the
 *  page is read (a tab opened behind another one, about a third of a second after it is first shown), one change instead of two. None for Acira's own pages, a private, Tor or secured
 *  tab, a sleeping one, a page with a warning or an error. */
export function siteBarColour(tab: Tab | undefined, settings: Settings, iconColour?: string): string | null | undefined {
  if (!tab || !siteBarOn(settings) || !/^https?:/i.test(tab.url) || tab.privacy || tab.sleeping || tab.risk || tab.error) return undefined;
  const rich = settings.siteColor === 'rich', colour = rich ? tab.siteEdge : tab.siteColor ?? iconColour;
  return colour && /^#[\da-f]{6}$/i.test(colour) ? colour : rich && !colour ? null : undefined;
}

const LIGHT_INK = '#ffffff', DARK_INK = '#16181c', BLACK_INK = '#000000';

/** Soft: a pale (Light) or deep (Dark) tone of the site's hue. Rich: the page's own colour to the digit, in Light and Dark alike, and the ink that reads on it: white, else the bar's dark
 *  ink, else black (between the two, on a middle tone, #16181c stops at 4.2:1; of white and black one always reads, 4.58:1 at the least). */
export function siteBarSurface(colour: string, level: 'soft' | 'rich', dark: boolean): { surface: string; ink: string } {
  const [, C, h] = toOklch(colour);
  if (level === 'soft') return dark ? { surface: fromOklch(.31, Math.min(C * .4, .055), h), ink: LIGHT_INK } : { surface: fromOklch(.95, Math.min(C * .4, .055), h), ink: DARK_INK };
  return { surface: colour, ink: [LIGHT_INK, DARK_INK].find(ink => contrast(ink, colour) >= WORDS) ?? BLACK_INK };
}

/** An icon the site or an extension draws itself has its own colours, made for the look's frame. Where it would vanish into a bar of the page's colour it wears a thin edge of the bar's ink, as
 *  icon-tone.css gives it on the frame: the open tab's icon when it is dark on a dark bar or light on a light one (ui/iconTone.ts), an extension's, whose tone is not known, on a bar of the
 *  other tone than the look's (a black page in Light, a white one in Dark). */
const iconEdges = (ink: RGB, darkBar: boolean, darkLook: boolean) => {
  const edge = `drop-shadow(0 0 .6px rgb(${ink.join(' ')} / .9)) drop-shadow(0 0 1.6px rgb(${ink.join(' ')} / .4))`;
  return { '--bar-dark-icon-edge': darkBar ? edge : 'none', '--bar-light-icon-edge': darkBar ? 'none' : edge, '--bar-extension-edge': darkBar !== darkLook ? edge : 'none' };
};

/** The dark look's frame, about: the open tab of a page nearly as dark (a black site) could not be told from it, so its plate wears one hairline of the ink. Every other page's colour says it. */
const DARK_FRAME: RGB = [13, 14, 16], TOLD = 1.2;

const made = new Map<string, Worked>(), PLAIN: SiteBar = {};
/** The bar's tokens for one site colour in one look. Remembered, the last 48: a tab switch back costs a lookup. */
export function siteBar(colour: string, level: 'soft' | 'rich', dark: boolean): Worked {
  const key = `${colour}|${level}|${dark}`, known = made.get(key);
  if (known) return known;
  const { surface, ink } = siteBarSurface(colour, level, dark), light = ink === LIGHT_INK;
  const ground = rgb(surface) as RGB, inkRgb = rgb(ink) as RGB;
  // a button's plate under the pointer and pressed: a step of the ink, or of the other colour where the ink has nothing to spare (a middle tone)
  const [hover, pressed] = [.08, .1].map(share => fillAway(inkRgb, [ground], [inkRgb, share], 1, WORDS + .05)), css = (fill: { colour: RGB; alpha: number }) => `rgb(${fill.colour.join(' ')} / ${fill.alpha})`;
  // the quiet ink reads on the bar and on a button's plate; the field's fill is a step of the ink, or of the other colour where its hint would not read on that (rule 2, readableFloor.ts)
  const plates = [ground, over(hover!.colour, hover!.alpha, ground)], shade = (share: number) => over(inkRgb, share, ground);
  let quiet = light ? .8 : .72; while (quiet < 1 && !plates.every(under => ratio(shade(quiet), under) >= WORDS + .05)) quiet = Math.min(1, quiet + .02);
  const fields = [FIELD.rest, FIELD.hover, FIELD.focus].map(share => fillAway(inkRgb, [ground], [inkRgb, share], BOX_QUIET)), boxes = fields.map(fill => over(fill.colour, fill.alpha, ground));
  const muted = '#' + shade(quiet).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  // no accent on a site's colour: a blue mark on a red bar neither reads nor sits well. "Review", the Update pill, the marks and the star wear the bar's own ink, on a light plate of it
  // (chipFor's `key`, at KEY's shares; in the other colour where the ink does not read on its own)
  const plate = (part: string, grounds: RGB[]) => {
    const tint = grounds.every(under => ratio(inkRgb, over(inkRgb, KEY.pressed, under)) >= WORDS + .05) ? inkRgb : awayFrom(inkRgb);
    return { [`--bar-${part}-ink`]: ink, [`--bar-${part}-rgb`]: tint.join(' '), [`--bar-${part}-rest`]: String(KEY.rest), [`--bar-${part}-hover`]: String(KEY.hover), [`--bar-${part}-pressed`]: String(KEY.pressed) };
  };
  const bar: Worked = { level, tokens: {
    '--toolbar-rgb': ground.join(' '), '--toolbar-ink': ink, '--toolbar-ink-rgb': inkRgb.join(' '), '--toolbar-muted': muted, '--toolbar-hover': css(hover!), '--toolbar-pressed': css(pressed!), '--toolbar-tone': light ? 'dark' : 'light',
    '--bar-field': css(level === 'rich' ? { ...fields[1]!, alpha: 0 } : fields[0]!), '--bar-field-hover': css(fields[1]!), '--bar-field-focus': css(fields[2]!), '--bar-ink-floor': String(inkFloor(inkRgb, [ground])),
    '--bar-accent-ink': ink, '--bar-accent-mark': ink, '--bar-accent-plate-open': css(hover!), ...plate('chip', [ground, ...boxes]), ...plate('pill', [ground]),
    ...(level === 'rich' ? iconEdges(inkRgb, light, dark) : {}), ...(level === 'rich' && dark && ratio(ground, DARK_FRAME) < TOLD ? { '--bar-tab-edge': `inset 0 0 0 1px rgb(${inkRgb.join(' ')} / .14)` } : {}),
  } };
  if (made.size >= 48) made.delete(made.keys().next().value as string);
  made.set(key, bar);
  return bar;
}

/** What the letters stand on and wear, before and after a change. The plain bar's are the look's, about (its own ground is a little see-through). */
type Worn = { ground: RGB; ink: RGB };
const PLAIN_WORN = { light: { ground: [214, 215, 218], ink: [22, 24, 28] }, dark: { ground: [38, 39, 43], ink: [255, 255, 255] } } satisfies Record<string, Worn>;
const wornBy = (bar: SiteBar, dark: boolean): Worn => bar.tokens ? { ground: bar.tokens['--toolbar-rgb']!.split(' ').map(Number) as RGB, ink: bar.tokens['--toolbar-ink-rgb']!.split(' ').map(Number) as RGB } : PLAIN_WORN[dark ? 'dark' : 'light'];
const pale = (ink: RGB) => ink[0] + ink[1] + ink[2] > 384;

/** Where in the ground's change (0 to 1 of its time, on its curve cubic-bezier(.2, 0, 0, 1): styles/site-bar.css) the new ink begins to read better than the old one. Letters that fade while the
 *  ground fades the other way meet it in the middle and are gone for a moment; switched here in one step they read on every frame. */
export function inkTurn(from: Worn, to: Worn): number {
  for (let s = 0; s < 1; s += .02) {
    const share = 3 * s * s - 2 * s ** 3, ground = over(to.ground, share, from.ground);
    if (ratio(to.ink, ground) >= ratio(from.ink, ground)) return .6 * s * (1 - s) ** 2 + s ** 3;
  }
  return 1;
}

/** Rich: the letters that turn over (light to dark or back) in this change, or none. `ink`: when the bar's own do, in ms (site-bar.css). `names`: the same for the names on the tabs (ui/plateNames.ts). */
export function siteTurn(before: SiteBar, after: SiteBar, dark: boolean, ms: number): { ink?: number; names: PlateInk } | undefined {
  const from = wornBy(before, dark), to = wornBy(after, dark), ink = pale(from.ink) !== pale(to.ink) ? inkTurn(from, to) * ms : undefined;
  const css = (worn: Worn) => pale(worn.ink) !== dark ? `rgb(${worn.ink.join(' ')})` : undefined, was = css(from), now = css(to);   // (the strip's own names are pale in the Dark look)
  return ink === undefined && !was && !now ? undefined : { ink, names: { at: ink ?? 0, was, now } };
}

/** The bar for the open tab of this window, or none where no site may colour it. `off`: a private or Tor window, or the system's Increase contrast (the plain bar). */
export function useSiteBar(state: { tabs: (Tab & { id: string; favicon?: string })[]; activeTabId: string; settings: Settings }, dark: boolean, off: boolean): SiteBar | undefined {
  const id = state.activeTabId, tab = state.tabs.find(item => item.id === id), level = state.settings.siteColor === 'rich' ? 'rich' : 'soft';
  const tabs = state.tabs.map(item => item.id).join(), worn = useRef<{ bar: SiteBar; id: string; tabs: string; shown: SiteBar; count: number }>({ bar: PLAIN, id, tabs, shown: PLAIN, count: 0 }), was = worn.current;
  const icon = useSiteIconColor(tab?.url ?? '', tab?.favicon, !off && level === 'soft' && !!tab && !tab.privacy && !tab.sleeping && !tab.risk, !!tab?.error);
  const on = !off && siteBarOn(state.settings), colour = on ? siteBarColour(tab, state.settings, icon) : undefined;
  const bar = !on ? undefined : colour ? siteBar(colour, level, dark) : colour === null ? was.bar : PLAIN, ms = scaled(220);
  let shown: SiteBar | undefined = bar, turn: ReturnType<typeof siteTurn>;
  if (bar && bar === was.bar && id === was.id) shown = was.shown;
  else if (bar && level === 'rich' && ms && (turn = siteTurn(was.bar, bar, dark, ms)))
    // on the bar in the same stroke as its colours: anything that reads a box in between settles the styles, and the letters would start without their turn
    shown = { ...bar, turn: `${turn.ink === undefined ? '' : 'ink '}${was.count + 1}`, tokens: { ...bar.tokens, '--turn-ink': `${Math.round(turn.ink ?? 0)}ms`, '--turn-was': `rgb(${wornBy(was.bar, dark).ink.join(' ')})` } };
  useLayoutEffect(() => {
    const now = worn.current = { bar: bar ?? PLAIN, id, tabs, shown: shown ?? PLAIN, count: was.count + 1 }, shell = document.querySelector('.browser-shell');
    if (!turn || !shell) return;
    // (the strip marks its open tab in a render of its own right after this one, BrowserTabsHorizontal's selection store: a microtask on, still before the first frame)
    let stop: (() => void) | undefined, ended = false; const names = turn.names;
    queueMicrotask(() => { if (!ended) stop = turnNames(shell, names, tabs !== was.tabs, ms, frequentSpeed(state.settings)); });
    // the change is over: off again, so at rest the words and buttons keep the transitions they have
    const timer = setTimeout(() => { now.shown = now.bar; shell.removeAttribute('data-site-turn'); }, ms + 60);
    return () => { ended = true; clearTimeout(timer); stop?.(); };
  }, [bar, id]);
  useLayoutEffect(() => { worn.current.tabs = tabs; }, [tabs]);
  return shown;
}
