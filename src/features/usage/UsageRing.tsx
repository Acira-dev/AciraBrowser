// SPDX-License-Identifier: AGPL-3.0-only
/* USAGE: the small round ring at the model chip (composer, chat page, New Tab box) and in the model menu's connection rows.
 * LIMUI1 (founder, 14 Dec: "display the limits of Acira and the limits of the agent itself ... a ring with two measures in one circle"): ONE ring, two concentric arcs. The OUTER arc is the AI's own limit (the most
 * constrained window we can read, as it has always been); the INNER arc is Acira credits used this period. Both are quiet (thin neutral ink on a faint track) until late: an arc takes the caution ink from about
 * 75 %, the warning tone from 90 %, and a limit that is REACHED closes the arc and adds a small dot (so it reads without colour). An AI that reports nothing has a faint empty outer track, never a made-up value;
 * a model on this computer has no limit, so only the credits arc is drawn (at the outer radius). No reading and no credits, no ring.
 * A hover (after a short pause), a click on the ring, or arriving at the chip with Tab opens ONE frosted card with the numbers (LimitsCard); it never opens by itself, closes on Escape, on a press outside and when
 * the pointer leaves. A click on the rest of the chip still opens the model menu. Reduced motion: arcs are drawn at once, the card just appears. In a menu row (`inline`) the ring is the AI's own arc alone. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../../i18n';
import { LimitsCard } from './LimitsCard';
import { constraint, limitsOf, limitsSentence, staleText, useCredits, useUsageOnOpen, useUsageReport, usageKeyOf, windowSentence, type ArcTone, type UsageViewData } from './usage';
import './usage.css';

const R = 7, C = 2 * Math.PI * R;
const R_IN = 4.2, C_IN = 2 * Math.PI * R_IN;
// a sliver is still visible (a 1 % use is not an empty ring), a full one is a closed ring
const length = (fraction: number, whole: number) => Math.max(fraction > 0 ? 0.04 : 0, Math.min(1, fraction)) * whole;

/** The ring for a view: the pure drawing. `fraction` undefined = the outer arc has no reading (a faint empty track). `inner` = the second (credits) arc. `reached` = the small dot. */
export function RingMark({ fraction, tone, stale, size = 14, inner, reached }: { fraction?: number; tone: ArcTone; stale?: boolean; size?: number; inner?: { fraction: number; tone: ArcTone }; reached?: boolean }) {
  const weight = inner ? 1.4 : 1.6;
  return (
    <svg className="us-ring__svg" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-tone={tone}>
      <g className="us-ring__outer" data-stale={stale ? '' : undefined}>
        <circle className="us-ring__track" data-tone={tone} cx="8" cy="8" r={R} fill="none" strokeWidth={weight} />
        {fraction !== undefined && <circle className="us-ring__arc" data-tone={tone} cx="8" cy="8" r={R} fill="none" strokeWidth={weight} strokeLinecap="round" strokeDasharray={`${length(fraction, C)} ${C}`} transform="rotate(-90 8 8)" />}
      </g>
      {inner && <g className="us-ring__inner">
        <circle className="us-ring__track" data-tone={inner.tone} cx="8" cy="8" r={R_IN} fill="none" strokeWidth={weight} />
        <circle className="us-ring__arc us-ring__arc--in" data-tone={inner.tone} cx="8" cy="8" r={R_IN} fill="none" strokeWidth={weight} strokeLinecap="round" strokeDasharray={`${length(inner.fraction, C_IN)} ${C_IN}`} transform="rotate(-90 8 8)" />
      </g>}
      {reached && <circle className="us-ring__dot" cx="13.4" cy="2.6" r="1.7" />}
    </svg>
  );
}

export function sentenceOf(t: ReturnType<typeof useT>, view: UsageViewData): string {
  const w = constraint(view);
  if (!w) return '';
  const stale = staleText(t as never, view);
  return [windowSentence(t as never, w), stale].filter(Boolean).join(' · ');
}

// ----- the card's opening: hover (after a pause), a click on the ring, Tab onto the chip -----------------------------------------------------------------------------------------------
type Mode = 'hover' | 'focus' | 'pinned';
const OPEN_MS = 400, CLOSE_MS = 160, GAP = 8, MARGIN = 8, WIDTH = 280;
const layer = (): HTMLElement => document.getElementById('root') ?? document.body;

