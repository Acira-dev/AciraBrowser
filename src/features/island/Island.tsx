import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { BrowserAction, BrowserSnapshot } from '../../runtime/types';
import { runtime } from '../../runtime/client';
import { motionSpeed } from '../../ui/sharedMotion';
import { isWindowInactive } from '../../ui/windowActive';
import { t } from '../../i18n';
import { atScale, barCard, buttonsRoom, cameraPlaces, cardBox, CARD, edgeAt, edgeLine, edgePill, glideCss, hangs, hungCard, notchPlaces, PILL, pillMost, type Box, type Places, type Rest } from './islandFlight';
import { IslandFaces } from './IslandFaces';
import { currentItem, islandMode, newsUntil, stepItem, type IslandItem } from './islandItems';
import { IslandMotion } from './islandMotion';
import { askPointer } from './islandPointer';
import { setIslandSounds, type Notch } from './islandStore';
import { softChime } from './islandSound';
import { openIslandWindow, type IslandWindow } from './islandWindow';
import { useIslandItems } from './useIslandItems';
import './island.css';

/** The island (15.1; a member's ask): a small pill at the top of the window for what goes on outside the page you look at, which opens into a card. This is its host in the interface: it decides what is shown and
 *  when it opens, tucks away and goes. With a top bar the pill is drawn here, between the address field and the buttons, on the bar's own surface; only its card needs a view over the page. Without one the pill
 *  stands over the page too. Nothing to show: no element, no view, no listener on a page, no timer. */
const LINGER = 2600, LEAVE = 220, INTENT = 100, KEEP = 6000, SELF = 20_000;
type Open = null | 'hover' | 'pin' | 'self';
/** `notch`: it hangs from the notch at the top of the Mac's screen; `camera`: it floats below the menu bar of one with a round camera. */
type Where = 'bar' | 'edge' | 'notch' | 'camera';
export interface IslandProps { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; /** Its menu, at a place of the window. */ onMenu: (at: { x: number; y: number }) => void;
  /** The top bar with the address field is on screen for good: the pill lives in it. */ bar: boolean; /** A bar or a card lies over the page's top edge just now (a revealed toolbar): the island steps aside. */ covered: boolean;
  /** Whose player and downloads are on screen already: the sidebar's (open or as the rail) or the tab row's chip. */ told: boolean; /** Set-up, a sign-in window: nothing at all. */ off: boolean; /** Where the pages are drawn. */ page: () => HTMLElement | null }

const command = (action: 'place' | 'watch' | 'focus-back' | 'close' | 'over' | 'menu', rect?: Box | null, notch?: boolean): Promise<unknown> => runtime.browserCommand({ type: 'island', tabId: 'interface', action, ...(rect ? { rect } : {}), ...(notch ? { notch: true as const } : {}) }).catch(() => undefined);

/** How many more there are, and which one this is. */
function Dots({ items, id, card, onPick }: { items: readonly IslandItem[]; id: string; card?: boolean; onPick?: (id: string) => void }) {
  if (items.length < 2) return null;
  return <span className={card ? 'isl-dots' : 'isl-more'} aria-hidden={card ? undefined : true}>{items.map(item => card ? <button key={item.id} type="button" className="isl-dot" data-on={item.id === id || undefined} aria-label={t('island.show', { name: nameOf(item) })} onClick={() => onPick?.(item.id)}/> : <i key={item.id} className="isl-more-dot" data-on={item.id === id || undefined}/>)}</span>;
}
const nameOf = (item: IslandItem): string => item.kind === 'download' ? item.item.name : item.kind === 'timer' ? item.timer.name || t('island.timer') : item.kind === 'code' ? t('island.code') : item.tab.title || item.tab.url;

