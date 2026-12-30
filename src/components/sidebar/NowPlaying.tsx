import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { runtime } from '../../runtime/client';
import { tabCardHost } from '../../runtime/tabCard';
import { tabDisplayTitle } from '../../runtime/tabTitle';
import type { BrowserAction, TabSession } from '../../runtime/types';
import { t } from '../../i18n';
import { mediaToggle } from '../../ui/mediaRows';
import { closedPanel, createVolumeSender, keyLevel, levelAt, muteToggle, rememberLevel, rememberedLevel, shownLevel, stepPanel, volumeChange, volumeGlyph, wheelLevel, type VolumeChange, type VolumeInput, type VolumePanel } from '../../ui/mediaVolume';
import { clock, glowColors, soundLookOf, pipState, positionNow, seekAt, seekRatio, trackText, type PlayerInfo } from '../../ui/nowPlaying';
import { flightCurve, flightStops, lineTrack, revealAt, rowTrack, wavesTrack, type Track } from '../../ui/nowPlayingMotion';
import { paletteFromColor, samplePalette } from '../../ui/nowPlayingPalette';
import { isMac } from '../../ui/platform';
import { MEDIA_REF, openBookmarkMenu } from '../../ui/bookmarkMenu';
import { motionSpeed } from '../../ui/sharedMotion';
import { shortcutFor, useShortcutKeys } from '../../ui/shortcutKeys';
import { useAura } from '../../ui/useAura';
import type { AuraSize } from '../../ui/nowPlayingAura';
import { stepTheLine } from '../../ui/nowPlayingLine';
import { useMediaInfo } from '../../ui/useMediaInfo';
import { noteUse } from '../../features/metrics/noteUse';
import { SoundToggle } from '../SoundToggle';
import { SiteIdentityIcon } from '../SiteIdentityIcon';
import { Line, PlayPause, Speaker } from './NowPlayingIcons';
import { useWindowInactive } from '../../ui/windowActive';
import './now-playing.css';

/** The now-playing card (Beta 14 N, approved look 13 Nov): a mini player for one tab that plays sound. Compact (48 px: artwork,
 * title, artist, the dot matrix) until a click opens it; open (122 px) it adds the seek bar and the controls. Both have a moving
 * glow of the artwork's own colours along the bottom edge (14.9: lower in the compact card). A click on a compact card opens it and keeps it open; a click on the
 * open card's header, anywhere else, or Esc folds it. Going to the tab is deliberate: the artwork, or the Go to tab button.
 * Every control reaches the page through main (desktop/media-controls.cjs); what the card shows is what the page says it plays. */

/** Pace of the card's own motion (track change, the volume morph): 0 when motion is off, .7 in Fast, 1 in Premium. */
const pace = (): number => { const speed = motionSpeed(); return speed === 'off' ? 0 : speed === 'fast' ? .7 : 1; };
/** The closed Mini rail, as miniRail.css names it: there the card is drawn as its artwork's tile and its play / pause. */
const MINI_RAIL_CLOSED = '.acira-sidebar.is-mini:not([data-mini=open])';

// ── The glow: the aura waves (src/ui/nowPlayingAura.ts, drawn by src/ui/useAura.ts) ─────────────────────────────────────────────
/** No artwork palette (yet): a quiet neutral light, four near-greys. */
const NEUTRAL_AURA = ['oklch(.74 .012 270)', 'oklch(.74 .01 250)', 'oklch(.74 .012 270)', 'oklch(.74 .01 250)'];
/** The card's glow size (14.9, founder 10 Dec 01:38: "the glow ... a little more better, like more bigger, but more logical"): crests a quarter
 * higher and 6 % more light than the new tab's tip (the shared default). Measured at six wave moments: the open seek row keeps at least 4.5:1
 * (dark 4.8, light 4.5 to 4.7; one and a half times higher crests fell to 3.7); the compact card squeezes the waves to today's height
 * (now-playing.css), so its artist line keeps today's contrast exactly, and its lining is this glow's own bottom. */
const NP_GLOW: AuraSize = { crest: 1.25, gain: 1.06 };

// ── Opening and folding (14.9, founder 10 Dec: "it's a little glitchy ... how it glitches when it collapses and expands") ──────────
// Every part of the card moves along ONE progress x (0 compact, 1 open) on ONE timing (ui/nowPlayingMotion.ts), so on every frame the
// box, the artwork, the lines, the right end, the rows and the glow agree. The box's height is layout, drawn by the interface's own
// frame; every keyframe also carries `--np-fly` (x), which the compositor cannot draw, so no part runs a frame ahead of the box on a busy
// Mac (his 1.150 s frame: the artwork a quarter of the way while the box was at a sixth). Opening: the box grows on the house spring and
// each row forms once the box's edge has passed it (never drawn cut). Folding: the rows dissolve, then the box closes on the same spring
// (the old fold played the opening backwards: a quarter of a second of nearly nothing, then a rush into a hard stop). Turning round
// mid-way starts a new flight from where every part is. The card lays out open for the whole flight (`data-full`; `data-fly` while
// it flies, `data-fold` while it heads for compact) and the parts stand where the compact card has them; a fold removes `data-full`
// when it lands, on the frame the parts reach the compact places, so the hand-over shows nothing.
interface Part { el: HTMLElement; track: Track; css: (v: number[]) => Keyframe }
interface Plan { parts: Part[]; rows: Part[]; travel: number }
interface Flight { plan: Plan; geo: Animation[]; rows: Animation[]; from: number; to: 0 | 1 }
const px = (n: number) => `${Math.round(n * 1000) / 1000}px`;

