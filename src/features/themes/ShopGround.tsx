import { useEffect, useRef, useState, type MutableRefObject } from 'react';

/** The cross-fade's length (times the motion pace; themes.css .themes-ground-pic has the same), and how long a card is pointed at, or left, before the ground follows. */
const FADE_MS = 900, POINT_MS = 160, LEAVE_MS = 480;

/**
 * The shop's ground (founder, 14 Dec: "the background ... kinda just a plain colour cheap and the cards and all are premium"): behind the cards lies a theme's own
 * picture, out of focus: the card pointed at (or reached with the keyboard), the theme opened, else the one in use, else the shop's first. The pictures are made once
 * by qa/templates/bake-shop-ground.py (blurred, held at a level the page's text stands on, easing into the page's own colour at the edges), so nothing is blurred live:
 * at rest this is one small still picture, and a change is one opacity cross-fade between two of them. Under Reduce motion it does not follow the pointer.
 * It keeps its own state, so pointing at a card never renders the page.
 */
export function ShopGround({ opened, base, picture, point, quiet, pace }: {
  /** The theme opened (it stands over the others). */ opened: string | null; /** The theme shown when none is opened and no card is pointed at. */ base: string; /** A theme's ground picture, for the page's appearance. */ picture: (name: string) => string;
  /** Filled here: the page calls it with the card pointed at, or null when one is left. */ point: MutableRefObject<(name: string | null) => void>;
  quiet: () => boolean; pace: () => number;
}) {
  const [pointed, setPointed] = useState<string | null>(null), timer = useRef(0);
  point.current = name => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setPointed(quiet() ? null : name), name ? POINT_MS : LEAVE_MS); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const src = picture(opened ?? pointed ?? base);
  const [pics, setPics] = useState<{ src: string; on: boolean; first?: boolean }[]>([]);
  // the new picture is decoded first; then it comes in as the others go (one still on its way out simply turns back)
  useEffect(() => {
    let live = true; const img = new Image(); img.src = src;
    void img.decode().then(() => { if (live) setPics(was => quiet() ? [{ src, on: true }] : was.some(p => p.src === src) ? was.map(p => ({ ...p, on: p.src === src })) : [...was.map(p => ({ ...p, on: false })), { src, on: true, first: !was.length }]); }, () => undefined);
    return () => { live = false; };
  }, [src]);
  // once a change is over, only the picture in view stays
  useEffect(() => {
    if (!pics.some(p => !p.on)) return;
    const done = window.setTimeout(() => setPics(was => was.filter(p => p.on)), FADE_MS * pace() + 120); return () => window.clearTimeout(done);
  }, [pics]);
  return <div className="themes-ground" aria-hidden="true">
    {pics.map(p => <img key={p.src} className="themes-ground-pic" src={p.src} data-on={p.on || undefined} data-first={p.first || undefined} alt="" draggable={false}/>)}
  </div>;
}