interface StageProps { item: IslandItem; items: readonly IslandItem[]; card: boolean; /** The pointer opened it: the pill's fill stays as lit as the bar's own was. */ lit: boolean; /** The card's width, the pill's height and how wide it may be. */ wide: number; tall: number; most: number; where: Where; notch: Notch | null; state: BrowserSnapshot; dispatch: IslandProps['dispatch']; close: () => void; pick: (id: string) => void; motion: IslandMotion; onSizes: (sizes: NonNullable<ReturnType<IslandMotion['measure']>>) => void }
/** What is drawn in the island's page. */
function Stage({ item, items, card, lit, wide, tall, most, where, notch, state, dispatch, close, pick, motion, onSizes }: StageProps) {
  const shape = useRef<HTMLDivElement>(null), [old, setOld] = useState<IslandItem | null>(null), last = useRef(item);
  if (last.current.id !== item.id) { if (motionSpeed() !== 'off') setOld(last.current); last.current = item; }
  useLayoutEffect(() => { motion.bind(shape.current); return () => motion.bind(null); }, [motion]);
  useLayoutEffect(() => { const sizes = motion.measure(); if (sizes) onSizes(sizes); });
  useEffect(() => { if (!old) return; const timer = window.setTimeout(() => setOld(null), 240); return () => window.clearTimeout(timer); }, [old]);
  return <>{where === 'notch' && <><i className="isl-ear"/><i className="isl-ear" data-end=""/></>}<div ref={shape} className="isl-shape" data-bar={where === 'bar' || undefined} data-lit={lit || undefined} data-notch={where === 'notch' || undefined} data-many={items.length > 1 || undefined} data-short={most === 0 || undefined} style={(where === 'notch' && notch ? { '--isl-nw': `${notch.width}px`, '--isl-nh': `${notch.height}px` } : { '--isl-cw': `${wide}px`, '--isl-h': `${tall}px`, '--isl-most': `${most}px` }) as Record<string, string> as CSSProperties} data-kind={item.kind}>
    <div className="isl-chip"/><div className="isl-plate"/>
    {old && <div key={`old ${old.id}`} className="isl-face" data-leaving="" inert><IslandFaces item={old} state={state} dispatch={dispatch} card={false} more={null} close={close}/></div>}
    <div key={item.id} className="isl-face" data-coming={old ? '' : undefined}><IslandFaces item={item} state={state} dispatch={dispatch} card={card} more={<Dots items={items} id={item.id}/>} close={close}/></div>
    <div className="isl-rim"/>
    {card && <Dots card items={items} id={item.id} onPick={pick}/>}
  </div></>;
}