/** Both layouts, measured once per flight from rest (a flight that turns round keeps its plan). Leaves the card laid out open. */
function planFor(card: HTMLElement): Plan | null {
  const q = (selector: string) => card.querySelector<HTMLElement>(selector);
  // The text that glides is the inner `.np-text.np-in` (the sample's own choice), not its button: the button is stretched to the header's height, so measuring it left the title 6 px low at the first frame.
  const art = q('.np-art'), text = card.querySelector<HTMLElement>('.np-text.np-in'), right = q('.np-right'), waves = q('.np-aura'), line = q('.np-aura-line');
  if (!art || !text || !right) return null;
  card.removeAttribute('data-full');
  const box = (el: Element) => el.getBoundingClientRect();
  const c = { card: box(card), art: box(art), text: box(text), right: box(right) };
  const wv = waves ? getComputedStyle(waves) : null, squeeze = wv && wv.transform !== 'none' ? new DOMMatrixReadOnly(wv.transform).d : 1, light = wv ? Number.parseFloat(wv.opacity) : 1;
  card.setAttribute('data-full', '');
  const f = { card: box(card), art: box(art), text: box(text), right: box(right) };
  const dy = (a: DOMRect, ca: DOMRect, b: DOMRect, cb: DOMRect) => (a.top - ca.top) - (b.top - cb.top);
  const parts: Part[] = [
    { el: card, track: { xs: [0, 1], vals: [[c.card.height], [f.card.height]] }, css: ([h]) => ({ height: px(h) }) },
    { el: art, track: { xs: [0, 1], vals: [[c.art.left - f.art.left, dy(c.art, c.card, f.art, f.card), c.art.width / f.art.width], [0, 0, 1]] }, css: ([x, y, k]) => ({ transform: `translate(${px(x)},${px(y)}) scale(${k})` }) },
    // The lines glide as one block whose right edge stays where the compact card ends them (the block is wider there by what the smaller
    // artwork leaves), so a long title is cut at the same place all the way, never 14 px sooner on the first frame.
    { el: text, track: { xs: [0, 1], vals: [[c.text.left - f.text.left, dy(c.text, c.card, f.text, f.card), f.text.width - c.text.width], [0, 0, 0]] }, css: ([x, y, w]) => ({ transform: `translate(${px(x)},${px(y)})`, marginRight: px(w) }) },
    // The right end glides as one: the dot matrix and, on a compact card under the pointer, its play / pause (which fades as it goes).
    { el: right, track: { xs: [0, 1], vals: [[c.right.left - f.right.left, dy(c.right, c.card, f.right, f.card)], [0, 0]] }, css: ([x, y]) => ({ transform: `translate(${px(x)},${px(y)})` }) },
  ];
  // The glow rises with the box from the bottom edge (transform-origin is the bottom in every layout); the compact lining hands over to
  // the open waves through the two complementary masks (ui/nowPlayingMotion.ts wavesTrack, lineTrack).
  if (waves) parts.push({ el: waves, track: wavesTrack(squeeze, Number.isFinite(light) ? light : 1), css: ([k, o, h1]) => ({ transform: `scaleY(${k})`, opacity: o, '--np-h1': px(h1) }) });
  if (line) parts.push({ el: line, track: lineTrack(), css: ([l1]) => ({ '--np-l1': px(l1) }) });
  const rows: Part[] = [];
  for (const row of [q('.np-more .np-seek'), q('.np-more .np-ctrl')]) if (row) rows.push({ el: row, track: rowTrack(revealAt(box(row).bottom - f.card.top, c.card.height, f.card.height)), css: ([o, y]) => ({ opacity: o, transform: `translateY(${px(y)})` }) });
  return { parts, rows, travel: f.card.height - c.card.height };
}
/** A part's keyframes from x `from` to x `to`, each carrying its x as `--np-fly` (the interface's own frame draws it). */
const keysOf = (part: Part, from: number, to: number): Keyframe[] => flightStops(part.track, from, to).map(stop => ({ ...part.css(stop.v), '--np-fly': stop.x, offset: stop.offset }));
function fly(card: HTMLElement, open: boolean, now: { current: Flight | null }): void {
  const was = now.current, to: 0 | 1 = open ? 1 : 0;
  const stop = (f: Flight | null) => { f?.geo.forEach(a => a.cancel()); f?.rows.forEach(a => a.cancel()); };
  const rest = () => { stop(was); now.current = null; card.toggleAttribute('data-full', open); card.removeAttribute('data-fly'); card.removeAttribute('data-fold'); };
  // Where the card is: the flight under way (its box's eased progress), else the rest it is at.
  const progress = was?.geo[0]?.effect?.getComputedTiming().progress;
  const x = was ? was.from + (was.to - was.from) * (typeof progress === 'number' ? progress : 0) : open ? 0 : 1;
  if (motionSpeed() === 'off') { rest(); return; }
  const plan = was?.plan ?? planFor(card), timing = plan && flightCurve(motionSpeed(), Math.abs(to - x) * plan.travel, devicePixelRatio);
  if (!plan || !timing) { rest(); return; }
  // The rows: from rest they are hidden (compact) or there (open); a flight turned round reads where they are drawn now (half formed or half gone).
  const held = plan.rows.map(row => { if (!was) return open ? { o: 0, y: -3 } : { o: 1, y: 0 }; const style = getComputedStyle(row.el); return { o: Number.parseFloat(style.opacity) || 0, y: style.transform === 'none' ? 0 : new DOMMatrixReadOnly(style.transform).f }; });
  card.setAttribute('data-full', ''); card.setAttribute('data-fly', ''); card.toggleAttribute('data-fold', !open);
  let hold = 0;
  const rows = plan.rows.map((row, i) => {
    if (open) {   // they form on the flight's own x once the box's edge is past them, from where they are
      const keys = keysOf(row, x, 1); Object.assign(keys[0], { opacity: held[i].o, transform: `translateY(${px(held[i].y)})` });
      return row.el.animate(keys, { duration: timing.duration, easing: timing.easing, fill: 'both' });
    }
    const ms = Math.round(timing.hold * held[i].o); hold = Math.max(hold, ms);   // they dissolve first, before the edge can reach them
    return row.el.animate([{ opacity: held[i].o, transform: `translateY(${px(held[i].y)})` }, { opacity: 0, transform: 'translateY(-3px)' }], { duration: Math.max(1, ms), easing: 'cubic-bezier(.3,0,.2,1)', fill: 'both' });
  });
  const geo = plan.parts.map(part => part.el.animate(keysOf(part, x, to), { duration: timing.duration, easing: timing.easing, delay: hold, fill: 'both' }));
  stop(was);   // after the new ones exist: no frame without either
  const mine: Flight = { plan, geo, rows, from: x, to };
  now.current = mine;
  void Promise.all(geo.map(a => a.finished)).then(() => {
    if (now.current !== mine) return;
    if (to === 0) card.removeAttribute('data-full');
    card.removeAttribute('data-fly'); card.removeAttribute('data-fold');
    stop(mine); now.current = null;
  }, () => {});
}

