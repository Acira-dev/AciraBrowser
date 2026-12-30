import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ANGLE_STEP, CORNER_ANGLE } from '../../../runtime/ownColours';
import { t } from '../../../i18n';

/**
 * The direction of your gradient (the founder, 27 Dec: "change the direction of the gradient"): a small dial in the gradient's own colours, running the way the window's
 * does. Press or drag round it: the point on its rim shows where the colours run to, in steps of 15 degrees, and the window turns with it. Arrow keys turn it a
 * step, two presses put it back to corner to corner. It speaks of the direction as it is SEEN; the caller keeps it for either side of the sidebar (runtime/ownColours.ts).
 */
export function AngleDial({ angle, colours, disabled, onTurn }: { /** degrees as seen: 0 up, 90 right, 180 down */ angle: number; colours: string[]; disabled?: boolean; onTurn: (angle: number) => void }) {
  const dial = useRef<HTMLButtonElement>(null), at = useRef(angle), frame = useRef(0);
  useEffect(() => { if (!frame.current) at.current = angle; }, [angle]);   // a step still on its way counts as made: the next one goes on from it
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const send = useRef(onTurn); send.current = onTurn;
  // at most one change a frame, and only when the step under the pointer is a new one
  const turn = (next: number) => {
    const step = ((Math.round(next / ANGLE_STEP) * ANGLE_STEP) % 360 + 360) % 360;
    if (step === at.current) return;
    at.current = step;
    if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; send.current(at.current); });
  };
  const toward = (event: { clientX: number; clientY: number }) => {
    const r = dial.current?.getBoundingClientRect(); if (!r) return;
    const x = event.clientX - r.left - r.width / 2, y = event.clientY - r.top - r.height / 2;
    if (Math.hypot(x, y) >= 5) turn(Math.atan2(x, -y) * 180 / Math.PI);   // the very middle points nowhere
  };
  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    toward(event);
  };
  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
    const by = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 0;
    if (disabled || !by) return;
    event.preventDefault(); event.stopPropagation();
    turn(at.current + by * ANGLE_STEP);
  };
  // the whole gradient inside the circle: a slanted one would lose its ends in the box's corners
  const r = angle * Math.PI / 180, edge = 50 - 50 / (Math.abs(Math.sin(r)) + Math.abs(Math.cos(r)));
  const fill = colours.length > 1 ? `linear-gradient(${angle}deg in oklch, ${colours.map((c, i) => `${c} ${+(edge + (100 - 2 * edge) * i / (colours.length - 1)).toFixed(1)}%`).join(', ')})` : colours[0];
  return <span className="ad" data-disabled={disabled || undefined}>
    <span className="ad-value" aria-hidden="true">{angle}°</span>
    <button ref={dial} type="button" role="slider" className="ad-dial" aria-label={t('owncolours.direction')} aria-valuemin={0} aria-valuemax={360 - ANGLE_STEP} aria-valuenow={angle} aria-valuetext={`${angle}°`}
      disabled={disabled} style={{ '--ad-fill': fill, '--ad-turn': `${angle}deg` } as CSSProperties}
      onPointerDown={down} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) toward(event); }} onDoubleClick={() => turn(CORNER_ANGLE)} onKeyDown={keys}>
      <span className="ad-point" aria-hidden="true" />
    </button>
  </span>;
}
