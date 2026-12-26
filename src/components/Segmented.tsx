import { type CSSProperties, type KeyboardEvent, useLayoutEffect, useRef } from 'react';
import './Segmented.css';

/** The one segmented control (premium components §3): 32px, a single indicator that slides between equal-width segments in 100ms,
 *  weight fixed at 500 so nothing reflows on selection. A radio group: one tab stop (the chosen segment), arrows move AND choose,
 *  Home and End jump. Colours come from `--seg-*` so a host (setup, Settings) can tone it without a second control. */
/** An option may carry a third string: what a screen reader says for it, when the visible word alone would be unclear (the shop's "Day" is "Day picture"). `fit`: each segment as wide as its
 *  own words instead of all as wide as the longest (a narrow host: Noël's New Tab card), the thumb measured to the chosen one and sliding to it in the same 100 ms. */
export function Segmented<T extends string>({ label, value, options, onChange, fit = false, off }: { /** Segments that cannot be chosen here: shown, dimmed, passed over by the arrows (the row says why). */ off?: readonly T[]; label: string; value: T; options: readonly (readonly [T, string] | readonly [T, string, string])[]; onChange: (value: T) => void; fit?: boolean }) {
  const index = Math.max(0, options.findIndex(([option]) => option === value));
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Every control, not only `fit` (design audit A3-08, 25 Dec): a narrow box shrinks its segments by their words, so "the box divided by the count" put the plate 14 px into the next word at 900 px.
    const node = root.current; if (!node) return;
    const place = () => { const chosen = node.querySelectorAll<HTMLButtonElement>('button')[index]; if (!chosen || !chosen.offsetWidth) return; node.style.setProperty('--seg-x', `${chosen.offsetLeft - 2}px`); node.style.setProperty('--seg-w', `${chosen.offsetWidth}px`); node.dataset.thumb = 'measured'; };
    place();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;   // the words' face arriving, or another language
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [fit, index, options]);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    let next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + step + options.length) % options.length;
    for (let tries = 0; off?.includes(options[next][0]) && tries < options.length; tries++) next = (next + (event.key === 'Home' ? 1 : event.key === 'End' ? -1 : step) + options.length) % options.length;
    if (off?.includes(options[next][0])) return;
    onChange(options[next][0]);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  return <div ref={root} className="acira-seg" data-fit={fit || undefined} role="radiogroup" aria-label={label} onKeyDown={keys} style={{ '--seg-count': options.length, '--seg-index': index } as CSSProperties}>
    <span className="acira-seg-thumb" aria-hidden="true" />
    {options.map(([option, text, spoken]) => <button key={option} type="button" className="acira-seg__one" role="radio" aria-checked={value === option} aria-label={spoken} aria-disabled={off?.includes(option) || undefined} tabIndex={value === option ? 0 : -1} onClick={() => { if (!off?.includes(option)) onChange(option); }}>{text}</button>)}
  </div>;
}