/** Off, nothing of it is there: no hook, no listener. Switched off while something shows it first leaves the way it always does. */
export function Island(props: IslandProps) {
  const off = props.off || islandMode(props.state.settings) === 'off', [there, setThere] = useState(!off);
  useEffect(() => { if (!off) { setThere(true); return; } const timer = window.setTimeout(() => setThere(false), 1600); return () => window.clearTimeout(timer); }, [off]);
  return off && !there ? null : <Living {...props}/>;
}
function Living({ state, dispatch, onMenu, bar: hasBar, covered, told, off, page: pageOf }: IslandProps) {
  const pageBox = (): Box | null => { const box = pageOf()?.getBoundingClientRect(); return box && box.width ? { x: box.x, y: box.y, width: box.width, height: box.height } : null; };
  const mode = islandMode(state.settings), on = mode !== 'off' && !off, wantsNotch = (state.settings as { islandNotch?: boolean }).islandNotch === true;
  const [picked, setPicked] = useState<{ id: string; at: number } | null>(null), [open, setOpen] = useState<Open>(null), [tucked, setTucked] = useState(false), [, redraw] = useState(0);
  const up = (found: Notch | null) => wantsNotch && found?.here ? found : null, scale = (state.settings.interfaceScale || 100) / 100;
  const holdRef = useRef<string | null>(null), { items, near: came, notch: own } = useIslandItems(state, found => { const here = on && (mode === 'always' || !told || !!up(found)); return { on, sounds: here, news: here }; }, open ? holdRef.current : null), place = up(own), notch = place && atScale(place, scale), where: Where = notch ? notch.kind : hasBar ? 'bar' : 'edge', bar = where === 'bar';
  // under the pointer, and while its card is out or on its way, nothing takes its place by itself: what is new waits as one more dot
  const near = useRef(false), motion = useRef<IslandMotion | null>(null), busy = !!open || near.current || (motion.current?.p ?? 0) > 0;
  const item = currentItem(items, picked, Date.now(), busy ? holdRef.current : null), lastItem = useRef<IslandItem | null>(null); if (item) lastItem.current = item;
  holdRef.current = item?.id ?? null;
  const slot = useRef<HTMLDivElement>(null), view = useRef<{ win: IslandWindow; root: Root; ready: boolean } | null>(null), over = useRef(false), timers = useRef<{ intent: number; leave: number; tuck: number; end: number; self: number; news: number }>({ intent: 0, leave: 0, tuck: 0, end: 0, self: 0, news: 0 });
  const [prepared, setPrepared] = useState(false), [lent, setLent] = useState(false), [leaving, setLeaving] = useState(false), sizes = useRef<{ pill: number; card: { width: number; height: number } | null } | null>(null), drag = useRef<{ from: number; at: number; moved: boolean; pill: Box } | null>(null), live = useRef<{ at: number | null }>({ at: null });
  const shown = item ?? (leaving ? lastItem.current : null), showing = !!item, wantCard = showing && !!open && (!covered || !!notch), edge = !bar;
  const now = useRef({ wantCard, tucked, edge, item, items, bar, covered, open, notch }); now.current = { wantCard, tucked, edge, item, items, bar, covered: covered && !notch, open, notch };

  // a right-click asks for the menu, not for the card: it closes, and the pointer that is still on its way to the menu does not open it again
  const hush = useRef(0), menu = (at: { x: number; y: number }) => { hush.current = performance.now() + 700; stopTimer('intent'); setOpen(null); onMenu(at); }, menuAt = useRef(menu); menuAt.current = menu;

  // ── The motion ──
  motion.current ??= new IslandMotion({
    place: rect => { void command('place', rect, !!now.current.notch); }, win: () => view.current?.win.win ?? null,
    drawn: () => { slot.current?.setAttribute('data-lent', ''); setLent(true); },
    rest: at => {
      const { edge: atEdge, item: has, wantCard: wants } = now.current;
      if (at === 'gone') { if (!has) { setLeaving(false); shut(0); } return; }
      if (at === 0 && !wants) {
        void command('focus-back');
        if (!atEdge) { setLent(false); requestAnimationFrame(() => requestAnimationFrame(() => { if (!now.current.wantCard && motion.current?.at === 0) shut(0, true); })); }   // its page goes with it: one that was hidden and is shown again draws nothing for almost a second
        else if (!has) motion.current!.go(-1, true); else { if (!over.current) setPrepared(false); redraw(n => n + 1); }
      }
      if (at === -1 && atEdge && !now.current.notch && places()) void command('watch', places()!.pill);
    },
  });
  const stopTimer = (name: keyof typeof timers.current) => { window.clearTimeout(timers.current[name]); timers.current[name] = 0; };
  const after = (name: keyof typeof timers.current, ms: number, run: () => void) => { stopTimer(name); timers.current[name] = window.setTimeout(run, ms); };
  /** The page of the island is let go, soon after the last thing in it. Main is told a turn later, and only when no new page was opened meanwhile (another home): the message would close that one. */
  const shut = (ms: number, now = false) => { if (now) { stopTimer('end'); letGo(); } else after('end', ms, letGo); };
  const letGo = () => { const held = view.current; view.current = null; sizes.current = null; motion.current?.gone(); held?.root.unmount(); held?.win.close(); window.setTimeout(() => { if (!view.current) void command('close'); }, 0); setLent(false); setPrepared(false); };

  const anchor = useRef<Box | null>(null), pushed = useRef(false), /** Its card hangs under the bar (no room in it): settled when it opens, for as long as it is open. */ hung = useRef(false), [push, setPush] = useState(0);
  /** Beside the window's own buttons, which nothing of the island ever covers. */
  const topRoom = () => buttonsRoom(document.documentElement.dataset.platform || 'darwin', scale, window.innerWidth);
  /** The bar's pill, and what a card has there. The seat's end beside the actions stays put when the field gives it room, so its place is read from there then. */
  function barPill(): { pill: Box; room: { left: number; right: number }; rtl: boolean } | null {
    const box = slot.current?.getBoundingClientRect(), own = Number(slot.current?.dataset.w) || 0; if (!box || !own) return null;
    const rtl = document.documentElement.dir === 'rtl', free = box.y < 34 ? topRoom() : { left: 0, right: window.innerWidth };
    return { pill: { x: pushed.current && !rtl ? box.x + box.width - own : box.x, y: box.y, width: own, height: box.height }, room: { left: free.left + 8, right: free.right - 8 }, rtl };
  }
  const barFit = () => {
    const at = bar ? barPill() : null; if (!at) return { width: CARD.width as number, push: 0, hung: false };
    const fit = barCard(anchor.current ?? at.pill, at.room, at.rtl), row = slot.current?.parentElement, field = row?.querySelector<HTMLElement>(':scope>.address-bar')?.offsetWidth ?? 0;
    return (anchor.current ? hung.current : hangs(fit.push, field, !row?.closest('[data-layout=compact],[data-layout=focus]'))) ? { width: CARD.width as number, push: 0, hung: true } : { ...fit, hung: false };
  };
  function places(): Places | null {
    const size = sizes.current, page = pageBox(); if (!size) return null;
    const card = size.card ?? { width: CARD.width, height: 120 };
    if (now.current.notch) return (now.current.notch.kind === 'camera' ? cameraPlaces : notchPlaces)(now.current.notch, size.pill, card);
    if (now.current.bar) {
      const at = barPill(); if (!at) return null; const pill = { ...at.pill, width: size.pill }, line = { ...pill };
      // an open card stays where it opened: other contents may give the pill another width, and the bar moves for that, the card does not
      if (!(now.current.wantCard || motion.current!.p > 0)) { anchor.current = null; pushed.current = hung.current = false; } else if (!anchor.current) { hung.current = barFit().hung; anchor.current = at.pill; }
      const from = anchor.current ?? at.pill, { push: more, hung: under } = barFit();
      if (under) return { line, pill, card: hungCard(from, card, { left: 8, right: window.innerWidth - 8 }, at.rtl) };
      return { line, pill, card: cardBox(at.rtl ? { ...from, width: from.width + more } : { ...from, x: from.x - more, width: from.width + more }, card, at.room, at.rtl ? 'end' : 'start') };
    }
    if (!page) return null;
    const free = topRoom(), pill = edgePill(size.pill, page, live.current.at ?? placeAt(state), { left: free.left + 8, right: free.right - 8 });
    return { line: edgeLine(pill, page), pill, card: cardBox(pill, card, { left: Math.max(page.x, free.left) + 8, right: Math.min(page.x + page.width, free.right) - 8 }, 'middle') };
  }
  const settle = (atOnce = false) => { const where = places(); if (where) motion.current!.setPlaces(where, atOnce); return !!where; };
  const steer = () => {
    const { wantCard: card, tucked: away, edge: atEdge, item: has, covered: aside } = now.current, m = motion.current!;
    if (!view.current?.ready || !sizes.current || !settle()) return;
    if (card && !sizes.current.card) return;                         // its card is being drawn: the next measure comes back here
    if (!atEdge) { const more = card ? barFit().push : 0; if (more) pushed.current = true; if (more !== push) setPush(more); }
    if (atEdge) { if (!has || aside) { if (m.p > 0) m.go(0); else m.go(-1, true); } else m.go(card ? 1 : away ? -1 : 0); return; }
    if (card) { if (m.placed === null && m.p !== 0) m.stand(0); m.go(1); } else if (m.placed) m.go(0);
  };

  // ── Its page: over a page as long as there is something to show, with a bar from the moment the pointer comes ──
  const needs = !!shown && (edge || prepared || !!open);
  // another home (a layout with a bar, the top of the Mac's screen): the old one is left at once, with its page, and the new one is entered like a new island
  const lives = useRef(where); useEffect(() => { if (lives.current === where) return; lives.current = where; setOpen(null); setTucked(false); shut(0, true); redraw(n => n + 1); }, [where]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!needs) return; stopTimer('end');
    if (view.current && !view.current.win.win.closed) return;
    const win = openIslandWindow(notch?.kind); if (!win) return;
    const held: { win: IslandWindow; root: Root; ready: boolean } = { win, root: createRoot(win.stage), ready: false }, doc = win.win.document; view.current = held;
    const enter = () => { const first = !over.current; over.current = near.current = true; if (first) setPrepared(true); stopTimer('leave'); stopTimer('tuck'); if (!now.current.open) aim(); }, leave = () => { over.current = false; away(); stopTimer('intent'); if (drag.current?.moved) return; if (now.current.open === 'hover' || now.current.open === 'self') after('leave', LEAVE, () => { if (!over.current) setOpen(null); }); };
    doc.addEventListener('pointermove', enter); doc.documentElement.addEventListener('pointerleave', leave);
    doc.addEventListener('wheel', event => { event.preventDefault(); turn(event); }, { passive: false });
    doc.addEventListener('keydown', key);
    doc.addEventListener('pointerdown', press); doc.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); const at = motion.current?.placed; if (now.current.notch) { hush.current = performance.now() + 700; stopTimer('intent'); setOpen(null); } if (now.current.notch) void command('menu').then(choice => { if (choice === 'window') dispatch({ type: 'settings.update', patch: { islandNotch: false } }); else if (choice === 'off') dispatch({ type: 'settings.update', patch: { island: 'off' } }); }); else if (at) menuAt.current({ x: at.x + event.clientX, y: at.y + event.clientY }); }, true);
    win.win.addEventListener('blur', () => { if (now.current.open === 'pin') setOpen(null); });
    void win.ready.then(() => { if (view.current !== held) return; held.ready = true; redraw(n => n + 1); });
  }, [needs, where]);// eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const held = view.current; if (!held?.ready || !shown || !needs) return;   // not before the page wears the look: the dot matrix reads its color as it is drawn
    held.root.render(<Stage item={shown} items={items} card={wantCard || prepared || motion.current!.p > 0} lit={wantCard} wide={barFit().width} tall={(bar && barPill()?.pill.height) || PILL.height} most={bar ? Number(slot.current?.dataset.most ?? PILL.most) : PILL.most} where={where} notch={notch} state={state} dispatch={dispatch} close={() => setOpen(null)} pick={pick} motion={motion.current!} onSizes={next => { sizes.current = next.card || !now.current.wantCard ? next : { ...next, card: null }; steer(); }}/>);
  });
  // the page's box is written by the interface's own layout right after this render
  useEffect(() => { steer(); if (!edge || !item) return; const frame = requestAnimationFrame(steer); return () => cancelAnimationFrame(frame); });
  useEffect(() => { if (item) { setLeaving(false); return; } setOpen(null); if (lastItem.current && view.current) setLeaving(true); }, [!!item]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!shown && !needs && view.current) shut(400); }, [!!shown, needs]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const sized = () => { anchor.current = null; if (now.current.item) settle(true); }; window.addEventListener('resize', sized); return () => { window.removeEventListener('resize', sized); for (const name of Object.keys(timers.current) as (keyof typeof timers.current)[]) stopTimer(name); shut(0); setIslandSounds([]); }; }, []);// eslint-disable-line react-hooks/exhaustive-deps
  // the page moves (a sidebar that docks, a window that is resized): the pill stays with it, in the same frame
  useEffect(() => { const el = where === 'edge' && item ? pageOf() : null; if (!el) return; const watch = new ResizeObserver(() => settle(true)); watch.observe(el); return () => watch.disconnect(); }, [where, !!item]);// eslint-disable-line react-hooks/exhaustive-deps


  // ── Tucked away when nobody is near ──
  const restless = () => { if (where !== 'edge' || !item || open) return; const news = newsUntil(item) - Date.now(); after('tuck', news > 0 && news < Infinity ? news + 400 : LINGER, () => { if (!over.current && !now.current.open) setTucked(true); }); };
  useEffect(() => { setTucked(false); restless(); return () => stopTimer('tuck'); }, [item?.id, where, came, !!open]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!tucked) void command('watch', null); }, [tucked]);
  // a timer that has run out opens by itself
  const rung = item?.kind === 'timer' && item.timer.over ? item.id : null;
  useEffect(() => { if (!rung) return; softChime(); setTucked(false); setOpen('self'); after('self', SELF, () => { if (now.current.open === 'self') setOpen(null); }); }, [rung]);// eslint-disable-line react-hooks/exhaustive-deps

  // ── What is heard: the pointer, a press, the wheel, the keys ──
  function aim() { if (drag.current || timers.current.intent || performance.now() < hush.current) return; setPrepared(true); timers.current.intent = window.setTimeout(() => { timers.current.intent = 0; if (now.current.item && !drag.current && (!!now.current.notch || !isWindowInactive())) { setTucked(false); setOpen(was => was ?? 'hover'); } }, INTENT); }
  function pick(id: string) { holdRef.current = id; setPicked({ id, at: Date.now() }); }
  /** The pointer is gone: soon after, what waited may come. */
  function away() { near.current = false; after('news', LEAVE, () => { if (!near.current) redraw(n => n + 1); }); }
  const wheel = useRef({ at: 0, sum: 0 });
  function turn(event: WheelEvent) {
    const { items: list, item: has } = now.current; if (list.length < 2 || !has) return; const w = wheel.current, at = performance.now();   // not the event's own time: the bar and the card's page count from different moments
    if (at - w.at < 260) return; w.sum += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY; if (Math.abs(w.sum) < 24) return;
    pick(stepItem(list, has.id, w.sum > 0 ? 1 : -1)); w.at = at; w.sum = 0;
  }
  function key(event: KeyboardEvent) {
    const { items: list, item: has } = now.current; if (event.key === 'Escape') { event.preventDefault(); setOpen(null); return; }
    if ((event.target as Element).closest?.('[role=slider],input')) return;
    if (has && list.length > 1 && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) { event.preventDefault(); pick(stepItem(list, has.id, (event.key === 'ArrowRight') === (document.documentElement.dir !== 'rtl') ? 1 : -1)); }
  }
  /** A press on the shape itself keeps the card open and may become a drag along the edge; a press on a button is the button's, and the keyboard goes back to the page. */
  function press(event: PointerEvent) {
    if (event.button !== 0) return; const target = event.target as Element, win = view.current?.win.win; if (!win) return;
    if (target.closest('.isl-card button:not(.np-text-wrap),.isl-dot,[role=slider],.np-vol')) { win.addEventListener('pointerup', () => { if (now.current.open !== 'pin') window.setTimeout(() => { void command('focus-back'); }, 0); }, { once: true }); return; }
    const from = event.screenX, start = places()?.pill, page = pageBox(); drag.current = start && now.current.edge && !now.current.notch && page ? { from, at: live.current.at ?? placeAt(state), moved: false, pill: start } : null;
    const move = (e: PointerEvent) => { const d = drag.current; if (!d || !page) return; const by = e.screenX - d.from; if (!d.moved && Math.abs(by) < 5) return; if (!d.moved) { d.moved = true; stopTimer('intent'); stopTimer('leave'); try { (target as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* gone */ } } live.current.at = edgeAt(d.pill.x + by, d.pill.width, page); settle(true); };
    const up = () => { win.removeEventListener('pointermove', move); win.removeEventListener('pointerup', up); win.removeEventListener('pointercancel', up); const d = drag.current; drag.current = null; if (d?.moved) { win.addEventListener('click', stop, { capture: true, once: true }); window.setTimeout(() => win.removeEventListener('click', stop, true), 0); dispatch({ type: 'settings.update', patch: { islandAt: live.current.at ?? .5 } }); restless(); return; } setOpen('pin'); };
    const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    win.addEventListener('pointermove', move); win.addEventListener('pointerup', up); win.addEventListener('pointercancel', up);
  }
  const savedAt = placeAt(state); useEffect(() => { live.current.at = null; }, [savedAt]);
  // the pointer that opened it from the bar may have gone before the card's page was there to hear it, or go in one jump
  useEffect(() => open !== 'hover' || edge ? undefined : askPointer({ heard: () => over.current, ask: () => command('over'), gone: () => { if (!(hung.current && near.current)) setOpen(at => at === 'hover' ? null : at); } }), [open, edge]);
  // pinned from the bar: the keyboard leaves the interface, the card closes
  useEffect(() => { if (open !== 'pin') return; const gone = () => { if (!over.current) setOpen(null); }; window.addEventListener('blur', gone); return () => window.removeEventListener('blur', gone); }, [open]);

  // ── What it shows is not shown twice ──
  const sounds = items.filter(row => row.kind === 'media').map(row => row.id.slice(6)).join(' ');
  useLayoutEffect(() => { setIslandSounds(sounds ? sounds.split(' ') : []); }, [sounds]);

  if (edge) return null;
  return <Seat slot={slot} item={shown} on={showing} lent={lent} push={push} items={items} state={state} dispatch={dispatch} open={!!open}
    onEnter={() => { near.current = true; stopTimer('leave'); aim(); }} onLeave={() => { away(); stopTimer('intent'); if (hung.current && (open === 'hover' || open === 'self')) after('leave', LEAVE, () => { if (!over.current && !near.current) setOpen(null); }); if (!open && !view.current) setPrepared(false); else if (!open) after('end', KEEP, () => { setPrepared(false); shut(0); }); }}
    onPress={() => { setPrepared(true); setOpen(was => was === 'pin' ? null : 'pin'); }} onKey={event => key(event.nativeEvent)} onWheel={event => turn(event.nativeEvent)} onMenu={menu}/>;
}
/** Where along the edge it was put; the middle until then. */
const placeAt = (state: BrowserSnapshot): number => { const at = (state.settings as { islandAt?: unknown }).islandAt; return typeof at === 'number' && at >= 0 && at <= 1 ? at : .5; };

