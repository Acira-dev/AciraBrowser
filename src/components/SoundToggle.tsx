import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { DotMatrix } from './DotMatrix';
import { oklchToRgb } from '../ui/siteIconColor';
import type { TabSound } from '../ui/tabSound';
import '../styles/sound-toggle.css';

/** The mute button of a tab that plays sound or is muted (14.6). It lives in the slot the sound bars live in: the bars are the resting look of a playing tab, and when the pointer (or the keyboard) is on the tab
 * they morph into the speaker button, on the spring the tab merges use. The look is drawn by sound-toggle.css from `data-sound` and the tab's own :hover / :focus-visible; nothing here changes layout. `tile`: on a Favorites tile the SAME bars
 * stand under the icon, in the tab row's ink, straight on the tile; its speaker takes the icon's own colour. The label and title are the caller's (Mute / Unmute, with the tab's name); the click is the caller's (tab.mute). */
export function SoundToggle({ sound, variant = 'tab', className = '', label = '', title = '', reducedMotion = false, onToggle, tabIndex, ink }: {
  sound: Exclude<TabSound, null>; variant?: 'tab' | 'tile' | 'card'; className?: string; label?: string; title?: string; reducedMotion?: boolean; onToggle?: () => void; tabIndex?: number;
  /** The colour of the tile's speaker (not of its bars, which are the tab row's): the favicon's main colour (hue and chroma, siteIconColor.ts), toned to the theme so it reads on dark, light and the gradient. */ ink?: { h: number; c: number };
}) {
  const node = useRef<HTMLElement>(null), [light, setLight] = useState(false);
  useEffect(() => {
    const app = node.current?.closest<HTMLElement>('.app'); if (!app || !ink) return;
    const read = () => setLight(app.dataset.theme === 'light'); read();
    const observer = new MutationObserver(read); observer.observe(app, { attributes: true, attributeFilter: ['data-theme'] }); return () => observer.disconnect();
  }, [!!ink]);
  // After a mute the SAME bars stay for the length of the morph, so they gather into the speaker instead of vanishing; then they go and nothing paints. (Decided in an effect after the fact, they were removed first and came back as new,
  // already hidden elements.) A control that appears muted has none. Coming back from muted, the new bars start from the gathered place (`data-from`, sound-toggle.css @starting-style), so they do not pop in over the speaker.
  const [gone, setGone] = useState(sound === 'muted'), card = variant === 'card';
  useEffect(() => { if (sound !== 'muted') { setGone(false); return; } const timer = window.setTimeout(() => setGone(true), 700); return () => window.clearTimeout(timer); }, [sound]);
  const seen = useRef(sound), fromMuted = useRef(false);
  if (seen.current !== sound) { fromMuted.current = seen.current === 'muted'; seen.current = sound; }
  const from = fromMuted.current ? 'muted' : undefined;
  const rgb = ink ? oklchToRgb(light ? .5 : .8, ink.c, ink.h) : null, style = rgb ? { '--st-ink': `rgb(${rgb.join(', ')})` } as CSSProperties : undefined;
  const tile = variant === 'tile', bars = sound === 'playing' || !gone;
  const press = (event: PointerEvent<HTMLElement>) => event.stopPropagation();
  const click = (event: MouseEvent<HTMLElement>) => { event.preventDefault(); event.stopPropagation(); onToggle?.(); };
  // The tile's is a span (a tile is itself a button); the tab's is a button.
  const props = { className: `sound-toggle ${className}`.trim(), 'data-sound': sound, 'data-from': from, 'data-variant': variant, 'aria-pressed': sound === 'muted', 'aria-label': label, title, style, onPointerDown: press, onClick: click };
  const body = <>
    <span className="st-layer st-plate st-move" aria-hidden="true" />
    {bars && <span className="st-layer st-bars" aria-hidden="true">
      <span className="st-bars-l st-move"><DotMatrix className="st-dots" preset="audio" rows={4} cols={5} snap tone="ink" reducedMotion={reducedMotion} /></span>
      <span className="st-bars-r st-move"><DotMatrix className="st-dots" preset="audio" rows={4} cols={5} snap tone="ink" reducedMotion={reducedMotion} /></span>
    </span>}
    <svg className="st-layer st-icon st-move" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path className="st-body st-move" d="M2.6 6.1h2.2L8 3.4v9.2L4.8 9.9H2.6z" />
      <path className="st-arc st-arc-1 st-move" d="M9.9 6.2a2.6 2.6 0 0 1 0 3.6" />
      <path className="st-arc st-arc-2 st-move" d="M11.5 4.5a5 5 0 0 1 0 7" />
      <path className="st-slash st-move" d="M3 2.8L13 13.2" />
    </svg>
  </>;
  // The card's is only a look: no role, no label, no press.
  if (card) return <span ref={node} aria-hidden="true" className={`sound-toggle ${className}`.trim()} data-sound={sound} data-from={from} data-variant="card">{body}</span>;
  return tile ? <span ref={node} role="button" aria-hidden="true" {...props}>{body}</span> : <button ref={node as RefObject<HTMLButtonElement>} type="button" tabIndex={tabIndex ?? -1} {...props}>{body}</button>;
}
