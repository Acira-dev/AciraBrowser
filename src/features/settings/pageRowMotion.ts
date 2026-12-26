import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { glideBy, motionSpeed, pauseGlide, playSpring, springNow } from "../../ui/sharedMotion";

/** Settings rows that come, go or move because a control on the page was pressed (the founder on try 34, Open profiles: "it disappears out of nowhere", then
 *  "anything like this"). Measured before: a row appeared or left in one frame and everything under it jumped (a Reset row after a toolbar key, the
 *  suggestions source, Privacy's clean-up rows, the proxy fields, Your AI's pages, Open profiles with one profile). Now, on the house springs:
 *  a card or row whose height changed grows or shrinks to it (the rows after it move with it, in the flow), a row that stays glides to its new place,
 *  a new row fades in and settles 4 px, and a row that left fades out where it stood. Animation speed Off: everything at once, as before.
 *
 *  Only changes that follow a press or a key on the page are moved (the places are read at the press, `pointerdown`/`keydown`, and kept for 2 s):
 *  a page change, the search, a fold opening (its own sweep) and the page's own live updates change at once. */
const ROWS = "[data-setting], .st-group";
const SKIP = "[data-motion-ghost], [data-motion-skip], .browser-popup, .popup-surface, dialog";
const FRESH_MS = 2000, CAP = 400;
interface Place { y: number; x: number; w: number; h: number }

function tracked(page: HTMLElement): HTMLElement[] {
  return ([...page.querySelectorAll(ROWS)] as HTMLElement[]).filter((el) => !el.closest(SKIP) && el.getClientRects().length > 0);
}
/** Where each row stands in the page's layout (offsets: a glide's translate is not counted, so a row in flight is read at its place). */
function measure(page: HTMLElement, els: HTMLElement[]): Map<HTMLElement, Place> {
  const out = new Map<HTMLElement, Place>();
  for (const el of els) {
    let y = 0, x = 0, node: HTMLElement | null = el;
    while (node && node !== page) { y += node.offsetTop; x += node.offsetLeft; const next = node.offsetParent as HTMLElement | null; if (!next || !page.contains(next) && next !== page) { y -= page.offsetTop; x -= page.offsetLeft; break; } node = next; }
    out.set(el, { y, x, w: el.offsetWidth, h: el.offsetHeight });
  }
  return out;
}
const depth = (el: Element): number => { let n = 0; for (let p = el.parentElement; p; p = p.parentElement) n++; return n; };
function nearest<T>(el: HTMLElement, map: Map<HTMLElement, T>, stop: HTMLElement): T | undefined {
  for (let p = el.parentElement; p && p !== stop; p = p.parentElement) { const hit = map.get(p as HTMLElement); if (hit !== undefined) return hit; }
  return undefined;
}

