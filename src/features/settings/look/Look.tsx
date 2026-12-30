import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Segmented } from '../../../components/Segmented';
import { systemReducedMotion } from '../../../ui/sharedMotion';
import { fieldColours, fromOklab, GROUND, hueOfColour, softenForWords } from './groundColour';
import '../../agent-ui/parts.css';
import './look.css';

/* Settings, profiles and the account in the new design (founder, 21 Dec 2026): the thing itself stands in the middle with its neighbours beside it (Ring), everything else is a flat row in a
 * soft group, and what is not on the front of a page is one press further behind its row (Behind). Keys, the switch, icons and signs are the shared pieces of features/agent-ui; the one movement is features/agent-ui/motion.ts. */

/** Where a row stands: on the front of its page (its long explanation is behind the small i), or behind a row (as it always was: every word is there). */
export type Place = 'front' | 'behind' | 'hero' | null;
export const PlaceContext = createContext<Place>(null);
export const usePlace = () => useContext(PlaceContext);
/** The rows a person meets first: one soft group, no title over it (the title is still read out). */
export const Front = ({ children }: { children: ReactNode }) => <PlaceContext.Provider value="front"><div className="sx-front">{children}</div></PlaceContext.Provider>;
/** Rows with their title over them, always open (a list that is the page's own matter). */
export const Titled = ({ children }: { children: ReactNode }) => <PlaceContext.Provider value={null}>{children}</PlaceContext.Provider>;
/** Everything else of the page: each titled group is one row that opens in place (SettingGroup folds itself here); search and links open it. */
export const Behind = ({ children }: { children: ReactNode }) => <PlaceContext.Provider value="behind"><div className="sx-behind">{children}</div></PlaceContext.Provider>;

/** Rows inside the box itself: the page's own groups without a frame of their own, one or two beside each other. */
export const Inside = ({ children, two }: { children: ReactNode; two?: boolean }) => <PlaceContext.Provider value="hero"><div className="sx-in" data-two={two || undefined}>{children}</div></PlaceContext.Provider>;

/** The box of the page: what it is about, big. */
export function Hero({ children, id, className = '', label }: { children: ReactNode; id?: string; className?: string; label?: string }) {
  return <section className={`sx-box sx-hero ${className}`.trim()} data-setting={id} data-hero="" aria-label={label} data-form-item><PlaceContext.Provider value={null}>{children}</PlaceContext.Provider></section>;
}
/** The name of what stands in the middle and one line about it; the words change in place. */
export function HeroName({ name, line, children }: { name: ReactNode; line?: ReactNode; children?: ReactNode }) {
  return <div className="sx-name"><b className="sx-name__big">{name}</b>{line && <span className="sx-name__line">{line}</span>}{children}</div>;
}
/** What the box is about, when nothing stands in its middle: one heading, one sentence, and what it can be switched with. */
export const Headline = ({ title, line, children, id }: { title: ReactNode; line?: ReactNode; children?: ReactNode; id?: string }) => <div className="sx-headline" data-setting={id}><div className="sx-headline__words"><h2 className="sx-headline__title">{title}</h2>{line && <p className="sx-headline__line">{line}</p>}</div>{children}</div>;
/** Keys under it: only answers. */
export const Keys = ({ children, narrow }: { children: ReactNode; narrow?: boolean }) => <div className="au-keys sx-keys" data-narrow={narrow || undefined}>{children}</div>;

