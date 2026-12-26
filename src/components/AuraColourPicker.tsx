import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { colourWords } from '../ui/frameField';
import { focusForPointer } from '../ui/activeBorder';
import { completeHexColor } from '../ui/hexColor';
import { fieldPixels, HUE_STOPS, pickColour, pickPoint } from '../ui/pickerColour';
import { t } from '../i18n';
import './AuraColourPicker.css';

/**
 * Acira's own colour picker, never the system one (14.1; b149, made graphical in the finish of Acira's cards: the founder, 7 Dec, "make it more graphical
 * like our design for cards"). One light, from above, on every part of it:
 * - the PIECE of Acira (when the caller gives one): the colour already on the frame and the open tab, as it will look, while you pick;
 * - the FIELD: a well cut into the card, across the colour's colourfulness (grey to as full as the screen shows), down its light; its point a glass lens;
 * - the HUE: a groove round the colour wheel with its own lens;
 * - the colour in words ("Amber, light 68 %") and its hex, which can be typed; Cancel and Add.
 * A press or a drag moves a point; the keyboard too (arrows, Shift for big steps). `onPreview` is called with every colour on the way (the caller tints
 * without saving), `onAdd` once with the colour chosen, `onCancel` to leave. Nothing here animates.
 */
const STEP = .02, BIG = .1, HUE_STEP = 2, HUE_BIG = 20, FIELD_W = 292, FIELD_H = 148;
export function auraColourName(hex: string, light?: number) {
  const words = colourWords(hex), pct = Math.round((light ?? words.light / 100) * 100);
  return t('owncolours.colourWords', { name: t(`owncolours.hue.${words.hue}`), light: pct });
}

