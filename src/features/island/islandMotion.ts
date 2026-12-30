import { motionSpeed } from '../../ui/sharedMotion';
import { around, clearFrom, EAR, glideSpec, glideStep, looksAt, mix, partAt, ramp, restingAt, shapeAt, type Box, type Glide, type Part, type Places, type Rest } from './islandFlight';

/** Plays the island's motion (15.1): the numbers are islandFlight.ts, this writes them on the elements of the island's page, once a frame and only while something moves. The view it is drawn in is as
 * large as the places the shape can be until it next stands still: the room is asked for first, the shape sets off when the page has it, and what is left over is given back once it stands. */
type Shape = Box & { radius: number };
/** `pill`: it travels from there. `anchor`: which of its edges is held on the way, and the shape's own that goes with it. `tie`: a row under the head hangs from the shape's bottom edge and is as wide as the shape, a button
 * beside the name keeps to the far edge, the line under the name goes with the name. `clear`: the p from which it is seen. */
interface Mark { el: HTMLElement; kind: 'lead' | 'name' | 'end' | 'row'; pill?: Part; card: Part; size: number; anchor: 'left' | 'right'; tie?: 'bottom' | 'far' | 'name'; clear: number }
export interface MotionHooks { place: (rect: Box | null) => void; win: () => Window | null; /** It stands: tucked away, the pill, the card, or gone. */ rest: (at: Rest | 'gone') => void; /** The page has drawn the shape where the bar's own pill stands. */ drawn: () => void }

const holds = (outer: Box, inner: Box) => inner.x >= outer.x - .01 && inner.y >= outer.y - .01 && inner.x + inner.width <= outer.x + outer.width + .01 && inner.y + inner.height <= outer.y + outer.height + .01;
const same = (a: Box | null, b: Box | null) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const RESIZE_WAIT = 160;

export class IslandMotion {
  private glide: Glide = restingAt(-1); private flying = false; private blend: { from: Shape; q: Glide } | null = null; private last = 0;
  private places: Places | null = null; private rect: Box | null = null; private asked: { rect: Box; done: (() => void)[] } | null = null; private frame = 0; private waits = 0;
  private el: HTMLElement | null = null; private rtl = false; private marks: Mark[] = []; private cardSize = { width: 0, height: 0 }; private goal: Rest = -1; /** It comes from nothing, or goes: at the edge it is not there, not a line. */ private ghost = true; private shown = false; private run = 0;
  constructor(private hooks: MotionHooks) {}
  get p(): number { return this.glide.p; }
  get placed(): Box | null { return this.rect; }
  get at(): Rest | null { return this.flying ? null : this.p as Rest; }
  get moving(): boolean { return this.flying || !!this.blend || !!this.asked; }