function useLimitsCard(host: RefObject<HTMLSpanElement | null>, enabled: boolean) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<Mode | null>(null);
  modeRef.current = mode;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savedTitle = useRef<string | null>(null);
  const tabbedAt = useRef(0);
  const chip = () => host.current?.closest('button') ?? null;
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = undefined; } };
  // the chip's own native tooltip must not appear beside the card: it is set aside while the pointer is on the ring and given back after
  const suppressTitle = () => { const b = chip(); if (b && savedTitle.current === null && b.hasAttribute('title')) { savedTitle.current = b.getAttribute('title'); b.removeAttribute('title'); } };
  const restoreTitle = () => { const b = chip(); if (b && savedTitle.current !== null) { b.setAttribute('title', savedTitle.current); } savedTitle.current = null; };
  const openLater = (m: Mode) => { clear(); if (modeRef.current) return; timer.current = setTimeout(() => { timer.current = undefined; if (chip()?.getAttribute('aria-expanded') !== 'true') setMode(m); }, OPEN_MS); };
  const closeNow = () => { clear(); setMode(null); };
  const closeLater = () => { clear(); timer.current = setTimeout(() => { timer.current = undefined; if (modeRef.current !== 'pinned') setMode(null); }, CLOSE_MS); };

  useEffect(() => { if (!mode) { setPos(null); if (!timer.current) restoreTitle(); } }, [mode]);
  useEffect(() => () => { clear(); restoreTitle(); }, []);
  useEffect(() => { if (!enabled) closeNow(); }, [enabled]);

  // placed from the chip (above it; below when there is no room above), kept inside the pane
  useLayoutEffect(() => {
    if (!mode) return;
    const anchor = (chip() ?? host.current)?.getBoundingClientRect();
    if (!anchor) return;
    const h = cardRef.current?.offsetHeight ?? 0, w = Math.min(WIDTH, window.innerWidth - 2 * MARGIN);
    const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - MARGIN - w));
    let top = anchor.top - GAP - h;
    if (top < MARGIN) top = Math.min(anchor.bottom + GAP, Math.max(MARGIN, window.innerHeight - MARGIN - h));
    setPos(prev => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
  }, [mode]);

  // Escape closes it (and the panel's own Esc = Stop does not fire for a dismissal), a press outside closes it, a resized pane closes it
  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation(); e.preventDefault();
      const inside = cardRef.current?.contains(document.activeElement);
      closeNow();
      if (inside) chip()?.focus();
    };
    const onDown = (e: Event) => { const x = e.target as Node; if (!host.current?.contains(x) && !cardRef.current?.contains(x)) closeNow(); };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('resize', closeNow);
    return () => { window.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onDown, true); window.removeEventListener('resize', closeNow); };
  }, [mode]);
  // opened by a click: the person is in it (the link takes the focus, so the keyboard works there)
  useEffect(() => { if (mode === 'pinned') (cardRef.current?.querySelector<HTMLElement>('[data-us-link]') ?? cardRef.current)?.focus({ preventScroll: true }); }, [mode]);

  // the chip is a button: arriving at it with Tab opens the card (not after a pointer or after Escape from the menu), and its own click (the model menu) closes it
  useEffect(() => {
    const button = chip();
    if (!button || !enabled) return;
    const onWinKey = (e: KeyboardEvent) => { tabbedAt.current = e.key === 'Tab' ? Date.now() : 0; };
    const onWinPointer = () => { tabbedAt.current = 0; };
    const onFocus = () => { if (tabbedAt.current && Date.now() - tabbedAt.current < 500) openLater('focus'); };
    const onBlur = (e: FocusEvent) => { clear(); if (modeRef.current === 'focus' && !cardRef.current?.contains(e.relatedTarget as Node | null)) setMode(null); };
    const onKey = (e: KeyboardEvent) => {
      const link = cardRef.current?.querySelector<HTMLElement>('[data-us-link]');
      if (e.key === 'Tab' && !e.shiftKey && modeRef.current && link) { e.preventDefault(); setMode('pinned'); link.focus({ preventScroll: true }); }
    };
    const onClick = (e: MouseEvent) => { if (host.current?.contains(e.target as Node)) return; closeNow(); };
    window.addEventListener('keydown', onWinKey, true);
    window.addEventListener('pointerdown', onWinPointer, true);
    button.addEventListener('focus', onFocus);
    button.addEventListener('blur', onBlur);
    button.addEventListener('keydown', onKey);
    button.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onWinKey, true); window.removeEventListener('pointerdown', onWinPointer, true);
      button.removeEventListener('focus', onFocus); button.removeEventListener('blur', onBlur); button.removeEventListener('keydown', onKey); button.removeEventListener('click', onClick);
    };
  }, [enabled]);

  return {
    mode, pos, cardRef,
    ring: enabled ? {
      onPointerEnter: (e: ReactPointerEvent) => { if (e.pointerType === 'touch') return; suppressTitle(); openLater('hover'); },
      onPointerLeave: () => { clear(); if (modeRef.current === 'hover') closeLater(); else if (!modeRef.current) restoreTitle(); },
      // the ring's own click shows the numbers; it does not also open the model menu
      onClick: (e: ReactMouseEvent) => { e.preventDefault(); e.stopPropagation(); clear(); setMode(m => (m === 'pinned' ? null : 'pinned')); },
    } : {},
    card: {
      onPointerEnter: () => clear(),
      onPointerLeave: () => { if (modeRef.current === 'hover') closeLater(); },
      onKeyDown: (e: ReactKeyboardEvent) => {
        if (e.key !== 'Tab') return;
        e.preventDefault();
        const b = chip();
        if (e.shiftKey) { setMode('focus'); b?.focus({ preventScroll: true }); } else { closeNow(); b?.focus({ preventScroll: true }); }
      },
      onLink: closeNow,
    },
  };
}

