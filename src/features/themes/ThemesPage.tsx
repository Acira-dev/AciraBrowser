import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { currentLocale, t } from '../../i18n';
import { getThemePatch, removeThemePatch, themeButton, themeMade, themeOffSettings, wornLook, themeOnPatch, themeSettings, withLive, type TemplateEntry, type ThemeButton } from '../../templates/catalog';
import { ConfirmAction } from '../Library';
import { ABOUT, OWN_BANDS, REAL_REFERENCE, inspiredByLine, localAbout, ownFaceColours, ownInk, shopThemes } from './about';
import { openSettings } from '../../ui/settingsView';
import { forgetPrepared, prepareTemplate } from '../../templates/TemplateRoot';
import { lightPage, themeMorph, type MorphOrigin } from './morph';
import { appearancePalettes, defaultAppearancePalette } from '../../runtime/appearancePalettes';
import type { BrowserAction, BrowserSnapshot, Settings, ThemeTweaks } from '../../runtime/types';
import { setThemePreview, subscribeThemePreview, themePreview, type ThemePreview } from '../../templates/preview';
import { captureWindow, saveThemePicture } from './themePicture';
import { readThemeCode, writeThemeCode, CODE_MAX } from './themeCode';
import './themes.css';
import { useRangeDraft } from '../../ui/useRangeDraft';
import { useLightLook } from '../../ui/useLightLook';
import { nameFace } from '../../templates/faces';
import { Segmented } from '../../components/Segmented';
import { MadeByYou } from './MadeByYou';
import { ShopGround } from './ShopGround';
import { beginGet, deletePack, getPack, getProgress, leftToGet, liveHere, mayFetchItself, megabytes, openPack, packLive, packReady, packState, refreshPacks, usePacks, wholeMegabytes } from '../../ui/themePacks';
import { ThemeLive, useDrawnLoops } from '../newtab/ThemeLive';
import type { ThemeLiveReason } from '../../ui/liveWallpaper';
import type { ThemePackState } from '../../runtime/types';
import { systemReducedMotion } from '../../ui/sharedMotion';

/**
 * Themes (acira://themes): the shop where a theme is got (founder, 7 Dec 12:50: "a nice shop ... where each one shows the features ... free ... u say get and its like u
 * purchased them ... whenever i press on one it gives me details about it and inspired by"). Its look is the art lead's SHOP.md, built on Library's page shell: a hero (the
 * theme in use, or the first), a grid of the others, and a details view the pressed card turns into. Every card is a plate of its own theme: its tint, its baked plate
 * pictures (made by qa/templates/add-pack.py at the plate's height), its texture and the grain, as the open row is drawn.
 *
 * Its own chunk: App loads it only when the page opens (ui/lazyScreens.tsx, never preloaded), and its pictures load only when they come into view.
 */
const words = { get: 'themes.get', use: 'themes.use', 'in-use': 'themes.inUse' } as const satisfies Record<ThemeButton, string>;
const shop = (entry: TemplateEntry, file: string) => `/templates/${entry.name}/shop/${file}`;
/** The picture behind the page, and in Light in the opened theme's panel too: every theme has both (qa/templates/bake-shop-ground.py). */
const groundFile = (light: boolean) => light ? 'ground-day.webp' : 'ground.webp';
/** Day and night (DAY-NIGHT.md): a theme's world as the shop shows it, its day picture in Light when it has one, at that picture's own focal point. */
const world = (entry: TemplateEntry, day: boolean, w: 560 | 840 | 1680) => shop(entry, `${day && entry.imageDay ? 'world-day' : 'world'}-${w}.webp`);
/** The words of the picture in view (COPY.md, "Day and night words"): its own when it has them, else the theme's; a theme with one picture has only the theme's. */
const wordsOf = (entry: TemplateEntry, day: boolean) => { const a = localAbout(entry.name), d = day && !!entry.imageDay, n = !day && !!entry.imageDay;
  return { line: (d && a.lineDay) || (n && a.lineNight) || a.line, sentences: (d && a.sentencesDay) || (n && a.sentencesNight) || a.sentences }; };
const focusOf = (entry: TemplateEntry, day: boolean): [number, number] => (day && entry.imageDay && ABOUT[entry.name].focusDay) || ABOUT[entry.name].focus;
const quiet = () => document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true' || document.querySelector('.app')?.getAttribute('data-motion-speed') === 'off' || systemReducedMotion();
const pace = () => Number(getComputedStyle(document.querySelector('.app') ?? document.documentElement).getPropertyValue('--motion-pace')) || 1;
type Start = (update: () => void) => { finished: Promise<void>; ready: Promise<void> };
const viewTransition = (): Start | null => { const start = (document as Document & { startViewTransition?: Start }).startViewTransition; return start ? start.bind(document) : null; };

/** Acira's lockup on every card (an outline picture, public/brand): named here, as every picture of the page is, never in the stylesheet. */
const LOCKUP = 'url("/brand/acira-lockup-2026.svg")';
/** The card's tilt values (themes.css registers them, inherits: false): read only by the card itself and the two parts that take them with `inherit`. */
const TILT = ['--face-rx', '--face-ry', '--face-sx'] as const;
/**
 * A card of the shop (the premium pass, round 2, the founder's pick: "A for the section of shopping themes ... premium like our founder contributors"): the
 * theme's world is its face; over it the member cards' printed lettering (baked once per picture by qa/templates/bake-shop-cards.py, in the cards' own faces,
 * so the page loads none of them: THEME, MATERIAL, No. and the number in the Founding foil, with the head light that keeps them readable on that picture),
 * the lockup, the theme's name live in its own face, the Founding card's pearl edge. Pointed at, it turns toward the pointer as the member card does
 * (here at most 5 deg) and one band of studio light follows; the number's foil catches it. The box is read once on entry, each frame writes three
 * registered values on this card only (the template layer's cost rule); nothing runs at rest, and nothing turns under Reduce motion.
 */
function Face({ entry, day, named, band, children }: { entry: TemplateEntry; day: boolean; named?: boolean; band?: (node: HTMLSpanElement | null) => void; children: ReactNode }) {
  const node = useRef<HTMLDivElement>(null), box = useRef<DOMRect | null>(null), frame = useRef(0);
  const rest = () => { cancelAnimationFrame(frame.current); box.current = null; const el = node.current; if (el) for (const p of TILT) el.style.removeProperty(p); };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const turn = (e: ReactPointerEvent) => {
    const b = box.current; if (!b) return;
    const x = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y = Math.min(1, Math.max(0, (e.clientY - b.top) / b.height));
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => { const el = node.current; if (!el) return;
      el.style.setProperty('--face-ry', `${((x - .5) * 10).toFixed(2)}deg`); el.style.setProperty('--face-rx', `${((.5 - y) * 5).toFixed(2)}deg`); el.style.setProperty('--face-sx', `${(100 - x * 100).toFixed(1)}%`); });
  };
  const print = shop(entry, day && entry.imageDay ? 'card-print-day.png' : 'card-print.png');
  // the morph's names (theme-plate, theme-print) are given by the stylesheet to the parts that carry data-vt (the picture and the name carry their own)
  return <div className="themes-face" ref={node} data-vt={named || undefined} style={{ '--face-print': `url("${print}")`, '--face-no': `url("${shop(entry, 'card-no.png')}")`, '--face-lockup': LOCKUP } as CSSProperties}
    onPointerEnter={() => { if (!quiet()) box.current = node.current?.getBoundingClientRect() ?? null; }} onPointerMove={turn} onPointerLeave={rest} onPointerDown={rest}>
    {children}
    <span className="themes-face-print" data-vt={named || undefined} aria-hidden="true"><span className="themes-face-light"/><span className="themes-face-lockup"/></span>
    <span className="themes-face-foil" aria-hidden="true"/><span className="themes-band" ref={band} aria-hidden="true"/><span className="themes-face-sheen" aria-hidden="true"/><span className="themes-face-edge" aria-hidden="true"/>
  </div>;
}