  /** The shape's element, and with every new content its parts: where each stands in the pill's face and in the card's. */
  bind(el: HTMLElement | null): void { this.el = el; if (el) this.measure(); }
  measure(): { pill: number; card: { width: number; height: number } | null } | null {
    const el = this.el; if (!el) return null;
    const pill = el.querySelector<HTMLElement>('.isl-face:not([data-leaving]) .isl-pill'), card = el.querySelector<HTMLElement>('.isl-face:not([data-leaving]) .isl-card'); if (!pill) return null;
    for (const { el: part } of this.marks) { part.style.transform = ''; part.style.width = ''; part.style.removeProperty('--isl-cut'); }
    const boxOf = (node: Element, face: DOMRect): Part => { const r = node.getBoundingClientRect(); return { left: r.left - face.left, top: r.top - face.top, width: r.width, height: r.height }; };
    delete el.dataset.fit;
    const p0 = pill.getBoundingClientRect(), c0 = card?.getBoundingClientRect(), find = (face: HTMLElement, name: string) => face.querySelector<HTMLElement>(name === 'name' ? '.np-text.np-in,[data-isl="name"]' : name === 'lead' ? '.np-art,[data-isl="lead"]' : '.np-right,[data-isl="end"]');
    const rtl = this.rtl = this.style(el).direction === 'rtl', near = rtl ? 'right' : 'left', far = rtl ? 'left' : 'right';
    this.marks = [];
    for (const name of card?.querySelectorAll<HTMLElement>('.isl-name') ?? []) name.toggleAttribute('data-long', name.scrollWidth > name.clientWidth + 1);
    if (card && c0) {
      this.cardSize = { width: c0.width, height: c0.height };
      for (const kind of ['lead', 'name', 'end'] as const) {
        const there = find(card, kind); if (!there) continue;
        const own = pill.querySelector<HTMLElement>(`[data-isl="${kind}"]`), here = own?.offsetWidth ? own : null /* around the notch the pill has no room for the name: it comes as a row does */, at = boxOf(there, c0), from = here ? boxOf(here, p0) : undefined;
        if (kind === 'name') { const line = Number.parseFloat(this.style(there.querySelector('.np-title') ?? there).lineHeight) || 16; at.height = Math.min(at.height, line); }
        const size = !from ? 1 : kind === 'lead' ? from.height / at.height : kind === 'name' ? (Number.parseFloat(this.style(here!).fontSize) || 13) / (Number.parseFloat(this.style(there.querySelector('.np-title') ?? there).fontSize) || 13) : (this.fontOf(here!) / this.fontOf(there)) || 1;
        this.marks.push({ el: there, kind, ...(from ? { pill: from } : {}), card: at, size, anchor: kind === 'end' ? far : near, clear: 0 });
      }
      for (const row of card.querySelectorAll<HTMLElement>('.np-artist,.np-more,[data-isl="row"]')) {
        const tie = row.matches('.np-more,.isl-rows') ? 'bottom' : row.matches('.isl-side') ? 'far' : 'name';
        this.marks.push({ el: row, kind: 'row', card: boxOf(row, c0), size: 1, anchor: near, tie, clear: 0 });
      }
      this.clear({ width: p0.width, height: p0.height }, c0);
    }
    this.draw();
    return { pill: Math.ceil(p0.width), card: card && c0 ? { width: c0.width, height: Math.ceil(c0.height) } : null };
  }
  /** From when each row can be seen: worked out once per content, from the ink of the words (a box is wider than what is written in it) on the way everything takes. */
  private clear(from: { width: number; height: number }, card: DOMRect): void {
    const size = (p: number) => ({ width: mix(from.width, card.width, p), height: mix(from.height, card.height, p) }), name = this.marks.find(mark => mark.kind === 'name');
    const inkOf = (mark: Mark): Part => {
      const range = mark.el.ownerDocument.createRange(), of = mark.el.matches('.np-more') ? [mark.el.firstElementChild!, mark.el.lastElementChild!] : mark.kind === 'name' ? [mark.el.querySelector('.np-title') ?? mark.el] : [mark.el]; if (mark.kind === 'lead' || !of[0]) return mark.card;
      range.setStartBefore(of[0]); range.setEndAfter(of[of.length - 1]); if (of.length === 1) range.selectNodeContents(of[0]);
      const r = range.getBoundingClientRect(); if (!r.width || !r.height) return mark.card;
      const left = Math.max(r.left - card.left, mark.card.left), right = Math.min(r.right - card.left, mark.card.left + mark.card.width), top = Math.max(r.top - card.top, mark.card.top), bottom = Math.min(r.bottom - card.top, mark.card.top + mark.card.height);
      return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : mark.card;
    };
    const ways = this.marks.map(mark => {
      const ink = inkOf(mark), lead = name && mark.tie === 'name' && !name.el.contains(mark.el) ? name : mark.pill ? mark : name && name.el.contains(mark.el) ? name : null;
      return (p: number): Box => {
        const all = size(p);
        if (mark.tie === 'bottom') return { x: 0, y: ink.top + all.height - card.height, width: all.width, height: ink.height };
        if (mark.tie === 'far') return { x: ink.left + (this.rtl ? 0 : all.width - card.width), y: ink.top, width: ink.width, height: ink.height };
        const at = lead?.pill ? partAt(lead.pill, lead.card, lead.size, p, lead.anchor) : { x: 0, y: 0, scale: 1 }, scale = mark === lead ? at.scale : 1, base = mark === lead ? mark.card : ink;
        return { x: base.left + at.x + (ink.left - base.left) * scale, y: base.top + at.y + (ink.top - base.top) * scale, width: ink.width * scale, height: ink.height * scale };
      };
    });
    this.marks.forEach((mark, k) => { if (!mark.pill) mark.clear = clearFrom(ways[k], ways.filter((_, other) => other !== k && !(name && mark.tie === 'name' && this.marks[other] === name)), size); });
  }
  private style(node: Element): CSSStyleDeclaration { return (node.ownerDocument.defaultView ?? window).getComputedStyle(node); }
  private fontOf(node: Element): number { const at = node.querySelector('.isl-time') ?? node; return at.querySelector('canvas,svg') ? 1 : Number.parseFloat(this.style(at).fontSize) || 12; }