export function usePageRowMotion(main: RefObject<HTMLElement | null>, pageKey: unknown): void {
  const base = useRef<{ at: number; places: Map<HTMLElement, Place> } | null>(null);
  // A new page (or the search) is a new layout: nothing to move from.
  useLayoutEffect(() => { base.current = null; }, [pageKey]);
  useEffect(() => {
    const host = main.current; if (!host) return;
    // the page is the rows' offset parent, so their places are read against it
    const page = () => { const p = host.querySelector<HTMLElement>(".bs-page"); if (p && getComputedStyle(p).position === "static") p.style.position = "relative"; return p; };
    const read = () => {
      const p = page(); if (!p || motionSpeed() === "off") { base.current = null; return; }
      const els = tracked(p); if (els.length > CAP) { base.current = null; return; }
      base.current = { at: performance.now(), places: measure(p, els) };
    };
    const forget = () => { base.current = null; };
    const changed = () => {
      const was = base.current, p = page();
      if (!was || !p || performance.now() - was.at > FRESH_MS || motionSpeed() === "off") return;
      const before = was.places, now = performance.now(), carried = new Map<HTMLElement, ReturnType<typeof pauseGlide>>();
      for (const el of before.keys()) { const state = pauseGlide(el, now); if (state) carried.set(el, state); }
      const els = tracked(p); if (els.length > CAP) { base.current = null; return; }
      let after = measure(p, els);
      const grow = springNow("panel.expand", true), shrink = springNow("panel.collapse", true);
      // 1) heights: the deepest box first; a box whose children now animate from their old heights is measured again and usually needs nothing
      const sized = els.filter((el) => { const b = before.get(el), a = after.get(el); return b && a && Math.abs(b.h - a.h) > 1; }).sort((a, b) => depth(b) - depth(a));
      let resized = false;
      for (const el of sized) {
        const old = before.get(el)!.h, cur = el.offsetHeight; if (Math.abs(old - cur) <= 1) continue;
        const overflow = el.style.overflow; el.style.overflow = "clip";
        const run = playSpring(el, [{ height: `${old}px` }, { height: `${cur}px` }], cur > old ? grow : shrink, { fill: "none" });
        if (!run) { el.style.overflow = overflow; continue; }
        resized = true; const done = () => { el.style.overflow = overflow; }; run.finished.then(done, done);
      }
      if (resized) after = measure(p, els);   // the rows after a box that animates its height stand where they were: the flow carries them
      // 2) places: a row that stays glides from where it stood; one inside a row or card that glides goes with it
      const shifts = new Map<HTMLElement, number>(), glide = springNow("reorder.move", true);
      for (const el of els) {
        const b = before.get(el), a = after.get(el); if (!b || !a) continue;
        const dy = b.y - a.y, local = dy - (nearest(el, shifts, p) ?? 0); shifts.set(el, dy);
        if (Math.abs(local) > 1) glideBy(el, { x: 0, y: local }, glide, carried.get(el) ?? null);
        else if (carried.get(el)) glideBy(el, { x: 0, y: 0 }, glide, carried.get(el) ?? null);
      }
      // 3) new rows fade in and settle (only the outermost new one; what is inside it comes with it)
      const enter = springNow("menu.content", true), isNew = new Set(els.filter((el) => !before.has(el)));
      for (const el of isNew) {
        let inner = false; for (let q = el.parentElement; q && q !== p; q = q.parentElement) if (isNew.has(q as HTMLElement)) { inner = true; break; }
        if (!inner) playSpring(el, [{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], enter, { fill: "backwards" });
      }
      // 4) rows that left: a copy fades out where the row stood (only the outermost one that left)
      const leave = springNow("menu.fade", true);
      for (const [el, at] of before) {
        if (el.isConnected) continue;
        let inner = false; for (let q = el.parentElement; q; q = q.parentElement) if (before.has(q as HTMLElement) && !(q as HTMLElement).isConnected) { inner = true; break; }
        if (inner) continue;
        const ghost = el.cloneNode(true) as HTMLElement;
        ghost.setAttribute("data-motion-ghost", ""); ghost.setAttribute("aria-hidden", "true"); ghost.inert = true;
        Object.assign(ghost.style, { position: "absolute", left: `${at.x}px`, top: `${at.y}px`, width: `${at.w}px`, height: `${at.h}px`, margin: "0", pointerEvents: "none", zIndex: "1" });
        p.appendChild(ghost);
        const fade = playSpring(ghost, [{ opacity: 1 }, { opacity: 0 }], leave, { fill: "forwards" });
        if (fade) fade.finished.then(() => ghost.remove(), () => ghost.remove()); else ghost.remove();
      }
      // the next change (a second answer from main) moves from here: the places where things stand now, not where they are drawn
      base.current = { at: was.at, places: measure(p, els) };
    };
    const observer = new MutationObserver((records) => { if (records.some((r) => r.type === "characterData" || ![...r.addedNodes, ...r.removedNodes].every((n) => n instanceof HTMLElement && n.hasAttribute("data-motion-ghost")))) changed(); });
    observer.observe(host, { childList: true, characterData: true, subtree: true });   // React changes words in place (a detail line growing a line): text data, not nodes
    host.addEventListener("pointerdown", read, true); host.addEventListener("keydown", read, true); host.addEventListener("toggle", forget, true);
    return () => { observer.disconnect(); host.removeEventListener("pointerdown", read, true); host.removeEventListener("keydown", read, true); host.removeEventListener("toggle", forget, true); };
  }, [main]);
}