export default function ThemesPage({ state, dispatch }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void }) {
  // 14.9: a theme's parts can come from Acira Cloud after the app is out (desktop/theme-packs.cjs REMOTE): opening Themes asks for a newer pack index
  useEffect(() => { void refreshPacks(); }, []);
  const shown$ = state.settings, list = shopThemes(REAL_REFERENCE).map(theme => theme.entry), day = useLightLook(shown$.appearance);
  // Try (8 Dec): a theme worn for a moment is laid over the state by App (templates/preview.ts); the buttons read the look that is really yours (the preview's base)
  const preview = useSyncExternalStore(subscribeThemePreview, themePreview);
  const s: Settings = preview ? { ...shown$, template: preview.base, themeTweaks: preview.baseTweaks } : shown$;
  // the cards in the shop's order (round 2: no hero; the family is the shop)
  const grid = list;
  // the ground behind the cards (ShopGround): a card pointed at, or reached with the keyboard, puts its theme there
  const ground = useRef<(name: string | null) => void>(() => undefined);
  const grounds = (name: string) => ({ onPointerEnter: () => ground.current(name), onPointerLeave: () => ground.current(null),
    onFocus: (e: ReactFocusEvent) => { if (e.target.matches(':focus-visible')) ground.current(name); }, onBlur: () => ground.current(null) });
  const [open, setOpen] = useState<string | null>(null), [named, setNamed] = useState<string | null>(null), [enter, setEnter] = useState<'open' | 'close' | null>(null), [said, setSaid] = useState(''), [chips, setChips] = useState(false), [large, setLarge] = useState<'ready' | 'late' | null>(null);
  const root = useRef<HTMLDivElement>(null), bands = useRef(new Map<string, HTMLSpanElement>()), scroll = useRef(0), busy = useRef(false), [cardWidth, setCardWidth] = useState(280);
  const update = (patch: Partial<Settings>) => dispatch({ type: 'settings.update', patch } as BrowserAction);
  const [trying, setTrying] = useState<string | null>(null), [drafts, setDrafts] = useState<Record<string, ThemeTweaks>>({}), [code, setCode] = useState(''), [codeBad, setCodeBad] = useState(false), [copied, setCopied] = useState(false);
  const owned = (name: string) => themeButton(s, name) !== 'get';
  /** A theme's dials: the stored ones for a theme of yours, else the ones set here (a pasted code, the part toggles) until it is got. */
  const tweaksOf = (name: string): ThemeTweaks => wornLook((owned(name) ? s.themeTweaks?.[name] : drafts[name]) ?? {}, s.template === name && !(preview && 'appearance' in preview.settings), s.appearance);
  const previewSettings = (entry: TemplateEntry, tweaks: ThemeTweaks): Partial<Settings> => ({ ...themeSettings(entry, tweaks), noelOn: false, template: entry.name, themeTweaks: { ...(s.themeTweaks ?? {}), [entry.name]: tweaks } });
  /** Try on: the theme comes on the whole window from `origin` (the reveal), held only in the interface. */
  // the theme Try is asked for now: a release that comes before the look is ready must not leave it on (the preview is put on only while still wanted)
  const wanted = useRef<string | null>(null);
  const startTry = (entry: TemplateEntry, origin: MorphOrigin | null) => {
    const p0 = themePreview(), base = p0?.base ?? s.template ?? '', baseTweaks = p0 ? p0.baseTweaks : s.themeTweaks, tweaks = tweaksOf(entry.name);
    wanted.current = entry.name; setTrying(entry.name);
    return themeMorph({ apply: () => { if (wanted.current === entry.name) setThemePreview({ name: entry.name, settings: previewSettings(entry, tweaks), base, baseTweaks }); }, done: () => wanted.current !== entry.name || document.documentElement.dataset.template === entry.name, origin, direction: 'in', prepare: () => prepareTemplate(entry.name, 600, lightPage()) });
  };
  /** Try off: your own look again, closing into `origin` (or at once, with no motion). */
  const endTry = (origin: MorphOrigin | null, motion = true) => {
    wanted.current = null; const p = themePreview(); setTrying(null); if (!p) return;
    if (!motion) { setThemePreview(null); return; }
    const back = p.base, root = document.documentElement;
    void themeMorph({ apply: () => setThemePreview(null), done: () => (back ? root.dataset.template === back : !root.hasAttribute('data-template')), origin, direction: 'out' });
  };
  // Save picture: after a Try in the details, a picture of your own window wearing the theme (main takes it: desktop/theme-capture.cjs), held in memory until the details close
  const [shot, setShot] = useState<{ name: string; blob: Blob } | null>(null), [saving, setSaving] = useState<'busy' | 'saved' | 'failed' | null>(null);
  const dropShot = () => setShot(null);
  const takeShot = async (name: string) => {
    // the reveal is over; the frame light's own fade (200 ms) settles first, then one picture, only if the theme is still worn
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => window.setTimeout(resolve, 260))));
    if (wanted.current !== name || themePreview()?.name !== name) return;
    const blob = await captureWindow(); if (!blob || wanted.current !== name) return;
    setSaving(null); setShot({ name, blob });
  };
  const savePicture = async (entry: TemplateEntry) => {
    if (!shot || shot.name !== entry.name || saving === 'busy') return;
    setSaving('busy');
    const done = await saveThemePicture(shot.blob, world(entry, day, 1680), focusOf(entry, day), entry.settings.browserTint ?? '#18181b', entry.title, entry.name);
    setSaving(done.ok ? 'saved' : done.reason === 'cancelled' ? null : 'failed');
  };
  // Hold to compare: holding the world picture while the theme is on (Try or In use) shows your look before it, for as long as you hold; nothing is written
  const compareFrom = useRef<ThemePreview | null | undefined>(undefined);
  const compareStart = (entry: TemplateEntry) => {
    if (compareFrom.current !== undefined) return;
    const p = themePreview();
    if (p && p.name === entry.name) { compareFrom.current = p; setThemePreview(null); }
    else if (!p && s.template === entry.name) { compareFrom.current = null; setThemePreview({ name: '', settings: themeOffSettings(s), base: s.template, baseTweaks: s.themeTweaks }); }
  };
  const compareEnd = () => { const back = compareFrom.current; if (back === undefined) return; compareFrom.current = undefined; setThemePreview(back && wanted.current === back.name ? back : null); };
  useEffect(() => () => { wanted.current = null; compareFrom.current = undefined; setThemePreview(null); forgetPrepared(); }, []);   // (the window's picture goes with the page's state; the sheets made ready here go too)   // leaving the page: nothing worn stays
  /** The dials changed: kept for a theme of yours, held here for one not yet yours; what is worn now follows at once. */
  const setTweaks = (entry: TemplateEntry, tweaks: ThemeTweaks) => {
    if (owned(entry.name)) {
      const themeTweaks = { ...(s.themeTweaks ?? {}), [entry.name]: tweaks }, was = tweaksOf(entry.name);
      const putOn = (tweaks.accent ?? 0) !== (was?.accent ?? 0) || (tweaks.look ?? 'follow') !== (was?.look ?? 'follow');
      // a new accent or Look on the theme in use: the theme is put on again with it, so the person's own values stay kept for None
      update(putOn && s.template === entry.name ? { themeTweaks, template: entry.name } : { themeTweaks });
    } else setDrafts(d => ({ ...d, [entry.name]: tweaks }));
    const p = themePreview(); if (p && p.name === entry.name) setThemePreview({ ...p, settings: previewSettings(entry, tweaks), baseTweaks: owned(entry.name) ? { ...(s.themeTweaks ?? {}), [entry.name]: tweaks } : p.baseTweaks });
  };
  // press and hold a card's picture (or hold Space on the card): the window wears the theme while you hold; a short press opens the details as before
  const HOLD_MS = 250, hold = useRef<{ timer: number; on: boolean } | null>(null), suppress = useRef(false), [held, setHeld] = useState<string | null>(null);
  // the card shows it is held from the first frame (its shadow deepens, its plate's bloom at full; nothing moves), and lets go on release (art lead, R4)
  const holdStart = (entry: TemplateEntry, origin: MorphOrigin) => { if (hold.current) return; setHeld(entry.name); const h = { timer: window.setTimeout(() => { if (hold.current === h) { h.on = true; startTry(entry, origin); } }, HOLD_MS), on: false }; hold.current = h; };
  const holdEnd = (origin: MorphOrigin | null): boolean => { setHeld(null); const h = hold.current; hold.current = null; if (!h) return false; window.clearTimeout(h.timer); if (h.on) endTry(origin); return h.on; };
  const pointerHold = (entry: TemplateEntry) => ({
    // the theme's look is made ready while the card is pointed at (and at the press), so a hold shows it the moment the threshold passes
    onPointerEnter: () => { void prepareTemplate(entry.name, 600, lightPage()); },
    // the card holds the pointer while pressed: the reveal's view transition takes the window's picture, and without the capture the pointer seemed to leave the card at once
    onPointerDown: (e: ReactPointerEvent) => { if (e.button !== 0 || !e.isPrimary) return; void prepareTemplate(entry.name, 600, lightPage()); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the release still ends it */ } holdStart(entry, { x: e.clientX, y: e.clientY }); },
    onPointerUp: (e: ReactPointerEvent) => { if (holdEnd({ x: e.clientX, y: e.clientY })) suppress.current = true; },
    onPointerCancel: (e: ReactPointerEvent) => { holdEnd({ x: e.clientX, y: e.clientY }); },
    onLostPointerCapture: (e: ReactPointerEvent) => { if (holdEnd({ x: e.clientX, y: e.clientY })) suppress.current = true; },
    // leaving the card before the hold has begun is no hold
    onPointerLeave: () => { const h = hold.current; if (h && !h.on) { window.clearTimeout(h.timer); hold.current = null; setHeld(null); } },
  });
  const keyHold = (entry: TemplateEntry) => ({
    onFocus: () => { void prepareTemplate(entry.name, 600, lightPage()); },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => { if (e.key !== ' ') return; e.preventDefault(); if (!e.repeat) holdStart(entry, centre(e.currentTarget.querySelector('.themes-pic'))!); },
    onKeyUp: (e: ReactKeyboardEvent<HTMLElement>) => { if (e.key !== ' ') return; e.preventDefault(); if (!holdEnd(centre(e.currentTarget.querySelector('.themes-pic')))) void openDetails(entry); },
  });
  /** A theme code pasted at the end of the shop: read strictly (themeCode.ts); a good one opens its theme with those dials, and Try on. */
  const openCode = () => {
    const parsed = readThemeCode(code, list.map(e => e.name)), entry = parsed && list.find(e => e.name === parsed.name);
    if (!parsed || !entry) { setCodeBad(true); return; }
    setCodeBad(false); setCode(''); setTweaks(entry, parsed.tweaks);
    void openDetails(entry).then(() => window.setTimeout(() => { void startTry(entry, null).then(() => takeShot(entry.name)); }, 700 * pace()));
  };

  // the cards' picture: card.webp where a card is 280 or narrower, card-wide.webp above (two columns); the grid's width is read when it changes, never in a motion
  const gridRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = gridRef.current; if (!node || typeof ResizeObserver === 'undefined') return;
    const measure = () => { const w = node.clientWidth, cols = Math.max(1, Math.floor((w + 24) / (240 + 24))); setCardWidth(Math.round((w - 24 * (cols - 1)) / cols)); };
    measure(); const ro = new ResizeObserver(measure); ro.observe(node); return () => ro.disconnect();
  }, [open]);

  /** "Get": the label and price change (the button's own 150 ms), once a band of the theme's light crosses its plate from the lamp end, and the live region says so. */
  const get = (entry: TemplateEntry, where: string) => {
    update(getThemePatch(s, entry.name)); setSaid(t('themes.isYours', { title: entry.title }));
    if (drafts[entry.name]?.live) beginGet(entry.name);   // the number the Live part says now is the one its progress counts to
    void getPack(entry.name, 'base');   // 14.9: its full-size pictures come down now (the shop's own picture of the world stands in on the New Tab meanwhile)
    // Live chosen before Get: kept with the theme, and its loop comes down after the pictures (one progress, in the Live part)
    const draft = drafts[entry.name]; if (draft?.live && packLive(entry.name)) { update({ themeTweaks: { ...(s.themeTweaks ?? {}), [entry.name]: draft } }); void getPack(entry.name, 'live'); }
    const band = bands.current.get(where); if (!band || quiet()) return;
    const plate = band.parentElement!.getBoundingClientRect().width, width = band.getBoundingClientRect().width;
    // the band moves on Acira's ease; its light (s) is scaled from zero on the clock: up over the first 30 %, back to zero over the rest
    const duration = 560 * pace();
    band.animate([{ translate: `${plate}px 0` }, { translate: `${-width}px 0` }], { duration, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    band.animate([{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], { duration, easing: 'linear' });
  };
  const centre = (el: Element | null): MorphOrigin | null => { const r = el?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; };
  // Use: the theme's look comes in from the button (morph.ts); "In use" does nothing
  const press = (entry: TemplateEntry, where: string, from: Element | null) => { const b = themeButton(s, entry.name);
    // Get while trying it keeps it: yours, on, with the dials it was worn with (the look does not change)
    if (b === 'get' && trying === entry.name) { const tweaks = drafts[entry.name]; get(entry, where); update(themeOnPatch(entry.name)); if (tweaks) update({ themeTweaks: { ...(s.themeTweaks ?? {}), [entry.name]: tweaks } }); wanted.current = null; setThemePreview(null); setTrying(null); return; }
    if (b === 'get') get(entry, where);
    else if (b === 'use') void themeMorph({ apply: () => update(themeOnPatch(entry.name)), done: () => document.documentElement.dataset.template === entry.name, origin: centre(from), direction: 'in', prepare: () => prepareTemplate(entry.name, 600, lightPage()) }); };
  // Remove: a theme in use draws back into the button first (the same reveal, closing), then it is not yours
  const remove = (name: string) => { const on = s.template === name, patch = removeThemePatch(s, name);
    void deletePack(name);   // 14.9: what it downloaded goes with it
    if (!on) { update(patch); return; }
    void themeMorph({ apply: () => update(patch), done: () => !document.documentElement.hasAttribute('data-template'), origin: centre(document.querySelector('.themes-remove')), direction: 'out' }); };
  const button = (entry: TemplateEntry, where: string, prominent: boolean) => { const b = themeButton(s, entry.name);
    return <button type="button" className={`acira-button themes-button${b === 'get' ? ' acira-button-primary' : ''}${prominent ? ' acira-button-prominent' : ''}`} data-state={b}
      aria-pressed={b === 'in-use' ? true : undefined} aria-disabled={b === 'in-use' ? true : undefined} aria-label={`${t(words[b])}: ${entry.title}`} onClick={event => press(entry, where, event.currentTarget)}
      onPointerEnter={b === 'use' ? () => void prepareTemplate(entry.name, 600, lightPage()) : undefined} onFocus={b === 'use' ? () => void prepareTemplate(entry.name, 600, lightPage()) : undefined}>{t(words[b])}</button>; };
  const price = (entry: TemplateEntry) => <span className="themes-price">{t(themeButton(s, entry.name) === 'get' ? 'themes.free' : 'themes.yours')}</span>;
  const band = (where: string) => (node: HTMLSpanElement | null) => { if (node) bands.current.set(where, node); else bands.current.delete(where); };

  /** Opening: the pressed card becomes the details view in one motion (a view transition: its plate and its picture carry the names). Closing: the same backwards. */
  const switchTo = (next: string | null, from: string) => {
    if (busy.current) return; busy.current = true;
    const app = root.current, done = () => { busy.current = false; };
    const commit = () => {
      flushSync(() => { setOpen(next); setNamed(next ?? from); setChips(!!next && quiet()); setEnter(quiet() ? null : next ? 'open' : 'close'); });
      if (next) { app?.scrollTo(0, 0); document.getElementById('themes-details-name')?.focus({ preventScroll: true }); }
      else { app?.scrollTo(0, scroll.current); document.querySelector<HTMLElement>(`[data-theme-open="${from}"]`)?.focus({ preventScroll: true }); }
    };
    const start = viewTransition();
    if (next) scroll.current = app?.scrollTop ?? 0;
    if (!start || quiet()) { commit(); setNamed(null); done(); return; }
    flushSync(() => setNamed(from));
    const html = document.documentElement; html.dataset.themeSwitch = next ? 'open' : 'close'; html.style.setProperty('--theme-vt', `${(next ? 520 : 480) * pace()}ms`);
    const transition = start(commit);
    void transition.finished.catch(() => {}).finally(() => { delete html.dataset.themeSwitch; html.style.removeProperty('--theme-vt'); if (next) setChips(true); setNamed(null); setEnter(null); done(); });
  };
  const openDetails = async (entry: TemplateEntry) => {
    if (busy.current || open) return;
    // the large picture: decoded before the motion starts (150 ms at most); if it is late the card's picture opens and the large one comes in over it when ready
    const img = new Image(); img.src = world(entry, day, 1680);
    const ready = await Promise.race([img.decode().then(() => true, () => false), new Promise<boolean>(resolve => window.setTimeout(() => resolve(false), 150))]);
    setLarge(ready ? 'ready' : 'late');
    switchTo(entry.name, entry.name);
  };
  const close = () => { if (!open) return; compareEnd(); endTry(null, false); dropShot(); setSaving(null); switchTo(null, open); };
  useEffect(() => {
    if (!open) return;
    // Escape closes the details: the app hands the key to its pages first (App's escape: the event 'acira-escape'; main takes the key itself, so it never comes as a keydown)
    const onEscape = (event: Event) => { event.preventDefault(); close(); };
    document.addEventListener('acira-escape', onEscape); return () => document.removeEventListener('acira-escape', onEscape);
  });

  // the world itself (the theme's own picture, at its focal point), never a picture of Acira (8 Dec, the audit); press and hold the card (its open target covers the picture) to wear the theme
  const picture = (entry: TemplateEntry, sizes: string) => { const [fx, fy] = focusOf(entry, day);
    return <span className="themes-pic" data-vt={(named === entry.name && !open) || undefined}><img className="themes-img" src={world(entry, day, 560)} srcSet={`${world(entry, day, 560)} 560w, ${world(entry, day, 840)} 840w, ${world(entry, day, 1680)} 1680w`} sizes={sizes}
      style={{ objectPosition: `${fx * 100}% ${fy * 100}%` }} alt="" loading="lazy" decoding="async" draggable={false}/></span>; };
  const clicked = (entry: TemplateEntry) => { if (suppress.current) { suppress.current = false; return; } void openDetails(entry); };
  const card = (entry: TemplateEntry) => <article key={entry.name} className="themes-card" aria-labelledby={`themes-name-${entry.name}`} data-theme={entry.name} data-state={themeButton(s, entry.name)} data-held={held === entry.name || undefined} {...grounds(entry.name)}>
    <Face entry={entry} day={day} named={named === entry.name && !open} band={band(`card:${entry.name}`)}>
      <button type="button" className="themes-card-open" data-theme-open={entry.name} aria-label={t('themes.details', { title: entry.title })} onClick={() => clicked(entry)} {...keyHold(entry)} {...pointerHold(entry)}>
        {picture(entry, `${cardWidth}px`)}
        <span className="themes-name themes-face-name" id={`themes-name-${entry.name}`} data-vt={(named === entry.name && !open) || undefined} style={nameFace(entry.name, 'card')}>{entry.title}</span>
      </button>
    </Face>
    {/* under the card, on the page's own surface: its line, the price word, the button (the family picture's captions) */}
    <div className="themes-caption"><div className="themes-caption-text"><span className="themes-line">{wordsOf(entry, day).line}</span>{price(entry)}</div>{button(entry, `card:${entry.name}`, false)}</div>
  </article>;

  /** "Create your own" (founder, 7 Dec: a connection between the shop and his own colours): a card made like the others, its plate your own colours as they are now,
   *  and one button that opens Settings > Appearance at the colours. Your own saved themes (a later step) will come from the colour editor; this card only reads settings. */
  const ownCard = () => {
    // your colours: the one in use with its gradient when you are on your own colours, else your saved swatches, else none yet (a neutral dark plate)
    const hex = (c: unknown): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
    const own = (s.colorPreset === 'Own' ? [s.browserTint, ...(s.frameGradient ?? [])] : s.ownColours ?? []).filter(hex).slice(0, 6);
    // the page's appearance (the field is your look in it: Light your light tint, Dark your dark one); with none of your own, the finish in use as Acira draws it
    const lightLook = s.appearance === 'light' || (s.appearance === 'system' && typeof matchMedia === 'function' && !matchMedia('(prefers-color-scheme: dark)').matches);
    const finish = appearancePalettes.find(p => p.name === s.colorPreset) ?? defaultAppearancePalette;
    const colours = own.length ? own : [lightLook ? finish.light : finish.dark];
    const fill = colours.length > 1 ? `linear-gradient(135deg, ${colours.join(', ')})` : colours[0];
    // the tiles on it: your own colours, or Acira's own finishes to start from (each drawn as the Settings swatch is: its light half and its dark half)
    const tiles: { key: string; background: string; band?: string }[] = own.length ? own.map(c => ({ key: c, background: c })) : OWN_BANDS
      .map(p => ({ key: p.name, background: `linear-gradient(135deg, ${p.light} 50%, ${p.dark} 50%)`, band: `linear-gradient(to bottom right, ${p.light} 50%, ${p.dark} 50%)` }));
    // the ink follows what the face shows (art lead, Light, N1; try 15: the bands, not the tint under them): dark ink on a light face, light ink with a deeper foot on a dark one
    const darkInk = ownInk(ownFaceColours(own)) === 'dark', background = darkInk ? fill : `linear-gradient(180deg, rgb(0 0 0 / .04) 0%, rgb(0 0 0 / .30) 100%), ${fill}`;
    return <article key="own" className="themes-card themes-own" aria-labelledby="themes-name-own" data-theme="own">
      {/* a card like the others: your own colours are its face (or, with none yet, Acira's own finishes as six bands, each drawn as its swatch is: art lead, S2) */}
      <div className="themes-face themes-face-own" data-ink={darkInk ? 'dark' : undefined} style={{ background, '--face-lockup': LOCKUP } as CSSProperties}>
        {own.length
          ? <span className="themes-pic themes-own-pic" style={{ background: fill }} aria-hidden="true"><span className="themes-own-tiles">{tiles.map(tile => <i key={tile.key} className="themes-own-tile" style={{ background: tile.background }}/>)}</span></span>
          : <span className="themes-pic themes-own-pic themes-own-bands" aria-hidden="true">{tiles.map((tile, i) => <i key={tile.key} className="themes-own-band"
              // one line across the whole picture, corner to corner as the swatch's own diagonal (each band its own two colours, split where that line crosses it): the band shows its slice of a picture-wide gradient
              style={{ backgroundImage: tile.band, backgroundSize: `${tiles.length * 100}% 100%`, backgroundPosition: `${tiles.length > 1 ? (i / (tiles.length - 1)) * 100 : 0}% 0` }}/>)}</span>}
        <span className="themes-face-print" aria-hidden="true"><span className="themes-face-light"/><span className="themes-face-lockup"/></span>
        <span className="themes-name themes-face-name" id="themes-name-own">{t('themes.own.title')}</span>
        <span className="themes-face-edge" aria-hidden="true"/>
      </div>
      <div className="themes-caption"><div className="themes-caption-text"><span className="themes-line">{t('themes.own.line')}</span></div>
        <button type="button" className="acira-button themes-button" onClick={() => openSettings(state, dispatch, { section: 'Appearance', setting: 'glass-finish' })}>{t('themes.own.create')}</button></div>
    </article>; };
  const shown = open ? list.find(e => e.name === open) : null;
  const inUse = list.some(e => e.name === s.template) ? s.template! : list[0].name;
  const groundOf = (name: string) => shop(list.find(e => e.name === name) ?? list[0], groundFile(day));
  return <>
  <ShopGround opened={open} base={inUse} picture={groundOf} point={ground} quiet={quiet} pace={pace}/>
  <div className="ed-library lib themes-page" ref={root}>
    <div className="lib-inner themes-shop" hidden={!!shown} inert={!!shown || undefined} data-enter={enter === 'close' || undefined}>
      <header className="lib-head"><div><h1 className="themes-title">{t('themes.title')}</h1><p className="themes-lede">{t('themes.lede')}</p></div></header>
      <div className="themes-grid" ref={gridRef}>{grid.map(card)}{ownCard()}</div>
      <MadeByYou state={state} dispatch={dispatch}/>
      <form className="themes-code" onSubmit={e => { e.preventDefault(); openCode(); }}>
        <label className="themes-code-title" htmlFor="themes-code-field">{t('themes.code.title')}</label>
        <span className="themes-code-row"><input id="themes-code-field" className="themes-code-field" value={code} maxLength={CODE_MAX * 2} spellCheck={false} autoComplete="off" placeholder={t('themes.code.placeholder')}
          onChange={e => { setCode(e.target.value); setCodeBad(false); }} aria-invalid={codeBad || undefined} aria-describedby={codeBad ? 'themes-code-bad' : undefined}/>
          <button type="submit" className="acira-button" disabled={!code.trim()}>{t('themes.code.open')}</button></span>
        {codeBad && <p className="themes-code-bad" id="themes-code-bad" role="alert">{t('themes.code.bad')}</p>}
      </form>
    </div>
    {shown && <Details entry={shown} day={day} settings={s} button={button} price={price} band={band(`details:${shown.name}`)} onBack={close} onRemove={() => remove(shown.name)} named={named === shown.name} entering={enter === 'open'}
      trying={trying === shown.name} onTry={el => { if (trying === shown.name) endTry(centre(el)); else void startTry(shown, centre(el)).then(() => takeShot(shown.name)); }} tweaks={tweaksOf(shown.name)} onTweaks={tw => setTweaks(shown, tw)}
      onCompare={on => (on ? compareStart(shown) : compareEnd())} shot={shot?.name === shown.name ? shot.blob : null} saving={saving} onSave={() => void savePicture(shown)}
      copied={copied} onCopy={() => { void navigator.clipboard?.writeText(writeThemeCode(shown.name, tweaksOf(shown.name))).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }, () => undefined); }}/>}
    <p className="themes-live" aria-live="polite">{said}</p>
  </div></>;
}