  /** New places (another content, another window size). While it is on screen the shape goes over to them on the same spring; `now`: at once (a drag, a window that is resized). */
  setPlaces(places: Places, now = false): void {
    const was = this.places; if (was && same(was.pill, places.pill) && same(was.card, places.card) && same(was.line, places.line)) return;
    const from = this.shape(), aimed = this.shapeNow(); this.places = places;
    const moved = was && this.shown && !now && glideSpec(motionSpeed()) && from ? this.shapeNow(places) : null;
    // what it is on its way to has not moved (only the pill under an open card has): it carries on, with the speed it has
    if (!(this.blend && moved && aimed && same(aimed, moved))) this.blend = moved && from && !same(from, moved) ? { from, q: restingAt(0) } : now ? null : this.blend;
    if (now && this.rect && was) { const dx = places.pill.x - was.pill.x; this.rect = { ...this.rect, x: this.rect.x + dx }; if (!holds(this.rect, this.need())) this.rect = this.need(); this.hooks.place(this.rect); this.draw(); return; }
    if (this.shown) void this.room().then(() => this.start());
  }
  /** To the pill, the card or the edge. `ghost`: it comes from nothing, or leaves for good. */
  go(to: Rest, ghost = false): void {
    if (!this.places) return;
    if (this.shown && this.goal === to && this.ghost === ghost) return;
    const first = !this.shown; this.goal = to; this.ghost = ghost || first && to === 0 && this.p === -1; this.shown = true;
    const run = ++this.run;
    // out of the bar: the page draws the pill exactly where the bar's own is, then the bar's own steps aside, then it sets off (so there are never two, nor none)
    const hand = async () => { await this.room(); if (first && this.lend && run === this.run) { this.draw(); await this.paint(); this.hooks.drawn(); await this.paint(); } };
    void hand().then(() => {
      if (run !== this.run) return;
      if (glideSpec(motionSpeed()) && (this.p !== to || this.glide.v)) this.flying = true; else { this.glide = restingAt(to); this.flying = false; }
      this.start();
    });
  }
  /** It stands at once where the bar's own pill is, before it opens out of it. */
  private lend = false;
  private paint(): Promise<void> { return new Promise(done => { const win = this.hooks.win(), late = window.setTimeout(done, 60); win?.requestAnimationFrame(() => { window.clearTimeout(late); done(); }); }); }
  stand(p: Rest): void { this.lend = true; this.glide = restingAt(p); this.goal = p; this.flying = false; this.ghost = false; }
  gone(): void { cancelAnimationFrame(this.frame); this.hooks.win()?.cancelAnimationFrame(this.frame); this.frame = 0; this.shown = false; this.flying = false; this.blend = null; this.asked = null; this.rect = null; this.glide = restingAt(-1); this.goal = -1; this.ghost = true; this.lend = false; this.run++; }