export interface RingItem<T extends string> { id: T; label: string; art: ReactNode; /** it opens something instead of being chosen (the plus) */ act?: () => void; disabled?: boolean; anchor?: string }
/** One of a few: the chosen one swells into the middle, the others wait beside it. One radio group: Tab reaches the chosen one, the arrows move and choose, Home and End jump. */
export function Ring<T extends string>({ items, value, onPick, label, size = 'face', quiet = false }: { /** pictures only (WindowChoice): the words under them are the control, so these are for the mouse and say nothing */ quiet?: boolean; items: ReadonlyArray<RingItem<T>>; value: T; onPick: (id: T) => void; label: string; /** 'face': a round picture; 'window': a small window; 'mark': a sign; 'word': a word */ size?: 'face' | 'window' | 'mark' | 'word' }) {
  const root = useRef<HTMLDivElement>(null), at = Math.max(0, items.findIndex(item => item.id === value)), drag = useRef<number | null>(null);
  const pick = (index: number) => { const item = items[index]; if (!item || item.disabled) return; if (item.act) item.act(); else if (item.id !== value) onPick(item.id); };
  const side = () => (root.current && getComputedStyle(root.current).direction === 'rtl' ? -1 : 1);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? side() : event.key === 'ArrowLeft' ? -side() : event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault(); event.stopPropagation();
    const all = [...(root.current?.querySelectorAll<HTMLButtonElement>('.sx-ring__one') ?? [])], from = Math.max(0, all.indexOf(document.activeElement as HTMLButtonElement));
    let next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : Math.min(items.length - 1, Math.max(0, from + step));
    while (items[next]?.disabled && step && items[next + step]) next += step;
    if (items[next]?.disabled) return;
    all[next]?.focus({ preventScroll: true });
    if (!items[next]!.act) pick(next); // the plus is reached, not pressed, by an arrow
  };
  return <div ref={root} className="sx-ring" data-size={size} role={quiet ? undefined : 'radiogroup'} aria-label={quiet ? undefined : label} aria-hidden={quiet || undefined} onKeyDown={quiet ? undefined : keys} onMouseDown={quiet ? event => event.preventDefault() : undefined}
    onPointerDown={event => { drag.current = event.clientX; }} onPointerUp={event => { const x = drag.current; drag.current = null; if (x !== null && Math.abs(event.clientX - x) > 36) { const to = at + (event.clientX < x ? 1 : -1) * side(); if (!items[to]?.act) pick(to); } }}>
    {items.map((item, index) => { const d = index - at, e = Math.abs(d);
      return <button key={item.id} type="button" className="sx-ring__one" role={quiet ? undefined : item.act ? 'button' : 'radio'} aria-checked={quiet || item.act ? undefined : index === at} aria-label={quiet ? undefined : item.label} title={index === at ? undefined : item.label} aria-disabled={item.disabled || undefined} tabIndex={!quiet && (index === at || item.act) ? 0 : -1}
        data-on={index === at || undefined} data-away={e > 2 || undefined} data-id={item.id} data-setting={item.anchor} style={{ '--d': d, '--e': e } as CSSProperties} onClick={() => pick(index)}>{item.art}</button>; })}
  </div>;
}

/** One of a few windows (Light or dark, where the tabs stand, what opens at the start): the pictures, and under them EVERY choice in words. Beta 15 had the pictures and only the chosen
 *  one's name, and a card under 600 px hides the neighbours: at a usual window size nothing said that there was a Light at all (the founder, 27 Dec: "i cant change to light where is it"). */
export function WindowChoice<T extends string>({ items, value, onPick, label, line }: { items: ReadonlyArray<{ id: T; word: string; /** read out, where the word alone would be unclear */ said?: string; art: ReactNode }>; value: T; onPick: (id: T) => void; label: string; line?: ReactNode }) {
  return <>
    <Ring size="window" quiet label={label} value={value} onPick={onPick} items={items.map(({ id, word, said, art }) => ({ id, label: said ?? word, art }))} />
    <div className="sx-choices" data-many={items.length > 3 || undefined}><Segmented fit label={label} value={value} onChange={onPick} options={items.map(({ id, word, said }) => [id, word, said ?? word] as const)} />{line && <span className="sx-name__line">{line}</span>}</div>
  </>;
}

export interface Pick { id: string; title: string; note?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean; /** the long explanation, read out and shown while the pointer rests on it */ detail?: string }
/** Several things of which some are chosen: a list with check boxes, two beside each other. */
export function Picks({ picks, label }: { picks: ReadonlyArray<Pick>; label: string }) {
  return <div className="sx-picks" role="group" aria-label={label}>
    {picks.map(pick => <label key={pick.id} className="sx-check" data-setting={pick.id} title={pick.detail} data-off={pick.disabled || undefined}>
      <input type="checkbox" className="sx-check__box" checked={pick.on} disabled={pick.disabled} aria-label={pick.title} aria-description={[pick.note, pick.detail].filter(Boolean).join('. ') || undefined} onChange={event => pick.onChange(event.target.checked)} />
      <span className="sx-check__name">{pick.title}</span>{pick.note && <small className="sx-check__note">{pick.note}</small>}
    </label>)}
  </div>;
}

/** The page's ground. Glass (the founder, try 33, the design notes "Update, 23 Dec ~15:20"): a SOFT version of what the person has: their own gradient, else the theme's picture, else the
 *  profile's picture, else the profile's colour, big and blurred, an ambient field with its own changes of colour (the account-redesign drawing: blur ~70 px, saturate 1.25, a tint
 *  over it). It is painted ONCE per change into a small canvas the page stretches (never a live blur over the page), and every pixel is held to the words' luminance
 *  (groundColour.ts softenForWords), so words keep 4.5:1 and quiet words 3:1 on any picture. the co-founder's even hue is only the first paint while the field is made.
 *  GROUND-RULE-2 (24 Dec): the field only with the person's own colours or a theme; every other look under Glass is plain glass (`plainGlass`): the window's own surface, nothing sampled.
 *  Off (the plain ground): Matte or Glossy, a private or Tor window, less transparency or more contrast: what `off` and the stylesheet say. */