const PARTS = ['picture', 'light', 'tabs'] as const, COMPARE_MS = 160;
const partWords = { picture: 'themes.part.picture', light: 'themes.part.light', tabs: 'themes.part.tabs' } as const;

/**
 * The details (8 Dec, the audit): the world on top, the name large over its darker side, Try and Get on it; the three part toggles under it (what each part is, shown by
 * switching it, in place of the old labels); one quiet line (the material, after what inspired it, and a credit); the two sentences; for a theme of yours, its code and Remove.
 */
function Details({ entry, day: dayLook, settings, button, price, band, onBack, onRemove, named, entering, trying, onTry, tweaks, onTweaks, copied, onCopy, onCompare, shot, saving, onSave }: {
  entry: TemplateEntry; day: boolean; settings: Settings; named: boolean; entering: boolean; trying: boolean; onTry: (el: Element) => void; tweaks: ThemeTweaks; onTweaks: (tweaks: ThemeTweaks) => void; copied: boolean; onCopy: () => void;
  onCompare: (on: boolean) => void; shot: Blob | null; saving: 'busy' | 'saved' | 'failed' | null; onSave: () => void;
  button: (entry: TemplateEntry, where: string, prominent: boolean) => ReactNode; price: (entry: TemplateEntry) => ReactNode; band: (node: HTMLSpanElement | null) => void; onBack: () => void; onRemove: () => void;
}) {
  // Day | Night (the art lead, 8 Dec): the details' world in one light or the other, pressed; it opens on the one that matches Acira's appearance and changes nothing else
  const pair = !!entry.imageDay, [day, setDay] = useState(dayLook), [was, setWas] = useState<boolean | null>(null);
  useEffect(() => { setDay(dayLook); setWas(null); }, [dayLook, entry.name]);
  const choose = (next: boolean) => { if (next === day) return; setWas(quiet() ? null : day); setDay(next); };
  const about = localAbout(entry.name), words = wordsOf(entry, day), [fx, fy] = focusOf(entry, day), side = fx > 0.5 ? 'left' : 'right';
  const worldImg = (d: boolean, leaving = false) => { const [x, y] = focusOf(entry, d);
    return <img key={d ? 'day' : 'night'} className={`themes-img${leaving ? ' themes-img-was' : was !== null ? ' themes-img-in' : ''}`} src={world(entry, d, 1680)} srcSet={`${world(entry, d, 840)} 840w, ${world(entry, d, 1680)} 1680w`} sizes="840px"
      style={{ objectPosition: `${x * 100}% ${y * 100}%` }} alt="" decoding="async" draggable={false} onAnimationEnd={leaving ? undefined : () => setWas(null)}/>; };
  const mine = themeButton(settings, entry.name) !== 'get', on = (k: typeof PARTS[number]) => tweaks.parts?.[k] !== false;
  // Live (14.9): the theme's fourth part, when its pack carries a loop; the loop of the picture shown (night or day), its downloads, and why it is still (the part's tooltip)
  const packs = usePacks(), live = packLive(entry.name), hasLive = !!(live?.night || live?.day), liveOn = tweaks.live === true, [liveReason, setLiveReason] = useState<ThemeLiveReason | 'playing' | 'off'>('off');
  // each loop plays as soon as its own files are here, and leaves with its own picture (ui/liveWallpaper.ts drawLoops): under the one that replaces it
  const here = mine && liveOn ? liveHere(entry.name, packs) : undefined, { under, leaving: goes, now } = useDrawnLoops(`${entry.name} ${pair && day ? 'day' : 'night'}`, (pair && day ? here?.day : here?.night) ?? null);
  // what this theme still needs comes before another theme's downloads while it is open (the worn one's stay first: desktop/theme-packs.cjs)
  useEffect(() => { void openPack(entry.name); return () => { void openPack(''); }; }, [entry.name]);
  // Live on and a loop not here (a newer index added or changed one since): opening the theme brings it, as wearing it does (TemplateRoot.tsx)
  // never a theme just removed (themePacks mayFetchItself): part of the condition, so the Get that clears it (its answer re-renders this page) runs the effect again
  const missing = mine && liveOn && hasLive && packState(entry.name, 'live', packs)?.state === 'missing' && mayFetchItself(entry.name);
  useEffect(() => { if (missing) void getPack(entry.name, 'live'); }, [missing, entry.name]);
  // hold to compare: only while the theme is on (Try, or In use); a short press does nothing, the hold begins after the cards' own threshold and ends on release
  const comparable = trying || themeButton(settings, entry.name) === 'in-use', timer = useRef(0), comparing = useRef(false);
  const holdOn = () => { if (!comparable || timer.current || comparing.current) return; timer.current = window.setTimeout(() => { timer.current = 0; comparing.current = true; onCompare(true); }, COMPARE_MS); };
  const holdOff = () => { window.clearTimeout(timer.current); timer.current = 0; if (comparing.current) { comparing.current = false; onCompare(false); } };
  useEffect(() => () => holdOff(), []);
  return <section className="lib-inner themes-details" aria-labelledby="themes-details-name" data-theme={entry.name} data-enter={entering || undefined}>
    <button type="button" className="acira-button acira-button-quiet themes-back" onClick={onBack}>
      <svg className="themes-back-glyph" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5L5.5 8l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg><span className="themes-title">{t('themes.back')}</span>
    </button>
    {/* the room (round 2, the founder's pick: "I like C when you open a certain theme"): the theme's own picture, blurred and baked small (bake-shop-cards.py),
        is the light of the room in Dark, and in Light the picture that lies behind the page (both pictures of a pair: the panel belongs to the page); the picture hangs in the middle with the card's shape and corners, so the pressed card
        becomes it in one motion (the card's plate the room, its picture this one, its name this name); Day | Night in the corner; under the picture its
        material, its name, its line and its actions */}
    <div className="themes-room" data-vt={named || undefined} style={{ '--room-light': `url("${shop(entry, dayLook ? groundFile(true) : day && entry.imageDay ? 'room-day.webp' : 'room.webp')}")`, '--room-accent': about.colours[3] } as CSSProperties}>
      <span className="themes-room-light" aria-hidden="true"/><span className="themes-band" ref={band} aria-hidden="true"/>
      {pair && <div className="themes-daynight"><Segmented label={t('themes.part.picture')} value={day ? 'day' : 'night'} options={[['day', t('themes.day'), t('themes.dayPicture')], ['night', t('themes.night'), t('themes.nightPicture')]] as const} onChange={v => choose(v === 'day')}/></div>}
      <span className="themes-pic themes-world themes-room-pic" data-vt={named || undefined} data-compare={comparable || undefined} tabIndex={comparable ? 0 : undefined} role={comparable ? 'button' : undefined}
        aria-label={comparable ? t('themes.compare') : undefined}
        onPointerDown={e => { if (e.button !== 0 || !e.isPrimary || !comparable) return; try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the release still ends it */ } holdOn(); }}
        onPointerUp={holdOff} onPointerCancel={holdOff} onLostPointerCapture={holdOff}
        onKeyDown={e => { if (e.key !== ' ' || !comparable) return; e.preventDefault(); if (!e.repeat) holdOn(); }} onKeyUp={e => { if (e.key !== ' ') return; e.preventDefault(); holdOff(); }} onBlur={holdOff}>
        {was !== null && worldImg(was, true)}{was !== null && under && <ThemeLive key={under.key} loop={under.loop} reduced={settings.reducedMotion === true} active={under.active} position={focusOf(entry, was)}/>}{worldImg(day)}
        {/* Live (14.9): once its loop is here, the picture plays it right here, by the same rules as the New Tab; switched off, it fades back to the still */}
        {goes && <ThemeLive key={goes.key} loop={goes.loop} reduced={settings.reducedMotion === true} active={goes.active} position={focusOf(entry, day)}/>}
        {now && <ThemeLive key={now.key} loop={now.loop} reduced={settings.reducedMotion === true} active={now.active} position={focusOf(entry, day)} onReason={setLiveReason}/>}
      </span>
      <span className="themes-room-mark themes-enter">{about.quiet}</span>
      <h2 className="themes-details-name themes-name" id="themes-details-name" tabIndex={-1} data-vt={named || undefined} style={nameFace(entry.name)}>{entry.title}</h2>
      {/* the words cross-fade with the picture: the leaving ones stay drawn in the same cell and fade out while the new ones fade in (never an empty line: try 8) */}
      <span className="themes-world-line themes-swap themes-enter">{pair && <span className="themes-swap-item themes-swap-size" aria-hidden="true">{wordsOf(entry, !day).line}</span>}{was !== null && <span key={was ? 'day' : 'night'} className="themes-swap-item themes-swap-out" aria-hidden="true">{wordsOf(entry, was).line}</span>}<span key={day ? 'day' : 'night'} className={`themes-swap-item${was !== null ? ' themes-swap-in' : ''}`}>{words.line}</span></span>
      <span className="themes-details-act themes-enter">{price(entry)}
        {/* Try only while the theme is not the one on (art lead, M1: beside In use it means nothing) */}
        {(trying || themeButton(settings, entry.name) !== 'in-use') && <button type="button" className="acira-button acira-button-prominent themes-try" aria-pressed={trying} onClick={e => onTry(e.currentTarget)}>{t(trying ? 'themes.trying' : 'themes.try')}</button>}
        {button(entry, `details:${entry.name}`, true)}</span>
    </div>
    {comparable && <p className="themes-compare-hint" id="themes-compare-hint">{t('themes.compare')}</p>}
    <div className="themes-below themes-enter">
    <div className="themes-parts" role="group" aria-label={entry.title}>
      {/* on: Acira's selected look with a check; off: the quiet button, its word at 64 % (art lead, R1: readable without trying it) */}
      {PARTS.map(k => <button key={k} type="button" className={`acira-button themes-part${on(k) ? '' : ' acira-button-quiet'}`} aria-pressed={on(k)} onClick={() => onTweaks({ ...tweaks, parts: { ...tweaks.parts, [k]: !on(k) } })}>
        {on(k) && <svg className="themes-part-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2l2.3 2.3 4.7-4.9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}{t(partWords[k])}</button>)}
      {hasLive && <LivePart on={liveOn} mine={mine} live={packState(entry.name, 'live', packs)} base={packState(entry.name, 'base', packs)} left={leftToGet(entry.name, packs)} progress={getProgress(entry.name, packs)} reason={liveReason}
        onToggle={() => { const next = !liveOn; onTweaks(withLive(tweaks, next)); if (next && mine) { beginGet(entry.name); if (!packReady(entry.name, 'base', packs)) void getPack(entry.name, 'base'); void getPack(entry.name, 'live'); } if (!next && packState(entry.name, 'live', packs)?.state === 'downloading') void deletePack(entry.name, 'live'); }}
        onRetry={() => { if (!packReady(entry.name, 'base', packs)) void getPack(entry.name, 'base'); void getPack(entry.name, 'live'); }}/>}
    </div>
    {/* the power note: from the first time Live is switched on, and only while it is on */}
    {hasLive && liveOn && <p className="themes-compare-hint themes-live-note">{t('themes.live.note')}</p>}
    {/* the cell holds the other picture's words too, unseen and unread, so it is always as tall as the longer of the two and nothing below it moves (the art lead: no motion beats a smooth one) */}
    <p className="themes-about themes-swap">{pair && <span className="themes-swap-item themes-swap-size" aria-hidden="true">{wordsOf(entry, !day).sentences.join(' ')}</span>}{was !== null && <span key={was ? 'day' : 'night'} className="themes-swap-item themes-swap-out" aria-hidden="true">{wordsOf(entry, was).sentences.join(' ')}</span>}<span key={day ? 'day' : 'night'} className={`themes-swap-item${was !== null ? ' themes-swap-in' : ''}`}>{words.sentences.join(' ')}</span></p>
    {/* the facts, in the member cards' order: a small label over each value (MEMBER SINCE over its month) */}
    <dl className="themes-facts">
      <div className="themes-fact"><dt className="themes-fact-label">{t('themes.inspiredBy')}</dt><dd className="themes-fact-value">{inspiredByLine(entry.name)}</dd></div>
      <div className="themes-fact"><dt className="themes-fact-label">{t('themes.material')}</dt><dd className="themes-fact-value">{about.quiet}</dd></div>
      <div className="themes-fact themes-fact-wide"><dt className="themes-fact-label">{t('themes.colours')}</dt><dd className="themes-fact-value"><span className="themes-colours">{about.colours.map(c => <i key={c} className="themes-colour" style={{ background: c }} aria-label={c}/>)}</span></dd></div>
    </dl>
    <p className="themes-quiet-line">{t('themes.credit', { when: themeMade(entry.made, currentLocale()) })}</p>
    </div>
    {/* your window wearing it: the picture taken after the Try, on the theme's plate, with Save picture beside it (the Founding card's words and save path) */}
    {shot && <figure className="themes-shot">
      <span className="themes-shot-plate"><ShotCanvas shot={shot}/></span>
      <figcaption className="themes-shot-act"><button type="button" className="acira-button themes-save" disabled={saving === 'busy'} onClick={onSave}>{t('memberCard.savePicture')}</button>
        <span className="themes-shot-said" role="status">{saving === 'saved' ? t('memberCard.pictureSaved') : saving === 'failed' ? t('memberCard.failed') : ''}</span></figcaption>
    </figure>}
    {mine && <Dials entry={entry} tweaks={tweaks} onTweaks={onTweaks}/>}
    {mine && <div className="themes-mine">
      <button type="button" className="acira-button acira-button-quiet themes-copy-code" onClick={onCopy}>{t(copied ? 'themes.code.copied' : 'themes.code.copy')}</button>
      <ConfirmAction className="themes-remove" label={t('themes.remove')} confirmLabel={t('themes.removeConfirm', { title: entry.title })} ariaLabel={t('themes.removeAria', { title: entry.title })} onConfirm={onRemove}/>
    </div>}
  </section>;
}

/** Make it yours (8 Dec): the theme's accents, its Light and Grain on Acira's own range slider (live on the window while you drag), Look, and Back to as made. */
function Dials({ entry, tweaks, onTweaks }: { entry: TemplateEntry; tweaks: ThemeTweaks; onTweaks: (tweaks: ThemeTweaks) => void }) {
  const changed = Object.keys(tweaks).some(k => (k === 'parts' ? Object.values(tweaks.parts ?? {}).some(v => v === false) : tweaks[k as keyof ThemeTweaks] !== undefined && !(k === 'light' && tweaks.light === 100) && !(k === 'grain' && tweaks.grain === 100) && !(k === 'accent' && tweaks.accent === 0) && !(k === 'look' && tweaks.look === 'follow') && !(k === 'live' && tweaks.live !== true)));
  return <section className="themes-group themes-dials" aria-labelledby="themes-make-head">
    <header className="lib-section-head themes-head"><h2 id="themes-make-head">{t('themes.make')}</h2></header>
    <div className="themes-dial"><span className="themes-dial-label">{t('themes.accent')}</span>
      <span className="themes-accents" role="radiogroup" aria-label={t('themes.accent')}>{entry.accents.map((c, i) => <button key={c} type="button" role="radio" aria-checked={(tweaks.accent ?? 0) === i} aria-label={c} className="themes-accent" style={{ background: c }} onClick={() => onTweaks({ ...tweaks, accent: i })}/>)}</span></div>
    <Slider label={t('themes.light')} min={50} max={140} made={100} value={tweaks.light ?? 100} onChange={v => onTweaks({ ...tweaks, light: v })}/>
    <Slider label={t('themes.grain')} min={0} max={100} value={tweaks.grain ?? 100} onChange={v => onTweaks({ ...tweaks, grain: v })}/>
    <div className="themes-dial"><span className="themes-dial-label">{t('themes.look')}</span>
      <Segmented label={t('themes.look')} value={tweaks.look ?? 'follow'} options={[['follow', t('themes.look.follow')], ['dark', t('themes.look.dark')]] as const} onChange={v => onTweaks({ ...tweaks, look: v })}/></div>
    {changed && <button type="button" className="acira-button acira-button-quiet themes-as-made" onClick={() => onTweaks({})}>{t('themes.asMade')}</button>}
  </section>;
}
/** Acira's own range slider (Settings' Transparency row: useRangeDraft, the same look); `made`: a 1 px tick under the track at the value the theme was made with (art lead, M2). */
function Slider({ label, min, max, made, value, onChange }: { label: string; min: number; max: number; made?: number; value: number; onChange: (value: number) => void }) {
  const { value: draft, bind } = useRangeDraft(value, onChange);
  return <label className="themes-dial"><span className="themes-dial-label">{label}</span>
    <span className="themes-range"><span className="themes-range-track"><input className="themes-range-input" type="range" min={min} max={max} step={1} value={draft} aria-label={label} style={{ '--fill': `${((draft - min) / (max - min)) * 100}%` } as CSSProperties} {...bind}/>
      {made !== undefined && <i className="themes-range-made" style={{ '--at': (made - min) / (max - min) } as CSSProperties} aria-hidden="true"/>}</span><span className="themes-range-value">{draft}%</span></span></label>;
}

/** The window's picture in the details, drawn on a canvas (the interface's policy loads no blob: pictures; a canvas needs none): at most 1680 px wide, the decoded picture let
 *  go once drawn, and the canvas emptied (width 0) when the picture goes, the details close or the page is left (art lead, S3). */
function ShotCanvas({ shot }: { shot: Blob }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    void createImageBitmap(shot).then(bitmap => {
      const canvas = ref.current;
      if (live && canvas) { const k = Math.min(1, 1680 / bitmap.width); canvas.width = Math.round(bitmap.width * k); canvas.height = Math.round(bitmap.height * k); canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height); }
      bitmap.close();
    }, () => undefined);
    return () => { live = false; const canvas = ref.current; if (canvas) { canvas.width = 0; canvas.height = 0; } };
  }, [shot]);
  return <canvas className="themes-shot-img" ref={ref} aria-hidden="true"/>;
}