  private shapeNow(places = this.places): Shape | null { return places ? shapeAt(places, this.p) : null; }
  private shape(): Shape | null {
    const aim = this.shapeNow(); if (!aim || !this.blend) return aim;
    const q = this.blend.q.p, from = this.blend.from;
    return { x: mix(from.x, aim.x, q), y: mix(from.y, aim.y, q), width: mix(from.width, aim.width, q), height: mix(from.height, aim.height, q), radius: mix(from.radius, aim.radius, q) };
  }
  /** Everywhere the shape can be until it next stands. */
  private fitted(...boxes: Box[]): Box { const all = around(...boxes); return this.places?.notch ? { ...all, x: all.x - EAR, width: all.width + EAR * 2 } : all; }
  private need(): Box {
    const { line, pill, card } = this.places!, boxes: Box[] = [], from = Math.min(this.p, this.goal), to = Math.max(this.p, this.goal);
    if (from < 0) boxes.push(line); if (from <= 0 && to >= 0) boxes.push(pill); if (to > 0) boxes.push(card); if (from > 0) boxes.push(pill);
    const now = this.blend ? this.shape() : null; if (now) boxes.push(now);
    return this.fitted(...boxes);
  }
  private room(): Promise<void> {
    const need = this.need();
    if (this.rect && holds(this.rect, need)) return Promise.resolve();
    return this.ask(this.rect && this.moving ? around(this.rect, need) : need);
  }
  /** The view takes a new place: what is drawn moves over by the same amount in the frame the page has its new size. */
  private ask(rect: Box): Promise<void> {
    if (this.asked && same(this.asked.rect, rect)) return new Promise(done => this.asked!.done.push(done));
    const before = this.rect, waiting = this.asked?.done ?? [], win = this.hooks.win();
    return new Promise(done => {
      const mine = this.asked = { rect, done: [...waiting, done] };
      const land = () => { if (this.asked !== mine) return; win?.removeEventListener('resize', land); window.clearTimeout(this.waits); this.asked = null; this.rect = rect; this.draw(); mine.done.forEach(go => go()); };
      window.clearTimeout(this.waits);
      if (win && (!before || before.width !== rect.width || before.height !== rect.height) && (win.innerWidth !== rect.width || win.innerHeight !== rect.height)) { win.addEventListener('resize', land); this.waits = window.setTimeout(land, RESIZE_WAIT); this.hooks.place(rect); }
      else { this.hooks.place(rect); land(); }
    });
  }
  private start(): void { if (this.frame) return; const win = this.hooks.win(); if (!win) return; this.last = 0; this.draw(); this.frame = win.requestAnimationFrame(this.tick); }
  private tick = (at: number): void => {
    this.frame = 0; const pace = motionSpeed(), dt = this.last ? (at - this.last) / 1000 : 0; this.last = at;
    if (this.flying) { const spec = glideSpec(pace, Math.abs(this.goal) < Math.abs(this.p) || this.goal * this.p < 0); if (!spec) this.glide = restingAt(this.goal); if (!spec || glideStep(this.glide, this.goal, spec, dt)) this.flying = false; }
    if (this.blend) { const spec = glideSpec(pace); if (!spec || glideStep(this.blend.q, 1, spec, dt)) this.blend = null; }
    this.draw();
    if (this.flying || this.blend) { this.frame = this.hooks.win()?.requestAnimationFrame(this.tick) ?? 0; return; }
    if (this.asked || this.p !== this.goal) return;
    if (this.p === -1 && this.ghost) { this.gone(); this.hooks.place(null); this.hooks.rest('gone'); return; }
    this.ghost = false; this.draw();
    // what it does not stand on is given back, so a click there is the page's
    const need = this.fitted(this.p < 0 ? this.places!.line : this.p > 0 ? this.places!.card : this.places!.pill);
    if (!same(this.rect, need)) void this.ask(need);
    this.hooks.rest(this.p as Rest);
  };

