import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { GRADIENT_EXTRA } from '../../../runtime/ownColours';
import { auraColourName } from '../../../components/AuraColourPicker';
import { t } from '../../../i18n';

/**
 * The frame's colours as ONE gradient bar (b149, the founder: "how u select colours in the gradient is too weird and hard to modify"). In place of the
 * One color / Gradient switch and the numbered chips:
 * - each stop is one colour; one stop is one colour, two or more a gradient from corner to corner (the frame's own field, ui/frameField.ts);
 * - press on the bar to add a colour there; drag a stop to move it (the others make room), drag it off the bar or press its x to remove it;
 * - press a stop to open the picker for it; the keyboard: arrows move a stop, Delete removes it, Enter opens the picker.
 * It writes what the frame reads today (the colour in use, then up to three more, in order): the stops are evenly spaced because the frame's places for 2, 3
 * and 4 colours are its own (DIAG_PLACES, fitted so each colour shows the same share in every layout). While a stop is dragged `onDraft` carries the order (or
 * the list without it) so the preview follows; `onCommit` writes it once on release.
 */
export function FrameBar({ colours, dark, disabled, onDraft, onCommit, onPick, onAdd }: {
  colours: string[]; dark: boolean; disabled?: boolean;
  onDraft: (colours: string[] | null) => void; onCommit: (colours: string[]) => void;
  /** open the picker for the stop at `index` (anchored to it) */ onPick: (index: number, anchor: HTMLElement) => void;
  /** open the picker for a new colour to go in at `index` (anchored where the bar was pressed) */ onAdd: (index: number, anchor: HTMLElement) => void;
}) {
  const bar = useRef<HTMLDivElement>(null), ghost = useRef<HTMLSpanElement>(null);
  const [drag, setDrag] = useState<{ from: number; x: number; off: boolean; order: string[] } | null>(null);
  const n = colours.length, full = n >= 1 + GRADIENT_EXTRA;
  const at = (i: number, count: number) => (count <= 1 ? 50 : (i / (count - 1)) * 100);
  const shownOrder = drag ? (drag.off ? colours.filter((_, i) => i !== drag.from) : drag.order) : colours;   // off the bar: the others close up, the lifted stop follows the pointer
  // the bar shows the colours themselves (the preview shows what the frame makes of them), blended as the frame blends them (OKLCH), each at its stop's centre
  const fill = shownOrder.length > 1 ? `linear-gradient(90deg in oklch, ${shownOrder.map((c, i) => `${c} calc(16px + (100% - 32px) * ${at(i, shownOrder.length) / 100})`).join(', ')})` : shownOrder[0] ?? 'transparent';
  const box = () => bar.current?.getBoundingClientRect();
  const slot = (clientX: number, count: number) => { const r = box(); if (!r || count <= 1) return 0; const pad = 16, u = (clientX - r.left - pad) / Math.max(1, r.width - 2 * pad); return Math.max(0, Math.min(count - 1, Math.round(u * (count - 1)))); };

  const down = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation();
    const target = event.currentTarget, start = { x: event.clientX, y: event.clientY };
    target.setPointerCapture(event.pointerId);
    let moved = false, state = { from: index, x: event.clientX, off: false, order: colours };
    const move = (e: PointerEvent) => {
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      const r = box(); const off = n > 1 && !!r && (e.clientY < r.top - 26 || e.clientY > r.bottom + 26);
      const to = slot(e.clientX, n), order = colours.filter((_, i) => i !== index); order.splice(to, 0, colours[index]);
      state = { from: index, x: e.clientX, off, order };
      setDrag(state);
      onDraft(off ? colours.filter((_, i) => i !== index) : order);
    };
    const up = () => {
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up);
      setDrag(null); onDraft(null);
      if (!moved) { onPick(index, target); return; }
      if (state.off) onCommit(colours.filter((_, i) => i !== index));
      else if (state.order.join() !== colours.join()) onCommit(state.order);
    };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
  };
  const press = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || full || event.button !== 0 || event.target !== event.currentTarget) return;
    const r = box(); if (!r || !ghost.current) return;
    // where the bar was pressed: between which two stops the new colour goes
    const u = (event.clientX - r.left - 16) / Math.max(1, r.width - 32);
    let index = n; for (let i = 0; i < n; i++) if (u * 100 < at(i, n)) { index = i; break; }
    ghost.current.style.left = `${event.clientX - r.left}px`;
    onAdd(index, ghost.current);
  };
  const keys = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (disabled) return;
    const move = (to: number) => { if (to < 0 || to >= n || to === index) return; const order = [...colours]; order.splice(index, 1); order.splice(to, 0, colours[index]); onCommit(order);
      requestAnimationFrame(() => bar.current?.querySelectorAll<HTMLButtonElement>('.fb-stop')[to]?.focus()); };
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(index - 1);
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(index + 1);
    else if ((event.key === 'Delete' || event.key === 'Backspace') && n > 1) onCommit(colours.filter((_, i) => i !== index));
    else if (event.key === 'Enter' || event.key === ' ') onPick(index, event.currentTarget);
    else return;
    event.preventDefault(); event.stopPropagation();
  };
  const name = (hex: string) => auraColourName(hex);
  return <div className="fb" data-disabled={disabled || undefined}>
    <div ref={bar} className="fb-bar" role="group" aria-label={t('owncolours.frame')} style={{ '--fb-fill': fill } as CSSProperties} onPointerDown={press} data-full={full || undefined}>
      <span ref={ghost} className="fb-ghost" aria-hidden="true" />
      {colours.map((hex, index) => {
        const dragging = drag?.from === index, place = dragging ? null : at(shownOrder.indexOf(hex), shownOrder.length);
        const r = box(), left = dragging && r ? `${Math.max(16, Math.min(r.width - 16, drag.x - r.left))}px` : `calc(16px + (100% - 32px) * ${(place ?? 0) / 100})`;
        return <span key={hex} className="fb-stop-wrap" style={{ left } as CSSProperties} data-dragging={dragging || undefined} data-off={dragging && drag?.off || undefined}>
          <button type="button" className="fb-stop" style={{ '--fb-c': hex } as CSSProperties} disabled={disabled}
            aria-label={index === 0 ? t('owncolours.stopFirst', { name: name(hex) }) : t('owncolours.stopNamed', { name: name(hex), n: index + 1 })} title={name(hex)}
            onPointerDown={event => down(event, index)} onKeyDown={event => keys(event, index)} />
          {n > 1 && !disabled && <button type="button" className="fb-remove" aria-label={t('owncolours.remove', { name: name(hex) })} title={t('owncolours.remove', { name: name(hex) })} tabIndex={-1}
            onPointerDown={event => event.stopPropagation()} onClick={() => onCommit(colours.filter((_, i) => i !== index))}><span aria-hidden="true">×</span></button>}
        </span>;
      })}
    </div>
    <button type="button" className="fb-add" aria-label={t('owncolours.addAColour')} title={t('owncolours.addAColour')} disabled={disabled || full} onClick={event => onAdd(n, event.currentTarget)}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
    </button>
  </div>;
}