/** `connection`: the model menu's key of the AI in use (`p:<id>` / `a:<id>`). `inline`: in a menu row (the AI's own arc alone, no card, no description wiring). `aiName`: the AI as the person knows it, for the card. */
export function UsageRing({ connection, size = 14, inline, aiName }: { connection?: string; size?: number; inline?: boolean; aiName?: string }) {
  const t = useT();
  const key = usageKeyOf(connection);
  const report = useUsageReport(key);
  const credits = useCredits();
  useUsageOnOpen(inline ? undefined : key);
  const id = useId(), host = useRef<HTMLSpanElement>(null);
  const model = limitsOf(report, inline ? undefined : credits);
  const text = model.show ? limitsSentence(t as never, model) : '';
  const shown = model.show && !!connection;
  const limits = useLimitsCard(host, shown && !inline);
  // the chip's accessible description: both measures in one sentence (the chip keeps its own name)
  useEffect(() => {
    const button = host.current?.closest('button');
    if (!button || inline || !text) return;
    const previous = button.getAttribute('aria-describedby');
    button.setAttribute('aria-describedby', previous ? `${previous} ${id}` : id);
    return () => { if (previous) button.setAttribute('aria-describedby', previous); else button.removeAttribute('aria-describedby'); };
  }, [text, inline, id]);
  if (!shown) return null;
  const { ai } = model, credit = model.credits;
  // the arcs: AI outside, credits inside; one arc alone sits at the outer radius (a model on this computer: only credits; no credits: only the AI)
  const two = !!credit && ai.state !== 'none';
  const outer = two ? { fraction: ai.state === 'reported' ? ai.fraction : undefined, tone: (ai.tone ?? 'quiet') as ArcTone } : ai.state === 'reported' ? { fraction: ai.fraction, tone: (ai.tone ?? 'quiet') as ArcTone } : { fraction: credit!.fraction, tone: credit!.tone };
  const reachedDot = ai.reached || !!credit?.reached;
  return (
    <>
      <span ref={host} className="us-ring" data-tone={model.tone} data-stale={ai.stale ? '' : undefined} data-inline={inline ? '' : undefined} data-card={limits.mode ?? undefined} data-reached={reachedDot ? '' : undefined} {...limits.ring}>
        <RingMark fraction={outer.fraction} tone={outer.tone} stale={ai.stale && ai.state === 'reported'} size={size} reached={reachedDot} {...(two && credit ? { inner: { fraction: credit.fraction, tone: credit.tone } } : {})} />
        <span id={id} className="us-sr">{t('ulim.ring' as never, { text } as never)}</span>
      </span>
      {limits.mode && !inline && createPortal(
        <LimitsCard ref={limits.cardRef} id={`${id}-card`} model={model} aiName={aiName} style={{ left: limits.pos?.left ?? 0, top: limits.pos?.top ?? 0, visibility: limits.pos ? 'visible' : 'hidden' }} {...limits.card} />,
        layer(),
      )}
    </>
  );
}