  private draw(): void {
    const el = this.el, shape = this.shape(), rect = this.rect; if (!el || !shape || !rect) return;
    if (this.p > 0 && this.marks.some(mark => !mark.el.isConnected)) { this.measure(); return; }   // the card drew a part anew (a new track): the parts are looked up again, and measure() draws
    const dots = this.hooks.win()?.devicePixelRatio || 1, whole = (n: number) => Math.round(n * dots) / dots, snap = (n: number) => `${whole(n)}px`, left = whole(shape.x - rect.x), right = whole(shape.x - rect.x + shape.width);   // on whole screen pixels: an edge between two of them leaves a trace behind a shape that shrinks
    const p = this.p, style = el.style, looks = looksAt(p, 0), px = (n: number) => `${Math.round(n * 100) / 100}px`, n3 = (n: number) => String(Math.round(n * 1000) / 1000);
    style.transform = `translate(${left}px,${snap(shape.y - rect.y)})`; style.width = `${right - left}px`; style.height = snap(shape.height); style.borderRadius = this.places!.notch ? `0 0 ${px(shape.radius)} ${px(shape.radius)}` : px(shape.radius);
    if (this.places!.notch) { const holder = el.parentElement!.style; holder.setProperty('--isl-l', `${left}px`); holder.setProperty('--isl-r', `${right}px`); }
    el.dataset.at = this.flying || this.blend ? 'move' : p < 0 ? 'edge' : p > 0 ? 'card' : 'pill';
    if (p > 0) el.dataset.card = ''; else delete el.dataset.card;
    if (p > .95) el.dataset.out = ''; else delete el.dataset.out;
    style.setProperty('--isl-face', n3(looks.face)); style.setProperty('--isl-face-blur', px(looks.faceBlur)); style.setProperty('--isl-line', n3(this.places!.notch ? 0 : looks.line)); style.setProperty('--isl-plate', n3(this.places!.notch ? 1 : ramp(shape.height - this.places!.pill.height, 0, 4)));   // solid as soon as it reaches out of the bar
    style.setProperty('--isl-open', n3(Math.max(0, p))); style.setProperty('--isl-badge', n3(ramp(p, .5, .95)));
    style.setProperty('--isl-glow', n3(p < 0 ? looks.glow * looks.face : looks.glow)); style.setProperty('--isl-gx', n3(shape.width / 300)); style.setProperty('--isl-gy', n3(mix(.42, 1, Math.min(1, Math.max(0, p)))));
    style.setProperty('--isl-more', n3(1 - ramp(p, 0, .045))); style.setProperty('--isl-dots', n3(ramp(p, .9, 1))); style.opacity = this.ghost && p < 0 && !this.places!.notch ? n3(ramp(1 + p, .04, .5)) : '';
    // out of the line, and while one thing's pill turns into another's, its parts keep to both of its edges: nothing of it lies outside at any moment
    if (p < 0 || p === 0 && this.blend) { el.dataset.fit = ''; style.setProperty('--isl-fit', snap(shape.width)); style.setProperty('--isl-words', n3(looks.words)); } else if (el.dataset.fit !== undefined) { delete el.dataset.fit; style.removeProperty('--isl-fit'); }
    if (p <= 0) return;
    const still = p === 1 && !this.flying && !this.blend, rtl = this.rtl, pillAt = this.places!.pill, end = this.marks.find(mark => mark.kind === 'end'), endAt = end?.pill ? partAt(end.pill, end.card, end.size, p, end.anchor) : null;
    // what is held at the shape's right edge keeps to it, so a shape that is wider or narrower than its rest never leaves it behind; `short`, `low`: how far the edges still are from where the card has them
    const spare = this.cardSize.width ? shape.width - mix(pillAt.width, this.cardSize.width, p) : 0, short = this.cardSize.width - shape.width, low = this.cardSize.height - shape.height;
    let names = '';   // where the name is on its way: the line under it goes with it
    for (const mark of this.marks) {
      const s = mark.el.style;
      if (still) { s.transform = ''; s.opacity = ''; s.filter = ''; s.width = ''; s.removeProperty('--isl-cut'); s.removeProperty('--isl-art-r'); continue; }
      if (mark.pill) {
        const at = mark === end && endAt ? endAt : partAt(mark.pill, mark.card, mark.size, p, mark.anchor), x = at.x + (mark.anchor === 'right' ? spare : 0);
        s.transform = `translate(${px(x)},${px(at.y)}) scale(${n3(at.scale)})`; s.opacity = ''; s.filter = '';
        if (mark.kind === 'lead') s.setProperty('--isl-art-r', px(mix(5, 6, Math.min(1, p)) / at.scale));
        if (mark.kind !== 'name') continue;
        names = `translate(${px(x)},${px(at.y)})`;
        // the name ends, softly, where the end stands on its way
        const left = mark.card.left + x, right = left + mark.card.width * at.scale, stop = end && endAt ? end.card.left + endAt.x + (end.anchor === 'right' ? spare : 0) + (rtl ? end.card.width * endAt.scale + 1 : -1) : rtl ? 10 : shape.width - 10;
        s.setProperty('--isl-cut', px(Math.max(0, rtl ? right - stop : stop - left) / at.scale));
      } else {
        const { rows, rowsBlur } = looksAt(p, mark.clear); s.opacity = n3(rows); s.filter = rowsBlur > .05 && rows > 0 ? `blur(${px(rowsBlur)})` : '';
        if (mark.tie === 'bottom') { s.width = px(shape.width); s.transform = `translate(${rtl ? px(-short) : 0},${px(-low)})`; }
        else s.transform = mark.tie === 'far' ? rtl ? '' : `translate(${px(-short)},0)` : mark.el.classList.contains('isl-sub') ? names : '';
      }
    }
  }
}