export function AuraColourPicker({ initial, title, addLabel, piece, onPreview, onAdd, onCancel }: { initial?: string; title?: string; addLabel?: string; /** the colour shown on a piece of Acira */ piece?: (hex: string) => ReactNode; onPreview?: (hex: string) => void; onAdd: (hex: string) => void; onCancel: () => void }) {
  const exact = initial && /^#[\da-f]{6}$/i.test(initial) ? initial.toLowerCase() : null, start = pickPoint(exact ?? '#8b5cf6');
  const [hue, setHue] = useState(start.hue), [x, setX] = useState(start.x), [y, setY] = useState(start.y);
  // a hex typed in is the colour, exactly, until the point is moved again (the field's own round trip could move it by one level)
  const [typed, setTyped] = useState<string | null>(exact);   // the colour it opens on is kept exactly too, until the point moves
  const colour = typed ?? pickColour(hue, x, y);
  const [hexDraft, setHexDraft] = useState(colour), [typing, setTyping] = useState(false);
  const field = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), moved = useRef(false), hexId = useId();
  useEffect(() => { if (!typing) setHexDraft(colour); if (moved.current) onPreview?.(colour); }, [colour]);   // the frame follows only once the person has moved   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { focusForPointer(field.current, { preventScroll: true }); }, []);
  // the field for this hue, drawn once per hue (a few thousand points, no animation)
  useLayoutEffect(() => {
    const c = canvas.current, ctx = c?.getContext('2d'); if (!c || !ctx) return;
    const w = Math.round(FIELD_W / 2), h = Math.round(FIELD_H / 2);
    c.width = w; c.height = h; ctx.putImageData(new ImageData(fieldPixels(hue, w, h) as unknown as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  }, [hue]);
  const fromField = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setX(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))); setY(Math.min(1, Math.max(0, 1 - (event.clientY - box.top) / box.height)));
    setTyping(false); setTyped(null); moved.current = true;
  };
  const fromHue = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setHue(Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * 3600) / 10 % 360); setTyping(false); setTyped(null); moved.current = true;
  };
  const drag = (handler: (event: PointerEvent<HTMLDivElement>) => void) => ({
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => { event.currentTarget.setPointerCapture(event.pointerId); handler(event); },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) handler(event); },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => event.currentTarget.releasePointerCapture(event.pointerId),
  });
  const fieldKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? BIG : STEP;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') setX(v => Math.min(1, Math.max(0, v + (event.key === 'ArrowRight' ? step : -step))));
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') setY(v => Math.min(1, Math.max(0, v + (event.key === 'ArrowUp' ? step : -step))));
    else if (event.key === 'Enter') onAdd(colour);
    else return;
    event.preventDefault(); event.stopPropagation(); setTyping(false); setTyped(null); moved.current = true;
  };
  const hueKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? HUE_BIG : HUE_STEP;
    if (['ArrowLeft', 'ArrowDown'].includes(event.key)) setHue(v => ((v - step) % 360 + 360) % 360);
    else if (['ArrowRight', 'ArrowUp'].includes(event.key)) setHue(v => (v + step) % 360);
    else if (event.key === 'Enter') onAdd(colour);
    else return;
    event.preventDefault(); event.stopPropagation(); setTyping(false); setTyped(null); moved.current = true;
  };
  const takeHex = (text: string) => { setHexDraft(text); setTyping(true); moved.current = true; const hex = completeHexColor(text); if (hex) { const p = pickPoint(hex, hue); setHue(p.hue); setX(p.x); setY(p.y); setTyped(hex.toLowerCase()); } };
  const words = auraColourName(colour);
  return <div className="aura-picker" role="dialog" aria-label={title || t('owncolours.newColour')}
    style={{ '--aura-colour': colour, '--aura-hue': pickColour(hue, 1, .55), '--aura-x': `${x * 100}%`, '--aura-y': `${(1 - y) * 100}%`, '--aura-h': `${(hue / 360) * 100}%`, '--aura-field-w': `${FIELD_W}px`, '--aura-field-h': `${FIELD_H}px`, '--aura-hues': `linear-gradient(90deg, ${HUE_STOPS.map((c, i) => `${c} ${((i / 12) * 100).toFixed(2)}%`).join(', ')})` } as CSSProperties}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); } }}>
    <div className="aura-head"><span className="aura-title">{title || t('owncolours.newColour')}</span><span className="aura-hex-shown" aria-hidden="true">{colour.toUpperCase()}</span></div>
    {piece && <div className="aura-piece" aria-hidden="true">{piece(colour)}</div>}
    <div ref={field} className="aura-field" role="slider" tabIndex={0} aria-label={t('owncolours.fieldLabel')} aria-valuetext={words} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(x * 100)} onKeyDown={fieldKeys} {...drag(fromField)}>
      <canvas ref={canvas} className="aura-canvas" aria-hidden="true" />
      <span className="aura-point" aria-hidden="true" />
    </div>
    <div className="aura-hue" role="slider" tabIndex={0} aria-label={t('owncolours.hueLabel')} aria-valuemin={0} aria-valuemax={359} aria-valuenow={Math.round(hue)} aria-valuetext={t(`owncolours.hue.${colourWords(pickColour(hue, 1, .55)).hue}`)} onKeyDown={hueKeys} {...drag(fromHue)}>
      <span className="aura-hue-point" aria-hidden="true" />
    </div>
    <div className="aura-words">
      <span className="aura-chip" aria-hidden="true" />
      <span className="aura-name" aria-live="polite">{words}</span>
      <label className="aura-hex" htmlFor={hexId}><span className="aura-hex-label">{t('owncolours.hex')}</span>
        <input id={hexId} className="ab-input aura-hex-input" value={typing ? hexDraft : hexDraft.toUpperCase()} maxLength={9} spellCheck={false} autoComplete="off"
          onChange={event => takeHex(event.target.value)} onBlur={() => setTyping(false)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); const hex = completeHexColor(hexDraft); if (hex) onAdd(hex); } }} />
      </label>
    </div>
    <div className="aura-foot">
      <button type="button" className="aura-button" onClick={onCancel}>{t('owncolours.cancel')}</button>
      <button type="button" className="aura-button" data-primary onClick={() => onAdd(colour)}>{addLabel || t('owncolours.addColour')}</button>
    </div>
  </div>;
}