// ── One card ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
interface CardProps { tab: TabSession; main: boolean; full: boolean; onOpen: () => void; onFold: () => void; onGo: () => void; active: boolean; dispatch: (action: BrowserAction) => void; reduced: boolean }
const sendMedia = (tabId: string, command: Record<string, unknown>) => runtime.browserCommand({ type: 'media', tabId, ...command } as Parameters<typeof runtime.browserCommand>[0]).catch(() => undefined);

export function NowPlayingCard({ tab, main, full, onOpen, onFold, onGo, active, dispatch, reduced }: CardProps) {
  useShortcutKeys();
  const card = useRef<HTMLDivElement>(null), wrap = useRef<HTMLDivElement>(null), flight = useRef<Flight | null>(null), shown = useRef(full);
  const { info, answeredAt, art, refresh } = useMediaInfo(tab, full);
  const host = tabCardHost(tab.url), text = trackText(info, tabDisplayTitle(tab) || tab.url, host);
  const playing = tab.media === 'playing', live = !!info?.live, pip = pipState(info);
  const [palette, setPalette] = useState<string[] | null>(null), [hover, setHover] = useState(false), [long, setLong] = useState(false), [scrub, setScrub] = useState<number | null>(null);

  // ── Track change: the old track stays drawn on top while it vapors out and the new one forms (CSS np-out / np-in) ──
  const key = info ? `${info.artSrc ?? ''}\n${info.title}\n${info.artist}` : null;
  const [old, setOld] = useState<{ title: string; artist: string; art: string | null; position: number; duration: number | null; live: boolean } | null>(null);
  const last = useRef<{ key: string | null; shown: NonNullable<typeof old> | null }>({ key: null, shown: null });
  const nowShown = { title: text.title, artist: text.artist, art, position: positionNow(info ?? { position: 0, duration: null, rate: 1, playing: false, live: false }, answeredAt, answeredAt), duration: info?.duration ?? null, live };
  useLayoutEffect(() => {
    const before = last.current;
    // A new track swaps in the vapor way; so does the first answer when it names the track differently from the tab (never a cut).
    const named = before.shown && (before.shown.title !== nowShown.title || before.shown.artist !== nowShown.artist);
    if (key !== null && before.shown && pace() && (before.key !== null ? before.key !== key : named)) setOld(before.shown);
    if (key !== null) last.current = { key, shown: nowShown };
    else last.current = { ...before, shown: nowShown };
  }, [key]);// eslint-disable-line react-hooks/exhaustive-deps

  // A long title runs as a marquee (twice, then it rests at its start) while the card is open and playing; it fades over its last 18 px, never cut.
  useLayoutEffect(() => {
    const el = card.current?.querySelector<HTMLElement>('.np-text:not(.np-out) .np-title'), run = el?.firstElementChild as HTMLElement | null; if (!el || !run) return;
    // A long title's box starts 12px left of the text column (its blank fade padding, now-playing.css): the room is the column's.
    const measure = () => setLong(run.scrollWidth - (long ? 32 : 0) > el.clientWidth - (long ? 12 : 0) + 1);
    measure(); const ro = new ResizeObserver(measure); ro.observe(el); return () => ro.disconnect();
  }, [text.title, full, long]);

  // The glow's colours: read once per picture (at idle), eased to when the track changes.
  // The glow follows the video's own picture (the artwork main fetched), never the site's icon. The last colours stay while the next picture comes (a playlist moving on
  // eases from one set to the next, never through grey); a card whose page offers no picture at all takes the site's colour.
  useEffect(() => { if (!art) return; let alive = true; void samplePalette(art).then(p => { if (alive) setPalette(p); }); return () => { alive = false; }; }, [art]);
  const siteTint = useMemo(() => paletteFromColor(tab.siteColor), [tab.siteColor]);
  const auraColors = useMemo(() => glowColors({ palette, pictureComing: !!art || !!info?.artSrc, siteTint, neutral: NEUTRAL_AURA }), [palette, art, info?.artSrc, siteTint]);
  // 14.5 (battery): while the window is not the active one the glow holds its frame and the dots rest (nobody is looking at them; the title's marquee pauses in now-playing.css)
  const inactive = useWindowInactive(), calm = reduced || inactive;
  // The glow is drawn in both layouts (14.9); paused it eases down and holds still, and a card that is not on screen is not painted (ui/useAura.ts).
  // 15.1: compact, a slow wave runs along it (squeezed that low, its own undulation read as still).
  useAura(wrap, auraColors, true, playing, calm, NP_GLOW, !full);

  // ── Open and fold (the card's `data-full` is owned here, never by render, so a folding card keeps its layout until it lands) ──
  useLayoutEffect(() => { card.current?.toggleAttribute('data-full', full); }, []);// eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = card.current; if (!el || shown.current === full) return; shown.current = full;
    fly(el, full, flight);
  }, [full]);

  // ── Volume: the other controls step aside and the slider forms from the speaker (the existing slider, same timing rules) ──
  const level = useRef(rememberedLevel(tab.id) ?? 1), muted = useRef(!!tab.muted), start = useRef(level.current), pressing = useRef(false), local = useRef(0);
  const [value, setValue] = useState(() => shownLevel(level.current, !!tab.muted));
  const [panel, setPanel] = useState<VolumePanel>(closedPanel);
  // `ahead`: a timer can fire a hair before the clock it was set from reads its deadline, and a tick that finds the deadline not yet
  // reached changes nothing, so nothing re-arms the timer and the slider would stay open for good. The tick looks a few ms ahead.
  const step = (input: VolumeInput, ahead = 0) => setPanel(current => stepPanel(current, input, performance.now() + ahead));
  const sender = useMemo(() => createVolumeSender(next => runtime.browserCommand({ type: 'media', tabId: tab.id, action: 'volume', level: next })), [tab.id]);
  const rail = useRef<HTMLDivElement>(null), seekRail = useRef<HTMLDivElement>(null), volume = useRef<HTMLDivElement>(null);
  // What the page plays at (its own control may have moved it): taken from the answer unless the hand is on the slider.
  useEffect(() => {
    const read = info?.volume; if (read == null || pressing.current || performance.now() - local.current < 1500) return;
    if (!muted.current) { level.current = read; setValue(read); } else if (rememberedLevel(tab.id) === undefined && read > 0) level.current = read;
  }, [info?.volume, tab.id]);
  useEffect(() => { if (pressing.current) return; muted.current = !!tab.muted; setValue(shownLevel(level.current, !!tab.muted)); }, [tab.muted]);
  const apply = (change: VolumeChange, shownValue: number) => {
    local.current = performance.now(); level.current = change.level; rememberLevel(tab.id, change.level); setValue(shownValue);
    if (change.page !== null) sender.set(change.page);
    if (change.mute === true) { muted.current = true; dispatch({ type: 'tab.mute', id: tab.id, muted: true }); }
    else if (change.mute === false) { muted.current = false; sender.after(() => dispatch({ type: 'tab.mute', id: tab.id, muted: false })); }
  };
  const move = (next: number) => { const change = volumeChange(next, { muted: muted.current, level: level.current, start: start.current }); apply(change, change.page ?? 0); };
  const toggleMute = () => { const change = muteToggle({ muted: muted.current, level: level.current }); apply(change, change.mute ? 0 : change.level); step({ type: 'nudge' }); };
  useEffect(() => {
    if (!panel.open || panel.closeAt === null) return;
    const timer = setTimeout(() => step({ type: 'tick' }, 8), Math.max(0, panel.closeAt - performance.now()));
    return () => clearTimeout(timer);
  }, [panel]);
  useEffect(() => { if (!full) step({ type: 'leave' }); }, [full]);
  const sliderEl = useRef<HTMLDivElement>(null), morph = useRef<Animation[]>([]), morphSeen = useRef(false);
  useLayoutEffect(() => {
    const el = card.current; if (!el) return; const k = pace();
    morph.current.forEach(a => a.cancel()); morph.current = [];
    if (!k || (!panel.open && !morphSeen.current)) { if (panel.open) sliderEl.current?.focus({ preventScroll: true }); return; }
    morphSeen.current = true;
    const buttons = [...el.querySelectorAll<HTMLElement>('.np-ctrl .np-btn:not(.np-volbtn)')].filter(b => getComputedStyle(b).display !== 'none'), body = el.querySelector<HTMLElement>('.np-vol');
    const dir = panel.open ? 'normal' : 'reverse', D = 300 * k;
    buttons.forEach((b, i) => morph.current.push(b.animate([{ opacity: 1, filter: 'blur(0px)', transform: 'none' }, { opacity: 0, filter: 'blur(3px)', transform: 'translateX(8px)' }], { duration: D * .62, delay: (panel.open ? buttons.length - 1 - i : i) * 18 * k, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'both', direction: dir })));
    if (body) morph.current.push(body.animate([{ opacity: 0, clipPath: 'inset(-6px 100% -6px -6px)', transform: 'translateX(-6px)' }, { opacity: 0, clipPath: 'inset(-6px 100% -6px -6px)', transform: 'translateX(-6px)', offset: .25 }, { opacity: 1, clipPath: 'inset(-6px -6px -6px -6px)', transform: 'none' }], { duration: D, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'both', direction: dir }));
    // Closed: once the controls are home the animations go, so the CSS (a dimmed PiP, hover) owns them again.
    if (!panel.open) { const mine = [...morph.current]; void Promise.all(mine.map(a => a.finished)).then(() => mine.forEach(a => a.cancel()), () => {}); }
    else sliderEl.current?.focus({ preventScroll: true });
  }, [panel.open]);
  useEffect(() => () => { morph.current.forEach(a => a.cancel()); flight.current?.geo.forEach(a => a.cancel()); flight.current?.rows.forEach(a => a.cancel()); }, []);
  // The wheel needs a listener that may cancel (React's is passive): over the slider it sets the level and never scrolls the list.
  useEffect(() => {
    const el = volume.current; if (!el || !panel.open) return;
    const wheel = (event: WheelEvent) => { event.preventDefault(); start.current = level.current; move(wheelLevel(shownLevel(level.current, muted.current), event.deltaY, event.deltaX)); step({ type: 'nudge' }); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  const volumeAt = (x: number) => { const r = rail.current?.getBoundingClientRect(); if (r) move(levelAt(x, r)); };
  const volumeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault(); sliderEl.current?.focus({ preventScroll: true });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
    pressing.current = true; start.current = level.current; step({ type: 'press' }); volumeAt(event.clientX);
  };
  const volumeUp = () => { if (!pressing.current) return; pressing.current = false; step({ type: 'release' }); };
  const volumeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); step({ type: 'escape' }); return; }
    if (event.key === 'm' || event.key === 'M') { event.preventDefault(); event.stopPropagation(); toggleMute(); return; }
    const next = keyLevel(shownLevel(level.current, muted.current), event.key);
    if (next === null) return;
    event.preventDefault(); event.stopPropagation(); start.current = level.current; move(next); step({ type: 'nudge' });
  };

  // ── Seek ──
  const duration = info?.duration ?? 0, ratio = seekRatio(info?.position ?? 0, info?.duration ?? null, live);
  const held = useRef<{ seconds: number; at: number } | null>(null);
  const settled = held.current && (performance.now() - held.current.at > 1800 || answeredAt > held.current.at + 150) ? null : held.current;
  if (!settled) held.current = null;
  const position = scrub ?? settled?.seconds ?? (info ? positionNow(info, answeredAt, answeredAt) : 0);
  // The bar glides to where the position will be at the next answer, so a second's step is a line, not a tick.
  const ahead = scrub !== null || settled || !info ? position : positionNow(info, answeredAt, answeredAt + 1000);
  const barRatio = duration ? Math.min(1, Math.max(0, ahead / duration)) : 0;
  // 14.7 (battery): the glide to it is drawn when it has moved a quarter of a device pixel, not at every refresh (ui/nowPlayingLine.ts).
  useLayoutEffect(() => { if (full && seekRail.current) stepTheLine(seekRail.current, barRatio); }, [barRatio, full]);
  const seekFrom = (x: number) => { const r = seekRail.current?.getBoundingClientRect(); if (r && duration) setScrub(seekAt(x, r, duration)); };
  const seekEnd = () => {
    if (scrub === null) return;
    const to = scrub; held.current = { seconds: to, at: performance.now() }; setScrub(null);
    void sendMedia(tab.id, { action: 'seek', seconds: to }).then(() => refresh(120));
  };
  const seekKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!duration) return;
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 5 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -5 : event.key === 'PageUp' ? 30 : event.key === 'PageDown' ? -30 : 0;
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? Math.max(0, duration - 1) : Math.min(duration, Math.max(0, position + delta));
    if (!delta && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault(); event.stopPropagation();
    held.current = { seconds: to, at: performance.now() }; setScrub(null);
    void sendMedia(tab.id, { action: 'seek', seconds: to }).then(() => refresh(120));
  };

  // ── The other controls ──
  const toggle = () => { void runtime.browserCommand(mediaToggle(tab)).catch(() => {}); refresh(300); };
  const skip = (direction: -1 | 1) => { void sendMedia(tab.id, { action: 'skip', direction }).then(() => refresh(250)); };
  // Beta 14 B (usage counts): one use of picture in picture per entry, counted when main answers that the video went in ('active'), never when it comes back.
  const popOut = () => { if (pip === 'none') return; void sendMedia(tab.id, { action: 'pip' }).then((result: unknown) => { if (result === 'active') noteUse('pictureInPictureManual'); refresh(250); }); };
  const stop = () => { void sendMedia(tab.id, { action: 'stop' }); };
  const pipKeys = shortcutFor('pip', isMac() ? 'Ctrl Alt P' : 'Alt P');
  const pipLabel = pip === 'active' ? t('nowplaying.pipBack') : pip === 'none' ? t('nowplaying.pipNone') : t('nowplaying.pip');
  const pipTip = pip === 'available' && pipKeys ? `${pipLabel}  ${pipKeys}` : pipLabel;

  const palettes = auraColors, fallback = 'var(--np-fallback)';
  const style = { '--np-c1': palettes[0] ?? fallback, '--np-c2': palettes[1] ?? fallback, '--np-c3': palettes[2] ?? fallback, '--np-c4': palettes[3] ?? fallback, '--np-pos': scrub !== null ? (duration ? scrub / duration : 0) : barRatio, '--np-vol': value, '--np-k': pace() || 1 } as CSSProperties;
  const percent = Math.round(value * 100), glyph = volumeGlyph(value, value <= 0), volumeName = `${t('sidebarmedia.volume')}: ${text.title}`;
  const look = soundLookOf(tab, info, value);
  const goLabel = `${t('rewindpage.goToTab')}: ${text.title}`;
  const go = () => onGo();
  const seekValue = t('nowplaying.seekValue', { elapsed: clock(position), total: clock(duration) });

  return <div ref={wrap} className="np-wrap" data-glow-beat="" data-open={full || undefined} data-main={main || undefined} style={style} data-playing={playing || undefined} data-live={live || undefined} data-noart={!art || undefined} data-media-tab={tab.id}>
    <div ref={card} className="np-card" onContextMenu={event => { event.preventDefault(); event.stopPropagation(); openBookmarkMenu(MEDIA_REF, { x: event.clientX, y: event.clientY, width: 2, height: 2 }); }} data-current={active || undefined} data-vol={panel.open || undefined} data-hover={hover || undefined} data-long={long || undefined} data-swap={old ? '' : undefined}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
      onPointerDown={event => { if (panel.open && !(event.target as Element).closest('.np-ctrl')) step({ type: 'leave' }); }}
      onClick={event => {
        // A click on the open card's header (title, artist, the empty space) folds it; a click anywhere on a compact card but its
        // artwork and its play button opens it. The artwork and the buttons act for themselves.
        const target = event.target as Element; if (target.closest('button,.np-seek,.np-vol')) return;
        // In the closed Mini rail the card is only its artwork's tile: a click anywhere on the tile goes to the playing tab, as the artwork does (founder, 20 Nov); the card never opens there.
        if (event.currentTarget.closest(MINI_RAIL_CLOSED)) { go(); return; }
        if (full && target.closest('.np-head')) onFold(); else if (!full) onOpen();
      }}>
      <div className="np-glow" aria-hidden="true"><div className="np-dim"><canvas className="np-aura"/><canvas className="np-aura-line"/><span className="np-aura-css"/><div className="np-edge"><canvas className="np-aura-edge"/></div></div></div>
      <div className="np-head">
        <button type="button" className="np-art" data-art={art || undefined} data-sb-focus aria-label={goLabel} title={t('rewindpage.goToTab')} onClick={go}>
          <span key={key ?? 'first'} className="np-art-face np-in" onAnimationEnd={event => { if (event.target === event.currentTarget) setOld(null); }}>
            {/* The site's icon stands in until the picture is here, then the picture fades in over it (never a cut). */}
            <span className="np-art-site" data-covered={art || undefined}><SiteIdentityIcon url={tab.url} favicon={tab.favicon} size={20} error={false} className="np-face-img"/></span>
            {art && <img className="np-art-img np-face-img" src={art} alt="" draggable={false}/>}
          </span>
          {old && <span className="np-art-face np-out" aria-hidden="true">{old.art ? <img className="np-face-img" src={old.art} alt="" draggable={false}/> : <span className="np-art-site"><SiteIdentityIcon url={tab.url} favicon={tab.favicon} size={20} error={false} className="np-face-img"/></span>}</span>}
          <span className="np-art-go" aria-hidden="true"><Line name="goto" size={14}/></span>
          <span className="np-art-site-badge"><SiteIdentityIcon url={tab.url} favicon={tab.favicon} size={12} error={false}/></span>
        </button>
        <button type="button" className="np-text-wrap" data-sb-focus aria-expanded={full} aria-label={`${full ? t('nowplaying.fold') : t('nowplaying.open')}: ${text.title}`} onClick={() => (full ? onFold() : onOpen())}>
          {old && <span className="np-text np-out" aria-hidden="true"><span className="np-title"><span className="np-title-run">{old.title}</span></span><span className="np-artist"><span className="np-artist-name">{old.artist}</span></span></span>}
          <span key={key ?? 'first'} className="np-text np-in">
            <span className="np-title" dir="auto"><span key={`run ${text.title}`} className="np-title-run">{text.title}</span>{long && <span key={`echo ${text.title}`} className="np-title-run" aria-hidden="true">{text.title}</span>}</span>
            <span className="np-artist" dir="auto"><span className="np-artist-name">{text.artist}</span></span>
          </span>
        </button>
        {/* The right end: the ONE dot matrix, only while audio is really playing (A10); it fades out with a small blur when paused and keeps its box. A compact card under the pointer offers play / pause in its place. */}
        <span className="np-right">
          <span className="np-dots" data-on={look || undefined} aria-hidden="true"><SoundToggle variant="card" sound={look ?? 'playing'} reducedMotion={calm}/></span>
          <button type="button" className="np-btn np-play np-hplay" data-sb-focus aria-label={playing ? t('sidebarmedia.pause') : t('sidebarmedia.play')} tabIndex={full ? -1 : 0} aria-hidden={full || undefined} onClick={toggle}><PlayPause playing={playing}/></button>
        </span>
        {/* The closed Mini rail's player (Beta 14 final round, founder 01:34 / 03:13): the artwork is the rail's tile and this is its play / pause, on the tile's corner like the site's icon on the open card's artwork. It is drawn in the rail only
            (miniRail.css; everywhere else it is display: none, so it is neither seen nor focusable) and goes away with the text when the sidebar opens. */}
        <button type="button" className="np-btn np-rail-play" data-sb-focus aria-label={playing ? t('sidebarmedia.pause') : t('sidebarmedia.play')} title={playing ? t('sidebarmedia.pause') : t('sidebarmedia.play')} onClick={toggle}><PlayPause playing={playing}/></button>
      </div>
      <div className="np-more" inert={!full || undefined}>
        {live
          ? <div className="np-seek np-live"><span className="np-live-rail"/><span className="np-live-label">{t('nowplaying.live')}</span><span className="np-live-rail"/></div>
          : <div className="np-seek" data-scrub={scrub !== null || undefined}>
              <span className="np-time"><span key={key ?? 'first'} className="np-in">{clock(position)}</span>{old && !old.live && <span className="np-out" aria-hidden="true">{clock(old.position)}</span>}</span>
              <div ref={seekRail} className="np-rail-hit" role="slider" tabIndex={0} data-sb-focus aria-label={t('nowplaying.seek')} aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(position)} aria-valuetext={seekValue} aria-disabled={!duration || undefined}
                onKeyDown={seekKey}
                onPointerDown={event => { if (event.button !== 0 || !duration) return; try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* gone */ } seekFrom(event.clientX); }}
                onPointerMove={event => { if (scrub !== null) seekFrom(event.clientX); }} onPointerUp={seekEnd} onPointerCancel={() => setScrub(null)}>
                <span className="np-rail"><span className="np-fill"/></span><span className="np-knob"/>
              </div>
              <span className="np-time np-time-r"><span key={key ?? 'first'} className="np-in">{duration ? `−${clock(Math.max(0, duration - position))}` : ''}</span>{old && !old.live && old.duration ? <span className="np-out" aria-hidden="true">{`−${clock(old.duration - old.position)}`}</span> : null}</span>
            </div>}
        <div className="np-ctrl">
          <span className="np-lg">
            <button type="button" className="np-btn np-volbtn" data-sb-focus aria-label={volumeName} title={t('sidebarmedia.volume')} aria-expanded={panel.open} onClick={event => step(panel.open ? { type: 'leave' } : { type: 'open', keyboard: event.detail === 0 })}><Speaker level={glyph}/></button>
            <button type="button" className="np-btn np-gotab" data-sb-focus aria-label={goLabel} title={t('rewindpage.goToTab')} inert={panel.open || undefined} onClick={go}><Line name="goto"/></button>
          </span>
          <span className="np-ctrl-main" inert={panel.open || undefined}>
            <span className="np-tg">
              <button type="button" className="np-btn" data-sb-focus aria-label={t('nowplaying.previous')} title={t('nowplaying.previous')} onClick={() => skip(-1)}><Line name="prev"/></button>
              <button type="button" className="np-btn np-play np-rplay" data-sb-focus aria-label={playing ? t('sidebarmedia.pause') : t('sidebarmedia.play')} title={playing ? t('sidebarmedia.pause') : t('sidebarmedia.play')} onClick={toggle}><PlayPause playing={playing}/></button>
              <button type="button" className="np-btn" data-sb-focus aria-label={t('nowplaying.next')} title={t('nowplaying.next')} onClick={() => skip(1)}><Line name="next"/></button>
            </span>
            <span className="np-rg">
              <button type="button" className="np-btn np-pipbtn" data-sb-focus data-pip={pip} aria-disabled={pip === 'none' || undefined} aria-pressed={pip === 'active'} aria-label={pipLabel} title={pipTip}
                onClick={popOut} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); const box = event.currentTarget.getBoundingClientRect(); openBookmarkMenu(MEDIA_REF, { x: box.left + box.width / 2, y: box.top + box.height / 2, width: 2, height: 2 }); } }}><Line name="pip"/></button>
              <button type="button" className="np-btn np-closebtn" data-sb-focus aria-label={t('nowplaying.close')} title={t('nowplaying.close')} onClick={stop}><Line name="close"/></button>
            </span>
          </span>
          <div ref={volume} className="np-vol" inert={!panel.open || undefined} data-pressing={panel.pressing || undefined} onPointerDown={volumeDown} onPointerMove={event => { if (pressing.current) volumeAt(event.clientX); }} onPointerUp={volumeUp} onPointerCancel={volumeUp} onLostPointerCapture={volumeUp}>
            <div ref={el => { rail.current = el?.querySelector<HTMLDivElement>('.np-rail') ?? null; sliderEl.current = el; }} className="np-vol-track" role="slider" tabIndex={0} aria-label={volumeName} aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
              aria-valuetext={value <= 0 ? t('sidebarmedia.muted') : t('sidebarmedia.volumePercent', { percent })} onKeyDown={volumeKey}
              onBlur={event => { if (!card.current?.contains(event.relatedTarget as Node | null)) step({ type: 'leave' }); }}><span className="np-rail"><span className="np-fill"/></span><span className="np-knob"/></div>
            <span className="np-vol-value" aria-hidden="true">{percent}</span>
          </div>
        </div>
      </div>
    </div>
  </div>;
}

/** The block's job for one card: which one is open. `useCards` holds the open card's id; a click outside it, Esc, or the card going away folds it. */
export function useOpenCard(ids: readonly string[]): { open: string | null; setOpen: (id: string | null) => void; keepOpen: (ms?: number) => void } {
  const [open, setOpen] = useState<string | null>(null), grace = useRef(0);
  useEffect(() => { if (open && !ids.includes(open)) setOpen(null); }, [open, ids]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!(event.target as Element | null)?.closest?.('.np-wrap[data-open]')) setOpen(null); };
    // Esc folds it when the focus is in the browser's own interface (this document); a key typed in a page never reaches here.
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) setOpen(null); };
    // A click in the page itself never reaches this document: the window losing focus to the page counts as a click outside. Going
    // to the tab moves focus there too, and that is not a fold (the card stays open, as the brief says).
    const blur = () => { if (performance.now() > grace.current) setOpen(null); };
    document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', esc); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc); window.removeEventListener('blur', blur); };
  }, [open]);
  const keepOpen = useCallback((ms = 900) => { grace.current = performance.now() + ms; }, []);
  return { open, setOpen, keepOpen };
}