export function Ground({ picture, gradient, color, off, solid, dark, plainGlass, full, placed }: { /** 100 % Window opacity: nothing shows through the glass, so the page keeps its usual quiet words (agent-ui/parts.css --sx-quiet) */ full?: boolean; picture?: string | null; gradient?: readonly string[]; color?: string; off?: boolean; /** 24 Dec: the window's field in place (PageGround), painted fixed to the window: no canvas */ placed?: string; /** Matte or Glossy: the plain ground is solid */ solid?: boolean; dark: boolean; /** Glass with no own colours and no theme: no field at all, the window's own glass, thick enough for the words (look.css) */ plainGlass?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), [painted, setPainted] = useState(false);
  const fallback = hueOfColour(color), stops = gradient && gradient.length >= 2 ? gradient.join(' ') : '';
  useEffect(() => {
    setPainted(false);
    if (off || plainGlass || placed) return;
    const node = canvas.current, context = node?.getContext('2d', { willReadFrequently: true });
    if (!node || !context) return;
    const width = 160, height = 100, bleed = 28; node.width = width; node.height = height;
    // the field is drawn past the canvas' edges, so the blur never pulls in an empty edge
    const finish = () => { context.filter = 'none'; try { const data = context.getImageData(0, 0, width, height); softenForWords(data.data, dark); context.putImageData(data, 0, 0); setPainted(true); } catch { /* a picture whose pixels may not be read: the first paint stays */ } };
    const blurred = () => { context.clearRect(0, 0, width, height); context.filter = 'blur(9px) saturate(1.25)'; };
    const ownColour = () => {
      const [base, warm, cool] = fieldColours(color); blurred(); context.fillStyle = base; context.fillRect(-bleed, -bleed, width + 2 * bleed, height + 2 * bleed);
      for (const [x, y, r, c] of [[.18, .22, .75, warm], [.86, .82, .7, cool]] as const) { const g = context.createRadialGradient(x * width, y * height, 0, x * width, y * height, r * width); g.addColorStop(0, c); g.addColorStop(1, 'transparent'); context.fillStyle = g; context.fillRect(-bleed, -bleed, width + 2 * bleed, height + 2 * bleed); }
      finish();
    };
    if (stops) {
      const list = stops.split(' '); blurred(); const g = context.createLinearGradient(0, 0, width, height);
      list.forEach((c, i) => g.addColorStop(i / (list.length - 1), c)); context.fillStyle = g; context.fillRect(-bleed, -bleed, width + 2 * bleed, height + 2 * bleed); finish(); return;
    }
    if (!picture) { ownColour(); return; }
    let live = true; const image = new Image();
    image.onload = () => {
      if (!live) return; blurred();
      const scale = Math.max((width + 2 * bleed) / (image.naturalWidth || 1), (height + 2 * bleed) / (image.naturalHeight || 1)), w = image.naturalWidth * scale, h = image.naturalHeight * scale;
      context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h); finish();
    };
    image.onerror = () => { if (live) ownColour(); };
    image.src = picture; return () => { live = false; };
  }, [picture, stops, color, off, dark, plainGlass]);
  // the plain ground (Matte, Glossy, a private window): the page's own colour, never less than .62, so a see-through window (opacity 40) never lets the desktop run behind the words
  if (off) return <div className="sx-ground" aria-hidden="true" data-plain="" data-solid={solid ? '' : undefined} />;
  // plain glass: the page lies on the window's own glass like the sidebar and the side chat; no canvas, nothing is sampled
  if (plainGlass) return <div className="sx-ground" aria-hidden="true" data-glass="" data-dark={dark ? '' : undefined} data-full={full ? '' : undefined} />;
  if (placed) return <div className="sx-ground" aria-hidden="true" data-placed="" style={{ '--sx-placed': placed } as CSSProperties} />;
  const { L, C } = dark ? GROUND.dark : GROUND.light, angle = fallback * Math.PI / 180;
  const plain = `rgb(${fromOklab(L, C * Math.cos(angle), C * Math.sin(angle)).map(Math.round).join(' ')})`;
  return <div className="sx-ground" aria-hidden="true" style={{ background: plain } as CSSProperties} data-picture={painted ? '' : undefined} data-soft=""><canvas ref={canvas} className="sx-ground__picture" /></div>;
}
/** Words that change in place: the old ones go, the new ones come (the first time they are simply there). */
export function useSwap<T extends HTMLElement>(key: string) {
  const ref = useRef<T>(null), last = useRef(key);
  useLayoutEffect(() => { if (last.current === key) return; last.current = key; const node = ref.current; if (!node || typeof node.animate !== 'function' || document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true' || systemReducedMotion()) return; node.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.22, 1, .36, 1)' }); }, [key]);
  return ref;
}