/** The pill in the bar: its room opens and closes on the tab strip's own curve, so the address field beside it gives and takes it in one movement. */
function Seat({ slot, item, on, lent, push, items, state, dispatch, open, onEnter, onLeave, onPress, onKey, onWheel, onMenu }: { slot: RefObject<HTMLDivElement | null>; item: IslandItem | null; on: boolean; lent: boolean; /** What the field gives an open card that would not fit beside it. */ push: number; items: readonly IslandItem[]; state: BrowserSnapshot; dispatch: IslandProps['dispatch']; open: boolean;
  onEnter: () => void; onLeave: () => void; onPress: () => void; onKey: (event: React.KeyboardEvent) => void; onWheel: (event: React.WheelEvent) => void; onMenu: IslandProps['onMenu'] }) {
  const held = useRef<IslandItem | null>(null), [width, setWidth] = useState(0), [tall, setTall] = useState<number>(PILL.height), [most, setMost] = useState<number>(PILL.most), [, redraw] = useState(0), seat = useRef<HTMLDivElement>(null), last = useRef(item), [old, setOld] = useState<IslandItem | null>(null);
  const speed = motionSpeed(), pace = useMemo(() => glideCss(speed), [speed]);
  if (item) held.current = item;
  const there = held.current;
  if (item && last.current && last.current.id !== item.id && motionSpeed() !== 'off') setOld(last.current); if (item) last.current = item;
  useLayoutEffect(() => { const pill = seat.current?.querySelector<HTMLElement>('.isl-face:not([data-leaving]) .isl-pill'); let next = 0; if (on && pill) { pill.style.maxWidth = most ? `${most}px` : 'none'; pill.style.minWidth = most ? '62px' : '0'; /* as wide as it would like to be, whatever room it has just now */ next = Math.ceil(pill.getBoundingClientRect().width); const name = pill.querySelector<HTMLElement>('.isl-name')?.offsetWidth ?? 0; slot.current?.style.setProperty('--isl-need', `${next - Math.max(0, name - 8)}px`); pill.style.maxWidth = pill.style.minWidth = ''; } if (lent && next < width) return; /* its card is out and stands on this place: the field may not grow under it */ if (next !== width) { if (width === 0 && next) { const frame = requestAnimationFrame(() => setWidth(next)); return () => cancelAnimationFrame(frame); } setWidth(next); } });
  useEffect(() => { if (!old) return; const timer = window.setTimeout(() => setOld(null), 240); return () => window.clearTimeout(timer); }, [old]);
  useEffect(() => { if (on) return; const timer = window.setTimeout(() => { held.current = null; last.current = null; redraw(n => n + 1); }, state.settings.reducedMotion ? 0 : 1100); return () => window.clearTimeout(timer); }, [on]);// eslint-disable-line react-hooks/exhaustive-deps
  // as high as the address field beside it (Compact's is lower)
  useLayoutEffect(() => { const field = slot.current?.parentElement?.querySelector<HTMLElement>(':scope>.address-bar')?.offsetHeight; if (field) setTall(Math.min(PILL.height, Math.max(22, field))); });
  // and where the bar is short of room, the pill gives way before the address does; what the two have together does not change with the pill, so this never goes back and forth
  useLayoutEffect(() => { const el = slot.current, row = el?.parentElement; if (!el || !row) return; const share = () => { const field = row.querySelector<HTMLElement>(':scope>.address-bar'); if (field?.offsetWidth) setMost(pillMost(field.offsetWidth + el.offsetWidth)); }; share(); const watch = new ResizeObserver(share); watch.observe(row); return () => watch.disconnect(); }, [!!there]);
  // Compact and Focus lay the bar out as a grid: the actions beside the slot make the room there (island.css)
  const room = on && width > 0 ? width + push + 8 : 0, bar = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { const el = slot.current?.parentElement ?? null; if (el) bar.current = el; if (bar.current) { bar.current.style.setProperty('--isl-room', `${room}px`); bar.current.style.setProperty('--isl-room-t', `${pace?.ms ?? 0}ms ${pace?.ease ?? 'linear'}`); } });
  useEffect(() => () => { for (const name of ['--isl-room', '--isl-room-t']) bar.current?.style.removeProperty(name); }, []);
  if (!there) return null;
  return <div ref={slot} className="isl-slot" data-on={on && width > 0 || undefined} data-lent={lent || undefined} data-w={width} data-most={most} inert={!on || undefined} style={{ '--isl-h': `${tall}px`, '--isl-most': `${most}px`, '--isl-w': `${width + push}px`, '--isl-t': `${pace?.ms ?? 0}ms`, '--isl-ease': pace?.ease ?? 'linear' } as CSSProperties}>
    <div ref={seat} className="isl-seat isl-shape" data-bar="" data-short={most === 0 || undefined} data-kind={there.kind} data-at="pill" role="button" tabIndex={0} aria-haspopup="dialog" aria-expanded={open} aria-label={`${t('island.name')}: ${nameOf(there)}`} data-popup-trigger
      onPointerEnter={onEnter} onPointerLeave={onLeave} onClick={onPress} onWheel={onWheel} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onMenu({ x: event.clientX, y: event.clientY }); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPress(); } else onKey(event); }}>
      <div className="isl-chip"/>
      {old && <div key={`old ${old.id}`} className="isl-face" data-leaving="" inert><IslandFaces item={old} state={state} dispatch={dispatch} card={false} more={null} close={() => {}}/></div>}
      <div key={there.id} className="isl-face" data-coming={old ? '' : undefined}><IslandFaces item={there} state={state} dispatch={dispatch} card={false} more={<Dots items={items} id={there.id}/>} close={() => {}}/></div>
    </div>
  </div>;
}