/** Why a Live part that is on keeps its picture still (its tooltip); the passing reasons (another tab, another window, no input) say nothing. */
const LIVE_WHY = { battery: 'themes.live.why.battery', 'low-power': 'themes.live.why.lowPower', 'reduced-motion': 'themes.live.why.reducedMotion', 'not-efficient': 'themes.live.why.notEfficient', failed: 'themes.live.why.failed' } as const;
const liveWhy = (reason: ThemeLiveReason | 'playing' | 'off') => (Object.hasOwn(LIVE_WHY, reason) ? LIVE_WHY[reason as keyof typeof LIVE_WHY] : null);
/**
 * Live, the theme's fourth part (14.9, the team's pick B): the same toggle as Picture, Side light and Tabs.
 * - Off (or chosen before Get): the quiet button, with what pressing it downloads from here: the theme's missing pictures and loops, less what is on the disk already
 *   (nothing said when all of it is here).
 * - On and coming down: a ring of the real progress and "5 of 13 MB": the total is the number the button said, the pictures and the loops one progress.
 * - A failed download: the part says so and a press tries again. No dialog.
 * - On: the check. When the rules keep the picture still (battery, Low Power Mode, Reduce Motion, no hardware decoding), the part stays on and only its tooltip says why.
 */
function LivePart({ on, mine, live, base, left, progress: { done, total }, reason, onToggle, onRetry }: { on: boolean; mine: boolean; live?: ThemePackState; base?: ThemePackState; left: number; progress: { done: number; total: number }; reason: ThemeLiveReason | 'playing' | 'off'; onToggle: () => void; onRetry: () => void }) {
  const either = (state: ThemePackState['state']) => live?.state === state || base?.state === state;
  const loading = on && mine && either('downloading'), failed = on && mine && !loading && either('failed');
  const key = liveWhy(reason), why = failed ? t('themes.live.failed') : on && key ? t(key) : undefined;
  const mark = (path: string) => <svg className="themes-part-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>;
  return <button type="button" className={`acira-button themes-part themes-part-live${on ? '' : ' acira-button-quiet'}`} aria-pressed={on} title={why} data-live={failed ? 'failed' : loading ? 'loading' : on ? 'on' : 'off'} onClick={failed ? onRetry : onToggle}>
    {loading
      ? <span className="themes-live-ring" aria-hidden="true"><svg className="themes-live-ring-dial" viewBox="0 0 16 16"><circle className="themes-live-ring-track" cx="8" cy="8" r="6.4"/><circle className="themes-live-ring-fill" cx="8" cy="8" r="6.4" pathLength={100} strokeDasharray={`${total ? Math.round((done / total) * 100) : 0} 100`} transform="rotate(-90 8 8)"/></svg></span>
      : failed ? mark('M9.6 4.6A4 4 0 1 0 10 7M9.8 2.2v2.6H7.2') : on ? mark('M2.5 6.2l2.3 2.3 4.7-4.9') : mark('M1.4 4.4c1.4-1.3 2.8-1.3 4.2 0s2.8 1.3 4.2 0M1.4 7.6c1.4-1.3 2.8-1.3 4.2 0s2.8 1.3 4.2 0')}
    {t('themes.part.live')}
    {/* the progress keeps its width as it counts: the widest it can be ("13 of 13 MB") holds the cell, unseen */}
    {loading ? <span className="themes-live-size themes-live-count"><span className="themes-live-room" aria-hidden="true">{t('themes.live.progress', { done: wholeMegabytes(Math.max(total, 1e6)), total: megabytes(total) })}</span><span className="themes-live-now">{t('themes.live.progress', { done: wholeMegabytes(done), total: megabytes(total) })}</span></span>
      : failed ? <span className="themes-live-size">{t('themes.live.retry')}</span>
      : (!on || !mine) && left ? <span className="themes-live-size">{megabytes(left)}</span> : null}
  </button>;
}
