'use strict';
// Privacy mode (15.1), the part that runs inside a web page, in Acira's own isolated world. Nothing of it reaches a page while the mode is off: main hands this file's functions over
// as text only when it is on (privacy-mode.cjs, privacy-preload.cjs).
// HOW IT HIDES. A detail is a range in the CSS Custom Highlight API: its letters are painted fully transparent and a soft bar lies in their place. No element is added, no
// text and no attribute is changed, so a site cannot break and a copy still copies the real text.
// NOTHING IN THE PICTURE COMES FROM THE LETTERS. A soft shadow of the letters themselves can be read back: whoever draws all ten digits just as soft and keeps what looks most like the
// picture got 20 of 36 digits right (29 Dec, qa/privacy-mode/steps-guess.cjs). So the bar is the shadow of something else: a thick line under the text, itself transparent and FAR below
// the page, whose shadow falls back up onto it. The letters' own shadow falls just as FAR above the page, where nobody can look. The bar depends on the width of the whole
// detail alone, which the text beside it shows anyway: the same digits in another order give the same picture, dot for dot (steps-guess.cjs).
// The price: to the engine such a text reaches from far above the page to far below it, so one that comes, goes or changes has the whole page painted again (a frame of 200 ms on a page of
// 3,000 lines, 29 Dec). So only a page with up to FEW details has bars of this kind. On any other the bar is made of lines through the middle of the text, one on the other (stackOf), which cost
// next to nothing: the same bar, with ends that are a little less soft.
// Measured on Electron 45 (29 Dec):
//   - only an AUTHOR sheet (webFrame.insertCSS without cssOrigin) can recolor a highlight; of a user sheet only the shadow is painted, over letters as sharp as before
//   - -webkit-text-fill-color does not count in a highlight, `color` does, and it wins over the page's own fill color
//   - currentColor means "transparent" there, so the shadow needs the text's color written out: one rule for each color and size on the page, made when it is first needed
//   - a script's animation cannot reach a property with -webkit- in its name, and says nothing about it: `color` hides there, -webkit-text-fill-color does not
//   - the rules stand on :root and are inherited: 64 of them cost the page as much as one, while `*::highlight` costs every element for every rule
// What a highlight cannot do is done to the element itself, with a paused animation (it leaves no trace in the page's markup): form fields, SVG text, text painted with a gradient,
// and text with a shadow of its own (which would be drawn sharp).
// WHEN. New text is read inside the MutationObserver callback, which runs before the next frame is drawn, so nothing is readable for even one frame.
// MANY. Chromium checks every range of every highlight again at each change of the page (about 5 us each, 29 Dec), so thousands of them would slow a busy page down. From CROWD details on,
// only the text near the view has ranges; an element further away hides ALL its text with one paused animation, which costs nothing while it stands. If anything comes into view before
// its turn, more is hidden than needed for a moment, never less.
// Self-contained functions: they are turned into text.

/** Runs in the isolated world. link = {css(text, user) -> key, uncss(key), send(message), shield(id, onRoot, onField)}. Returns {set(settings | null), safe()}. */
function privacyPage(createFinder, link) {
  const D = document, W = window, HTML = 'http://www.w3.org/1999/xhtml';
  const ID = 'h' + Array.from(crypto.getRandomValues(new Uint32Array(3)), n => n.toString(36)).join('');
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'title', 'textarea', 'option', 'optgroup', 'select', 'head', 'meta', 'link']);
  const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'nobr', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr', 'big', 'tspan', 'textpath']);
  const TYPES = new Set(['text', 'email', 'tel', 'search', 'url', 'number', '']);
  const STEPS = 10, FEW = 80, CROWD = 300, NEAR = 700;
  let cfg = null, finder = null, observer = null, serial = 0, selectionFixed = '', shielded = false, listening = false;
  let texts = new Map(), blurs = new Set(), hosts = new Map(), fields = new Map(), looks = new Map(), marks = new Map(), seenRoots = new WeakSet(), longTexts = new WeakMap(), watched = new WeakSet();
  let shown = new Set(), safe = new Set();
  const ends = [];

  // ---------------------------------------------------------------------------------------------------------------------- the look of a blur
  const px = n => Math.round(n * 100) / 100 + 'px';
  const FAR = 2097152;   // farther than any page is tall, and still exact to half a dot
  const LINE = .72, UP = .63, SOFT = .58, STRONG = .82;   // the line's thickness, and its shadow: how far up it falls, softness, strength; all in parts of the letter size
  // A highlight is cut off sharply where its text ends. So the letter before and the letter after a detail (a space mostly) carry a soft end each, over letters that stay as they are.
  const LAST = 3;   // the last step of the opening that still has a bar
  const barAt = open => Math.max(0, 1 - open * 3), mix = (color, share) => (share >= 1 ? color : 'color-mix(in srgb,' + color + ' ' + Math.round(share * 1000) / 10 + '%,transparent)');
  /** How a text of this color and size is painted, `open` from 0 (hidden: only the bar) to 1 (as it is). In between the letters come out of the bar, soft at first. `down`: text that runs from top to bottom. */
  function paint(color, size, open, down, aside = 0, near = false) {
    const tint = share => mix(color, share), bar = near ? 0 : barAt(open), own = Math.min(1, open * 3 + (near ? .5 : 0)) * (1 - open), list = [];
    if (bar) list.push(...fall(color, size, bar, down, aside));
    if (own) { const c = tint(own), wide = size * (.55 - .47 * open), side = size * .3 * (1 - open); list.push(`0 0 ${px(wide)} ${c}`, `${px(side)} 0 ${px(wide * .92)} ${c}`, `${px(-side)} 0 ${px(wide * .92)} ${c}`); }
    return {color: open <= 0 ? 'transparent' : tint(open), shadow: list.join(',') || 'none', line: bar ? 'underline' : 'none', thick: px(LINE * size)};
  }
  /** The shadow of the line, back on the text it belongs to. One is enough: every further one costs as much again. */
  const fall = (color, size, bar, down, along = 0) => (down ? [FAR, -FAR] : [-FAR]).map(far => `${down ? px(far) + ' ' + px(along) : px(along) + ' ' + px(far - UP * size)} ${px(SOFT * size)} ${mix(color, STRONG * bar)}`);
  // The same soft bar without any shadow, for pages with many details: lines through the middle of the text, one on the other, each a little thicker and fainter. The browser draws them in
  // whole points, so they differ by two at least, and there are about twelve. Their strengths add up to those of the shadow, from its middle out.
  function stackOf(size) {
    const spread = SOFT / 2, erf = x => { const t = 1 / (1 + .3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-x * x); return x < 0 ? -y : y; };
    const at = thick => { const y = thick / 2 / size; return STRONG / 2 * (erf((y + LINE / 2) / spread / Math.SQRT2) - erf((y - LINE / 2) / spread / Math.SQRT2)); };
    const least = Math.max(2, Math.round(size * .14)), most = Math.round(size * 1.66), by = Math.max(2, 2 * Math.round((most - least) / 24)), lines = [];
    let below = 0; for (let thick = most; thick >= least; thick -= by) { const all = at(thick - by / 2); lines.push([thick, 1 - (1 - all) / (1 - below)]); below = all; }
    return lines;
  }
  const stackSizes = new Map(), stackSize = size => { if (!stackSizes.has(size)) stackSizes.set(size, stackOf(size).length); return stackSizes.get(size); };
  const stack = (name, {color, size, lines}) => '@media screen{' + lines.map(([thick, strong], i) => `:root::highlight(${name}${i}){color:transparent;-webkit-text-stroke-color:transparent;text-shadow:none;text-decoration:line-through solid ${mix(color, strong)};text-decoration-thickness:${thick}px}`).join('')
    + FAINT.map(([thick, strong], i) => `:root::highlight(${name}e${i}){text-decoration:line-through solid ${mix(color, strong)};text-decoration-thickness:${Math.max(1, Math.round(thick * size))}px}`).join('') + '}';
  const FAINT = [[1.05, .08], [.75, .1], [.42, .12], [.8, .2]];   // over the letter before and after it, so that the bar does not end like a brick: the first three, or the last alone from CROWD details on
  function rule(name, {color, size, down}, open, near) {
    const p = paint(color, size, open, down, 0, near), bar = near ? 0 : barAt(open);
    const end = (side, way) => `:root::highlight(${name}${side}){text-decoration:underline solid transparent;text-decoration-thickness:${p.thick};text-underline-offset:${FAR}px;text-shadow:${fall(color, size, bar, down, way * .08 * size).join(',')}}`;
    return `@media screen{:root::highlight(${name}){color:${p.color};-webkit-text-stroke-color:transparent;text-decoration:${p.line} solid transparent;text-decoration-thickness:${p.thick};text-underline-offset:${FAR}px;text-shadow:${p.shadow}}${bar ? end('a', 1) + end('b', -1) : ''}}`;
  }
  const NONE = 'color(srgb 0 0 0 / 0)';
  /** The same for a whole element, as a step of its animation. Borders that take the text's color keep it (`pins`). The see-through color is written in a way of its own: the agent leaves out
   * text that a page has made invisible for people (rgba(..., 0)), and what is hidden here it goes on reading (invisible-nodes.ts). `aside`: the text itself is out of the way, this far. */
  function frame({color, size, down, pins, aside = 0, clipped = false}, open) {
    const near = many && !aside && !clipped,   // what a field draws outside itself is cut off, so the far shadow makes nothing taller there
      p = paint(color, size, open, down, aside, near);
    if (near && open <= 0) return {...pins, color: NONE, textDecorationLine: 'line-through', textDecorationStyle: 'solid', textDecorationColor: mix(color, .42), textDecorationThickness: Math.round(size * 1.05) + 'px', textShadow: 'none'};   // an element can have one line only
    return {...pins, color: open <= 0 ? NONE : p.color, textDecorationLine: p.line, textDecorationStyle: 'solid', textDecorationColor: 'transparent', textDecorationThickness: p.thick, textUnderlineOffset: FAR + 'px', textShadow: p.shadow};
  }
  /** The borders of an element that have the color of its text. */
  const pinsOf = style => Object.fromEntries(['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor'].filter(name => style[name] === style.color).map(name => [name, style.color]));
  /** The highlight a text of this color and size goes into at a step of its opening; `side`: the soft end over the letter before (a) or after it (b). */
  function markFor(look, step, side = '') {
    const {color, size, down} = look, key = color + '|' + size + (down ? '|down' : '');
    let kind = marks.get(key);
    if (!kind) {
      if (marks.size >= 60 && color !== '#8a8a8e') return markFor({color: '#8a8a8e', size, down}, step, side);   // a page of sixty colors: the rest gets a neutral one
      kind = {color, size, down, sets: new Map(), name: ID + '-' + (serial++).toString(36)};
      marks.set(key, kind);
      kind.stacked = many;   // both at once: every new rule has the styles of the whole page worked out again
      link.css(rule(kind.name + '-0', kind, 0) + (many ? stack(kind.name + '-0m', {...kind, lines: stackOf(size)}) : ''));
    }
    if (step > 0 && !side && !kind.steps) { kind.steps = true; let css = ''; for (let i = 1; i < STEPS; i++) css += rule(kind.name + '-' + i, kind, i / STEPS); link.css(css); }
    if (side === 'n' && !kind.near) { kind.near = true; let css = ''; for (let i = 1; i < STEPS; i++) css += rule(kind.name + '-' + i + 'n', kind, i / STEPS, true); link.css(css); }
    if (side[0] === 'm' && !kind.stacked) { kind.stacked = true; link.css(stack(kind.name + '-0m', {...kind, lines: stackOf(kind.size)})); }
    let set = kind.sets.get(step + side);
    if (!set) { kind.sets.set(step + side, set = new Highlight()); set.priority = /^(?:a|b|me)/.test(side) ? 2147483645 : 2147483647; CSS.highlights.set(kind.name + '-' + step + side, set); }
    return set;
  }
  /** Thousands of details in one picture of the full page: an even tint instead of the bars, which would be too much for the graphics memory. */
  function flatFor({color}) {
    let set = flats.get(color);
    if (!set) { const name = ID + '-f' + (serial++).toString(36); link.css(`@media screen{:root::highlight(${name}){color:transparent;-webkit-text-stroke-color:transparent;text-shadow:none;background-color:${mix(color, .32)}}}`); flats.set(color, set = new Highlight()); set.priority = 2147483647; CSS.highlights.set(name, set); set.name = name; }
    return set;
  }
  const flats = new Map(), FULL = 1200;
  const clear = color => /^(?:transparent|rgba\(.*,\s*0\)|.*\/\s*0\))$/.test(color);
  /** The color for text that is painted with a picture or a gradient: the first one named there. */
  const colorIn = element => { const style = getComputedStyle(element), found = style.backgroundImage.match(/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)/); return found && !clear(found[0]) ? found[0] : clear(style.backgroundColor) ? '#8a8a8e' : style.backgroundColor; };
  const SIZES = [8, 10, 11, 12, 13, 14, 15, 16, 18, 20, 23, 27, 32, 38, 46, 56, 70, 90, 120, 180];
  /** How an element's text can be hidden. Read once for each element of one pass. */
  function lookOf(element) {
    let look = looks.get(element);
    if (look) return look;
    if (element.namespaceURI !== HTML) { const text = element.closest('text') || element, style = getComputedStyle(element); look = {blur: text, color: clear(style.fill) || style.fill === 'none' ? '#8a8a8e' : style.fill, size: parseFloat(style.fontSize) || 16}; }
    else {
      const style = getComputedStyle(element), fill = style.webkitTextFillColor || style.color;
      let clipped = style.webkitBackgroundClip === 'text' ? element : null;
      let color = fill;
      if (away.size && clear(fill)) for (let up = element; up; up = up.parentElement) if (away.has(up)) { color = away.get(up).color; break; }
      if (!clipped && clear(color)) for (let up = element.parentElement, i = 0; up && i < 6; up = up.parentElement, i++) if (getComputedStyle(up).webkitBackgroundClip === 'text') { clipped = up; break; }
      const size = parseFloat(style.fontSize) || 16;
      look = clipped ? {blur: clipped, color: colorIn(clipped), size} : {color, size: SIZES.reduce((best, s) => (Math.abs(s - size) < Math.abs(best - size) ? s : best)), down: style.writingMode !== 'horizontal-tb', back: style.direction === 'rtl', bare: style.textShadow !== 'none' ? element : null, loud: fill !== style.color || style.textShadow !== 'none'};
      if (!selectionFixed) {   // a site's own color for selected text would bring the letters back, `!important` or not: only a user sheet always wins over a page. The site's background stays, and where it has none the usual one is used
        const chosen = getComputedStyle(element, '::selection');
        if (chosen.color !== style.color || chosen.webkitTextFillColor !== style.webkitTextFillColor) { selectionFixed = link.css('@media screen{*::selection{background-color:Highlight;color:currentColor!important;-webkit-text-fill-color:currentColor!important}}', true); }
      }
    }
    looks.set(element, look);
    return look;
  }

  // An element's own animation, for what a highlight cannot reach. Paused, so it holds from the first frame on and nothing runs.
  const held = new Map();   // element (or a key of its own for its ::before or ::after) -> {anim, users, kind, frames(open), step}
  function hold(element, kind, frames, owner = element, pseudoElement = null) {
    let item = held.get(element);
    if (item && item.kind !== kind) { item.anim.cancel(); held.delete(element); item = null; }
    if (!item) {
      const shut = frames(0), anim = owner.animate([shut, shut], {duration: 1000, fill: 'both', pseudoElement});
      anim.id = ID; anim.pause(); anim.currentTime = 0;
      held.set(element, item = {anim, users: 0, kind, frames, step: 0});
    }
    item.users++;
    return item;
  }
  function letGo(element) { const item = held.get(element); if (item && --item.users <= 0) { item.anim.cancel(); held.delete(element); } }
  /** A page can insist on its own colors (`!important` wins over an animation). Then what an animation cannot hide goes out of sight as a whole, until somebody points at it. */
  function doubt(element, kind, hidden) {
    const item = held.get(element);
    if (item.sure || hidden(getComputedStyle(element))) { item.sure = true; return; }
    item.sure = true; item.frames = open => (open > 0 ? {} : {opacity: 0}); item.step = -1; turn(item, 0);
  }
  function turn(item, step) { if (item.step === step) return; item.step = step; const now = item.frames(step / STEPS); item.anim.effect.setKeyframes([now, now]); }
  /** Text a highlight cannot paint: the gradient behind it goes and the bar comes; when it opens, it comes back out of a blur. */
  const wholeFrames = look => open => (open > 0 ? {filter: `blur(${px(look.size * .34 * (1 - open))})`} : look.blur.namespaceURI === HTML ? {...frame(look, 0), backgroundImage: 'none', backgroundColor: 'transparent'} : drawing(look));
  /** SVG text has neither lines nor shadows. Its outline is made so thick that the letters run into one bar, as a row of round dots (a line of this thickness has holes inside a small round, which tell the digits apart), and a mask makes the bar soft. */
  function drawing({color, size}) {
    const em = n => px(n * size);
    return {fill: color, stroke: color, strokeWidth: em(2.4), strokeLinecap: 'round', strokeDasharray: `0px ${em(.15)}`, strokeDashoffset: '0px', strokeOpacity: 1, fillOpacity: 1, maskOrigin: 'fill-box', maskClip: 'no-clip', maskRepeat: 'no-repeat', maskComposite: 'intersect',
      maskImage: `linear-gradient(90deg,transparent ${em(.16)},#000 ${em(.5)},#000 calc(100% - ${em(.5)}),transparent calc(100% - ${em(.16)})),linear-gradient(transparent 14%,rgb(0 0 0 / .4) 34%,rgb(0 0 0 / .8) 48%,rgb(0 0 0 / .8) 60%,rgb(0 0 0 / .4) 74%,transparent 94%)`};
  }

  // ------------------------------------------------------------------------------------------------------------------------ putting it on
  let expect = false, many = false;   // more than FEW details on this page: bars of lines instead of a far shadow. expect: the same, from a rough count of a page that is not read yet
  const mainMark = (look, step) => markFor(look, step, many ? (step ? 'n' : 'm0') : '');
  const unmark = part => { if (part.marks) { for (const [set, range] of part.marks) set.delete(range); part.marks = null; } };
  /** The letter before a detail and the one after it, which carry its soft ends. */
  function endsOf({node, s, e}, look) {
    const ends = [];
    for (const [side, before] of [[look.back ? 'b' : 'a', true], [look.back ? 'a' : 'b', false]]) {
      let from = node, i = before ? s - 1 : e;
      if (i < 0 || i >= node.data.length) { from = beside(node, !before); if (!from?.data || !(before ? glued(from, node, true) : glued(node, from, true))) continue; i = before ? from.data.length - 1 : 0; }
      if ([...(texts.get(from) || [])].some(other => other.parts.some(p => p.node === from && p.s <= i && p.e > i))) continue;   // another detail begins right there
      const c = from.data.charCodeAt(i); if (c >= 32 && (c < 0xd800 || c > 0xdfff)) ends.push([side, new StaticRange({startContainer: from, startOffset: i, endContainer: from, endOffset: i + 1})]);
    }
    return ends;
  }
  function place(part, step) {
    unmark(part);
    if (step >= STEPS) { if (part.item) { letGo(part.item); part.item = null; } if (part.bare) { letGo(part.bare); part.bare = null; } return; }
    if (away.has(part.host) || part.out) return;
    const look = lookOf(part.host);
    if (look.blur) {
      if (part.item !== look.blur) { if (part.item) letGo(part.item); part.item = look.blur; hold(look.blur, 'blur', wholeFrames(look)); if (step < STEPS) doubt(look.blur, 'blur', style => (look.blur.namespaceURI === HTML ? style.backgroundImage === 'none' && clear(style.webkitTextFillColor) : style.maskImage !== 'none' && parseFloat(style.strokeWidth) >= look.size * 2)); }
      turn(held.get(look.blur), step);
      return;
    }
    if (look.bare && !part.bare) { part.bare = look.bare; hold(look.bare, 'bare', () => ({textShadow: 'none'})); doubt(look.bare, 'bare', style => style.textShadow === 'none'); }
    const {node, s, e} = part, flat = whole && step === 0 && blurs.size > FULL, marks = part.marks = [[flat ? flatFor(look) : mainMark(look, step), part.range]];
    if (many && step === 0 && !flat) for (let i = 1; i < stackSize(look.size); i++) marks.push([markFor(look, 0, 'm' + i), part.range]);
    if (many ? step === 0 && !flat : step <= LAST) for (const [side, range] of part.ends || endsOf(part, look)) { if (many) for (const n of blurs.size > CROWD ? [3] : [0, 1, 2]) marks.push([markFor(look, 0, 'me' + n), range]); else marks.push([markFor(look, step, side), range]); }
    part.ends = null;
    for (const [set, range] of marks) set.add(range);
  }
  function show(blur, open) { blur.open = open; const step = Math.min(STEPS, Math.max(0, Math.round(open * STEPS))); if (step === blur.step) return; blur.step = step; if (blur.field) paintField(blur, step); else for (const part of blur.parts) place(part, step); }
  function drop(blur) {
    for (const part of blur.parts) {
      place(part, STEPS);
      const list = texts.get(part.node); if (list) { list.delete(blur); if (!list.size) texts.delete(part.node); }
      const own = hosts.get(part.host); if (own) { own.delete(blur); if (!own.size) { hosts.delete(part.host); crowd?.unobserve(part.host); const veil = away.get(part.host); if (veil) { veil.anim.cancel(); away.delete(part.host); } } }
    }
    blurs.delete(blur); moving.delete(blur); fresh.delete(blur);
    if (over === blur) over = null;
  }
  function put(hit, pieces) {
    const key = hit.k + ':' + hit.v, blur = {k: hit.k, v: hit.v, key, parts: [], open: 0, step: -1, want: 0};
    for (const {node, s, e} of pieces) {
      const host = node.parentElement || node.parentNode?.host;
      if (!host) continue;
      const part = {node, host, range: new StaticRange({startContainer: node, startOffset: s, endContainer: node, endOffset: e}), s, e, marks: null, item: null, bare: null};
      blur.parts.push(part);
      if (!texts.has(node)) texts.set(node, new Set()); texts.get(node).add(blur);
      if (!hosts.has(host)) hosts.set(host, new Set()); hosts.get(host).add(blur);
      if (!watched.has(host)) { watched.add(host); observer?.observe(host, {attributes: true, attributeFilter: ['class', 'style']}); }
    }
    if (!blur.parts.length) return;
    blurs.add(blur); fresh.add(blur);
    if (!listening) listen();
  }
  const fresh = new Set();   // found in this pass, hidden together at its end (lay): first everything is read, then everything is painted, so the page's styles are worked out once
  function isFar(host) { if (away.has(host) || lookOf(host).blur || lookOf(host).loud || stubborn.has(host)) return false; const box = host.getBoundingClientRect(); return box.bottom < -NEAR || box.top > innerHeight + NEAR || box.right < -NEAR || box.left > innerWidth + NEAR; }
  function lay() {
    if (!fresh.size) return;
    const parts = [...fresh].flatMap(blur => blur.parts), crowded = blurs.size > CROWD && !whole, far = [];
    // A new rule makes the browser work out the styles of the whole page again, and it does so at the next question about any of them: so every question comes first, then all the rules.
    if (crowded) for (const host of new Set(parts.map(part => part.host))) if (isFar(host)) far.push(host);
    const gone = new Set(far), long = node => longRead.has(node) && texts.get(node)?.size > CROWD;
    for (const part of parts) { const look = lookOf(part.host); if (!look.blur && !away.has(part.host) && !gone.has(part.host) && !long(part.node)) part.ends = endsOf(part, look); }
    const need = expect || blurs.size > FEW;
    if (need > many) { many = need; for (const blur of blurs) if (!blur.field && !fresh.has(blur)) for (const part of blur.parts) if (part.marks) place(part, Math.max(0, blur.step)); for (const item of held.values()) { const at = item.step; item.step = -1; turn(item, at); } }
    for (const host of far) sendAway(host);
    checkAway(far);
    // Of a long text with very many details only those near the view get a bar, and fit(), which comes right after this, says which.
    for (const blur of fresh) { const [part] = blur.parts; if (part && blur.parts.length === 1 && long(part.node) && !away.has(part.host) && !lookOf(part.host).blur) part.out = true; }
    for (const blur of fresh) show(blur, 0);
    if (crowded && !crowd) { crowd = new IntersectionObserver(seen, {rootMargin: NEAR + 'px', scrollMargin: NEAR + 'px', delay: 100}); for (const host of hosts.keys()) crowd.observe(host); }
    else if (crowd) for (const part of parts) crowd.observe(part.host);
    fresh.clear();
  }

  // ------------------------------------------------------------------------------------------------------------------ far from the view
  let unseen = null;
  const away = new Map(), leaving = new Set(), stubborn = new WeakSet();   // element -> {anim, color}; elements that have left the view's neighborhood and wait for their turn
  let crowd = null, leaveTimer = 0, whole = false;   // whole: a picture of the full page is taken, so nothing counts as far away
  function sendAway(host) {
    const {color} = lookOf(host);
    if (!unseen) { const shut = {color: NONE, textShadow: 'none'}; unseen = new KeyframeEffect(null, [shut, shut], {duration: 1000, fill: 'both'}); }
    const effect = new KeyframeEffect(unseen); effect.target = host;
    const anim = new Animation(effect, null); anim.id = ID; anim.currentTime = 0;   // no timeline: nothing asks for it at a new frame (and a copy of an effect is made five times faster than a new one)
    away.set(host, {anim, color});
    for (const blur of hosts.get(host) || []) for (const part of blur.parts) if (part.host === host) unmark(part);
  }
  /** Is it really gone? A page can insist on the color. Those are taken out again and get their bar, however far they are. */
  function checkAway(list) {
    const left = list.filter(host => away.has(host) && !clear(getComputedStyle(host).webkitTextFillColor));
    for (const host of left) { stubborn.add(host); away.get(host).anim.cancel(); away.delete(host); }
    return left;
  }
  function bringBack(list) {
    for (const host of list) if (away.has(host)) { away.get(host).anim.cancel(); away.delete(host); }
    looks = new Map();
    const parts = list.flatMap(host => [...(hosts.get(host) || [])].flatMap(blur => blur.parts.filter(part => part.host === host).map(part => [part, blur])));
    for (const [part] of parts) lookOf(part.host);
    for (const [part, blur] of parts) place(part, Math.max(0, blur.step));
  }
  function seen(entries) {
    const back = [];
    for (const {target: host, isIntersecting} of entries) {
      if (!hosts.has(host)) continue;
      if (isIntersecting) { leaving.delete(host); if (away.has(host)) back.push(host); } else if (!away.has(host)) leaving.add(host);
    }
    if (back.length) bringBack(back);
    if (leaving.size && !leaveTimer) leaveTimer = setTimeout(leave, 60);
  }
  function leave() {
    leaveTimer = 0; if (whole) return;
    looks = new Map();
    const list = [...leaving].filter(host => hosts.has(host) && !away.has(host) && host.isConnected); leaving.clear();
    for (const host of list) lookOf(host);
    for (const host of list) if (!lookOf(host).blur && !lookOf(host).loud && !stubborn.has(host)) sendAway(host);
    bringBack(checkAway(list));
    looks = new Map();
  }

  // --------------------------------------------------------------------------------------------------------------------- "Always show this"
  // The value is turned into a salted hash here, in the page's own process: only the hash ever leaves it.
  const K = [], sha = text => {
    if (!K.length) { let n = 2; const frac = x => ((x - Math.floor(x)) * 4294967296) | 0; while (K.length < 64) { let prime = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { prime = false; break; } if (prime) K.push(frac(Math.cbrt(n))); n++; } }
    const bytes = new TextEncoder().encode(text), size = ((bytes.length + 8 >> 6) + 1) * 64, data = new DataView(new ArrayBuffer(size));
    bytes.forEach((b, i) => data.setUint8(i, b)); data.setUint8(bytes.length, 128); data.setUint32(size - 4, bytes.length * 8);
    let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const r = (x, n) => x >>> n | x << 32 - n, w = new Int32Array(64);
    for (let at = 0; at < size; at += 64) {
      for (let i = 0; i < 64; i++) w[i] = i < 16 ? data.getInt32(at + i * 4) : (w[i - 16] + (r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ w[i - 15] >>> 3) + w[i - 7] + (r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ w[i - 2] >>> 10)) | 0;
      let [a, b, c, d, e, f, g, j] = h;
      for (let i = 0; i < 64; i++) { const x = (j + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + (e & f ^ ~e & g) + K[i] + w[i]) | 0, y = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + (a & b ^ a & c ^ b & c)) | 0; j = g; g = f; f = e; e = (d + x) | 0; d = c; c = b; b = a; a = (x + y) | 0; }
      h = h.map((v, i) => (v + [a, b, c, d, e, f, g, j][i]) | 0);
    }
    return h.map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
  };
  const isSafe = hit => shown.has(hit.k + ':' + hit.v) || (safe.size > 0 && safe.has(sha(cfg.salt + '\n' + hit.v)));

  // ------------------------------------------------------------------------------------------------------------------------- reading text
  /** The next text in the same line of text (through <b>, <a> and the like), or null at the edge of a block. */
  function beside(node, forward) {
    for (let at = node, i = 0; i < 40; i++) {
      let next = forward ? at.nextSibling : at.previousSibling;
      while (!next) { const up = at.parentNode; if (!up || up.nodeType !== 1 || !INLINE.has(up.localName)) return null; at = up; next = forward ? at.nextSibling : at.previousSibling; }
      at = next;
      while (at.nodeType === 1) { if (!INLINE.has(at.localName)) return null; const child = forward ? at.firstChild : at.lastChild; if (!child) break; at = child; }
      if (at.nodeType === 3) return at;
    }
    return null;
  }
  /** Do two texts that follow each other in the page also stand side by side? A detail is read across them only then. */
  function glued(a, b, tight) {
    const up = (node, other, end) => {
      for (let at = node.parentElement; at && !at.contains(other); at = at.parentElement) {
        const style = getComputedStyle(at);
        if (!/^(?:inline$|contents|ruby)/.test(style.display)) return false;
        if (tight && parseFloat(end ? style.marginInlineEnd : style.marginInlineStart) + parseFloat(end ? style.paddingInlineEnd : style.paddingInlineStart) > 2) return false;
      }
      return true;
    };
    return up(a, b, true) && up(b, a, false);
  }
  const REACH = 1000, EDGE = 256;
  function lineOf(node) {
    const nodes = [node]; let left = 0, right = 0, cutLeft = false, cutRight = false;
    for (let at = node; (at = beside(at, false));) { nodes.unshift(at); left += at.data.length; if (left > REACH) { cutLeft = true; break; } }
    for (let at = node; (at = beside(at, true));) { nodes.push(at); right += at.data.length; if (right > REACH) { cutRight = true; break; } }
    return {nodes, cutLeft, cutRight};
  }
  /** The text just before or after a line, for a label in the cell or paragraph beside it. */
  function around(first, last) {
    const root = first.getRootNode(), read = (from, forward, most) => {
      const walker = D.createTreeWalker(root, 4); walker.currentNode = from;
      let out = '';
      for (let i = 0; i < 24 && out.length < most; i++) {
        const node = forward ? walker.nextNode() : walker.previousNode();
        if (!node) break;
        if (SKIP.has(node.parentNode.localName) || !/\S/.test(node.data)) continue;
        const text = node.data.replace(/\s+/g, ' ');
        out = forward ? out + ' ' + text.slice(0, most) : text.slice(-most) + ' ' + out;
      }
      return out;
    };
    let known = null;
    return () => (known ||= {before: read(first, false, 170), after: read(last, true, 70)});
  }
  const editing = node => { const host = node.parentElement; if (!host?.isContentEditable) return false; const active = host.getRootNode().activeElement; return Boolean(active && active !== D.body && active.contains(node)); };
  const phoneLink = node => { const link = node.parentElement?.closest('a[href]'); return Boolean(link && /^(?:tel|sms|callto):|^https:\/\/wa\.me\//i.test(link.getAttribute('href'))); };

  function read(nodes, from, to, again) {
    const offsets = []; let text = '';
    for (const node of nodes) { offsets.push(text.length); text += node.data; }
    // what stood here before
    for (let i = 0; i < nodes.length; i++) {
      const list = texts.get(nodes[i]); if (!list) continue;
      for (const blur of [...list]) { const at = offsets[i] + blur.parts[0].s; if (nodes.includes(blur.parts[0].node) ? at >= from && at < to : true) drop(blur); }
    }
    if (!finder.maybe(text) && !(cfg.kinds.code && finder.hasCodeWord(text))) return;
    const first = nodes[0], last = nodes[nodes.length - 1];
    const hits = finder.find(text, {around: around(first, last), tel: phoneLink(first)});
    if (!again && cfg.kinds.code && !hits.some(hit => hit.k === 'code') && finder.hasCodeWord(text)) labels(first, last);
    if (!hits.length || editing(first)) return;
    for (const hit of hits) {
      if (hit.s < from || hit.s >= to || isSafe(hit)) continue;
      const pieces = [];
      for (let i = 0; i < nodes.length; i++) { const s = Math.max(hit.s, offsets[i]) - offsets[i], e = Math.min(hit.e, offsets[i] + nodes[i].data.length) - offsets[i]; if (e > s) pieces.push({node: nodes[i], s, e, i}); }
      // a detail in several pieces (<b>jane</b>@example.com): only when they really stand side by side. Else each side is read for itself.
      if (pieces.length > 1 && hit.k !== 'card' && !(hit.k === 'code' && pieces.every(p => p.e - p.s === 1))) {
        const split = pieces.findIndex((p, n) => n > 0 && !glued(pieces[n - 1].node, p.node, !/\s$/.test(pieces[n - 1].node.data) && !/^\s/.test(p.node.data)));
        if (split > 0) { const cut = pieces[split].i; for (const node of nodes) for (const blur of [...(texts.get(node) || [])]) drop(blur); read(nodes.slice(0, cut), 0, Infinity, true); read(nodes.slice(cut), 0, Infinity, true); return; }
      }
      put(hit, pieces);
    }
  }
  /** A line that only says "Your verification code": the number stands in the line after or before it and may have been read before its label came. */
  function labels(first, last) {
    for (const forward of [true, false]) {
      const walker = D.createTreeWalker(first.getRootNode(), 4); walker.currentNode = forward ? last : first;
      for (let i = 0, seen = 0; i < 12 && seen < 2; i++) {
        const node = forward ? walker.nextNode() : walker.previousNode();
        if (!node) break;
        if (SKIP.has(node.parentNode.localName) || !/\S/.test(node.data)) continue;
        seen++;
        if (finder.codeAlone(node.data) && !texts.has(node)) later.add(node);
      }
    }
  }
  const later = new Set(), longRead = new Set();
  /** One long text with very many details (a log file): only those near the view have a range of their own; everything before the first and after the last of them is hidden as one piece. */
  const longs = new Map();   // text -> {covers, box}
  function uncover(node) { const item = longs.get(node); if (!item) return; for (const cover of item.covers) cover.set.delete(cover.range); item.covers = []; }
  function fit(node) {
    const list = texts.get(node); uncover(node);
    if (!list || !node.isConnected || (list.size <= CROWD && !longs.has(node))) { longs.delete(node); return; }
    let item = longs.get(node);
    if (!item) {
      let box = node.parentElement; while (box && !/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      longs.set(node, item = {covers: [], box: box === D.body || box === D.documentElement ? null : box});
    }
    const parts = [...list].filter(blur => blur.parts.length === 1).map(blur => [blur.parts[0], blur]).sort((a, b) => a[0].s - b[0].s), look = parts.length && lookOf(parts[0][0].host);
    if (!parts.length || look.blur || away.has(parts[0][0].host)) return;
    const box = item.box?.getBoundingClientRect(), top = whole ? -Infinity : Math.max(0, box ? box.top : 0) - NEAR, bottom = whole ? Infinity : Math.min(innerHeight, box ? box.bottom : innerHeight) + NEAR, range = D.createRange();
    const yOf = i => { range.setStart(node, parts[i][0].s); range.setEnd(node, parts[i][0].s + 1); return range.getBoundingClientRect(); };
    const firstWhere = test => { let a = 0, b = parts.length; while (a < b) { const m = a + b >> 1; if (test(yOf(m))) b = m; else a = m + 1; } return a; };
    const from = firstWhere(y => y.bottom >= top), to = Math.max(from, firstWhere(y => y.top > bottom)), set = blindSet();
    parts.forEach(([part, blur], i) => { const out = i < from || i >= to; if (out && blur.step === 0) { unmark(part); part.out = true; } else if (part.out) { part.out = false; place(part, Math.max(0, blur.step)); } });
    for (const [a, b] of [[0, from], [to, parts.length]]) if (b > a) { const range = new StaticRange({startContainer: node, startOffset: parts[a][0].s, endContainer: node, endOffset: parts[b - 1][0].e}); set.add(range); item.covers.push({set, range}); }
  }
  function fitAll() { if (longs.size) { looks = new Map(); for (const node of [...longs.keys()]) fit(node); looks = new Map(); } }
  /** One long text (a log in a <pre>): only what changed since the last time is read again. */
  function readLong(node) {
    longRead.add(node);
    const now = node.data, before = longTexts.get(node) ?? '';
    let a = 0, b = 0; const most = Math.min(now.length, before.length);
    while (a < most && now.charCodeAt(a) === before.charCodeAt(a)) a++;
    while (b < most - a && now.charCodeAt(now.length - 1 - b) === before.charCodeAt(before.length - 1 - b)) b++;
    longTexts.set(node, now);
    const from = Math.max(0, a - EDGE), to = Math.min(now.length, now.length - b + EDGE), moved = now.length - before.length;
    for (const blur of [...(texts.get(node) || [])]) {
      const part = blur.parts[0];
      if (part.e <= from) continue;
      if (part.s >= before.length - b + EDGE && moved === 0) continue;
      if (part.s >= before.length - b + EDGE) { const hit = {k: blur.k, v: blur.v}; drop(blur); put(hit, [{node, s: part.s + moved, e: part.e + moved}]); continue; }
      drop(blur);
    }
    const piece = now.slice(from, to);
    if (!finder.maybe(piece) || editing(node)) return;
    const kept = [...(texts.get(node) || [])].map(blur => blur.parts[0]).filter(part => part.e > from && part.s < to);   // what was left standing at the edges of the piece
    for (const hit of finder.find(piece, {})) if (!isSafe(hit) && !kept.some(part => part.s < from + hit.e && part.e > from + hit.s)) put(hit, [{node, s: from + hit.s, e: from + hit.e}]);
  }
  function readAll(dirty) {
    const done = new Set();
    for (const node of dirty) {
      if (done.has(node) || !node.isConnected) continue;
      const parent = node.parentNode;
      if (!parent || SKIP.has(parent.localName)) continue;
      if (node.data.length > 20000) { readLong(node); continue; }
      if (!node.previousSibling && !node.nextSibling && !INLINE.has(parent.localName)) { if (texts.has(node) || /\S/.test(node.data)) read([node], 0, Infinity); continue; }
      const {nodes, cutLeft, cutRight} = lineOf(node);
      if (nodes.some(n => n.data.length > 20000)) { for (const n of nodes) if (!done.has(n)) { done.add(n); if (n.data.length > 20000) readLong(n); else if (dirty.has(n)) read([n], 0, Infinity); } continue; }
      let size = 0; const starts = nodes.map(n => { const at = size; size += n.data.length; return at; });
      const from = cutLeft ? EDGE : 0, to = cutRight ? size - EDGE : Infinity;
      nodes.forEach((n, i) => { if (starts[i] >= from && starts[i] + n.data.length <= to) done.add(n); });
      done.add(node);
      read(nodes, from, to);
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------- form fields
  function fieldText(el) {
    if (el.localName === 'select') return [...el.selectedOptions].map(o => o.text).join(' ');
    if (el.localName === 'input' && !TYPES.has((el.getAttribute('type') || '').toLowerCase())) return '';
    return el.value || el.placeholder || '';
  }
  /** What is held on a field, or on the text a style sheet draws at an element. */
  const keysOf = blur => blur.keys || [blur.field];
  function release(blur) { fields.delete(blur.field); blurs.delete(blur); moving.delete(blur); if (over === blur) over = null; for (const key of keysOf(blur)) letGo(key); }
  function readField(el) {
    const old = fields.get(el);
    if (old) release(old);
    const text = el.matches(':focus') && el.localName !== 'select' ? '' : fieldText(el);
    if (!text || !finder.maybe(text)) return;
    const says = [el.type, el.name, el.id, el.autocomplete, el.getAttribute('aria-label') || '', el.placeholder || ''].join(' ');
    const hits = finder.find(text.length > 20000 ? text.slice(0, 20000) : text, {field: says}).filter(hit => !isSafe(hit));
    if (!hits.length) return;
    const blur = {k: hits[0].k, v: hits[0].v, key: hits[0].k + ':' + hits[0].v, parts: [], field: el, open: 0, step: -1, want: 0};
    fields.set(el, blur); blurs.add(blur);
    const style = getComputedStyle(el), look = {color: style.webkitTextFillColor || style.color, size: parseFloat(style.fontSize) || 14, down: style.writingMode !== 'horizontal-tb', back: style.direction === 'rtl', pins: pinsOf(style)};
    blur.look = look;
    if (el.localName === 'select') {   // its arrow has the color of its words, so these are moved aside instead, and their bar comes back from there
      const {frames} = movedAside(blur); hold(el, 'field', frames);
    } else if (!el.value) {   // the words that stand in an empty field are an element of their own with its own color
      const own = getComputedStyle(el, '::placeholder'), key = {}; blur.keys = [key];
      hold(key, 'field', open => frame({...look, clipped: true, pins: null, color: own.webkitTextFillColor || own.color}, open), el, '::placeholder');
    } else hold(el, 'field', open => frame({...look, clipped: true}, open));
    show(blur, 0); if (el.localName !== 'select') insist(el);
    if (!listening) listen();
  }
  /** The words of a field with one line, out of sight without a word about their color. */
  function movedAside({look}) { const aside = look.back ? -9999 : 9999; return {frames: open => { if (open > 0) return {}; const {color, ...rest} = frame({...look, pins: null, aside}, 0); return {...rest, textIndent: '-9999px', textAlign: 'start'}; }}; }
  /** A page can insist on the color of a field (`!important`, mostly for a field the browser has filled in), and that wins over an animation. */
  let filledFixed = '';
  function insist(el) {
    const blur = fields.get(el), words = blur.keys ? '::placeholder' : null, hidden = () => clear(getComputedStyle(el, words).webkitTextFillColor);
    if (hidden()) return;
    if (!filledFixed && !words) filledFixed = link.css('@media screen{input:-webkit-autofill:not(:focus,:hover){-webkit-text-fill-color:transparent!important}}', true);
    if (hidden()) return;
    for (const key of keysOf(blur)) letGo(key);   // nothing else is left: the words are moved out of the field, and their bar comes back from there
    blur.keys = null; hold(el, 'field', el.localName === 'textarea' ? open => (open > 0 ? {} : {opacity: 0}) : movedAside(blur).frames);
  }
  function paintField(blur, step) { for (const key of keysOf(blur)) { const item = held.get(key); if (item) turn(item, step); } }

  // ------------------------------------------------------------------------------------------------------------- words that a style sheet draws
  // `a::before {content: attr(data-user) "@example.com"}`: no text in the page, so nothing above sees it. Only rules that can draw a detail are kept (a sheet from another address cannot be read).
  const drawers = new Set(), drawNames = new Set(), RULES = 4000;
  let sheets = new WeakMap(), drawAsked = 0, drawIdle = 0;
  function readSheets(most) {
    let left = most, all = true;
    const walk = (rules, from) => { let i = from; for (; i < rules.length; i++) { if (left-- <= 0) { all = false; return i; } const r = rules[i]; if (r.cssRules?.length && !r.selectorText) walk(r.cssRules, 0); if (!r.style || !/:(?:before|after)\b/.test(r.selectorText || '')) continue; const text = r.style.content; if (text && (/attr\(|var\(/.test(text) || finder.maybe(text))) { drawers.add(r.selectorText); for (const [, name] of text.matchAll(/attr\(\s*([\w-]+)/g)) drawNames.add(name); } } return i; };
    for (const sheet of [...D.styleSheets, ...(D.adoptedStyleSheets || [])]) { try { const rules = sheet.cssRules, from = sheets.get(sheet) || 0; if (from < rules.length) sheets.set(sheet, walk(rules, from)); } catch { /* from another address */ } }
    return all;
  }
  // The attributes such a word is made of (and `class`) are only watched while a sheet draws anything at all.
  function readDrawn() {
    drawAsked = 0;
    if (!cfg) return;
    const known = drawers.size;
    if (!readSheets(RULES) && !drawIdle) drawIdle = requestIdleCallback(() => { drawIdle = 0; if (cfg) readDrawn(); }, {timeout: 500});
    if (drawers.size !== known) { drawNames.add('class'); observer.observe(D, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value', 'placeholder', ...drawNames]}); }
    let left = 1000;
    for (const selector of drawers) {
      let list = []; try { list = D.querySelectorAll(selector.replace(/::?(?:before|after)\b/g, '')); } catch { drawers.delete(selector); continue; }
      for (const el of list) { if (left-- <= 0) return; if (!fields.has(el)) drawnAt(el); }
    }
  }
  function drawnAt(el) {
    const keys = []; let first = null;
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(el, pseudo), text = [...style.content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1].replace(/\\(.)/g, '$1')).join('');
      if (!text || !finder.maybe(text)) continue;
      const hit = finder.find(text, {around: () => ({before: el.textContent.slice(0, 170), after: ''})}).find(h => !isSafe(h));
      if (!hit) continue;
      const look = {color: style.webkitTextFillColor || style.color, size: parseFloat(style.fontSize) || 14, down: style.writingMode !== 'horizontal-tb'}, pins = pinsOf(style), key = {};
      first ||= hit; keys.push(key); hold(key, 'drawn', open => frame({...look, pins}, open), el, pseudo);
      if (!clear(getComputedStyle(el, pseudo).webkitTextFillColor)) { letGo(key); hold(key, 'drawn', open => (open > 0 ? {} : {visibility: 'hidden'}), el, pseudo); }
    }
    if (!first) return;
    const blur = {k: first.k, v: first.v, key: first.k + ':' + first.v, parts: [], field: el, drawn: true, keys, open: 0, step: 0, want: 0};
    fields.set(el, blur); blurs.add(blur);
    if (!listening) listen();
  }
  /** Before the next frame is painted, once however much has changed. */
  function askDrawn() { if (!drawAsked) drawAsked = requestAnimationFrame(readDrawn); }

  // --------------------------------------------------------------------------------------------------------------------- the page's changes
  function addRoot(root) { if (seenRoots.has(root)) return; seenRoots.add(root); observer.observe(root, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['value', 'placeholder']}); }
  function gather(node, dirty) {
    if (node.nodeType === 3) { dirty.add(node); return; }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    const walker = D.createTreeWalker(node, 5);
    for (let at = node; at; at = walker.nextNode()) {
      if (at.nodeType === 3) { dirty.add(at); continue; }
      if (at.nodeType !== 1) continue;
      const name = at.localName;
      if (name === 'input' || name === 'textarea' || name === 'select') queueField(at);
      else if (at.shadowRoot && !seenRoots.has(at.shadowRoot)) { addRoot(at.shadowRoot); gather(at.shadowRoot, dirty); }
    }
  }
  const waitingFields = new Set(), queueField = el => waitingFields.add(el);
  function forget(node) {
    if (!texts.size && !fields.size) return;
    if (node.nodeType === 3) { const list = texts.get(node); if (list) for (const blur of [...list]) drop(blur); if (longs.has(node)) { uncover(node); longs.delete(node); } return; }
    if (node.nodeType !== 1) return;
    const walker = D.createTreeWalker(node, 5);
    for (let at = node; at; at = walker.nextNode()) { if (at.nodeType === 3) { const list = texts.get(at); if (list) for (const blur of [...list]) drop(blur); if (longs.has(at)) { uncover(at); longs.delete(at); } } else if (fields.has(at)) release(fields.get(at)); }
  }
  // A very long page (thousands of texts at once): what lies in or near the view is read before this frame is painted, as always. The rest is hidden as a whole, by one range over each run of
  // texts, and read in short slices after it: until its turn comes more is hidden than needed, never less.
  const BIG = 700, SLICE = 7, ROUGH = /\S@\S|\d\.\d{1,3}\.\d|\d{3}[ -]\d{4}|\d{4} \d{4}/;
  let runs = [], blind = null, sliceAsked = false, sliceRound = 0;   // runs of texts that follow each other in the page and are not read yet: {nodes, at, range}
  const step = D.createTreeWalker(D, 4), counts = node => /\S/.test(node.data) && !SKIP.has(node.parentNode?.localName);
  const nextText = node => { step.currentNode = node; let next = step.nextNode(); while (next && !counts(next)) next = step.nextNode(); return next; };
  function cover(run) {
    if (run.range) { blind.delete(run.range); run.range = null; }
    if (run.at >= run.nodes.length) return;
    const last = run.nodes[run.nodes.length - 1];
    blindSet().add(run.range = new StaticRange({startContainer: run.nodes[run.at], startOffset: 0, endContainer: last, endOffset: last.data.length}));
  }
  /** Hidden and nothing else: for what lies far from the view or has not been read yet. */
  function blindSet() { if (!blind) { const name = ID + '-all'; link.css(`@media screen{:root::highlight(${name}){color:transparent;-webkit-text-stroke-color:transparent;text-shadow:none}}`); blind = new Highlight(); blind.priority = 2147483646; CSS.highlights.set(name, blind); } return blind; }
  /** Texts to be read later, hidden from now on. */
  function putOff(list) {
    let run = null, end = null;
    for (const node of list) { if (!run || nextText(end) !== node) runs.push(run = {nodes: [], at: 0, range: null}); run.nodes.push(node); end = node; }
    for (const one of runs) if (!one.range) cover(one);
    if (runs.length) askSlice(true);
  }
  /** The first slice comes after the frame that is being made, the others whenever the page has a moment. */
  function askSlice(first) {
    if (sliceAsked) return;
    sliceAsked = true; const round = ++sliceRound; let done = false;
    const go = () => { if (done || round !== sliceRound) return; done = true; requestIdleCallback(() => { if (round === sliceRound) slice(); }, {timeout: 120}); };
    if (first) { requestAnimationFrame(() => setTimeout(go, 0)); setTimeout(go, 300); } else go();
  }
  /** Something changed: a range must never end in a text that is gone, and what is read now is not read later. */
  function tidy(gone) {
    const again = [];
    runs = runs.filter(run => { const rest = run.nodes.slice(run.at), kept = rest.filter(node => node.isConnected && !gone.has(node)); if (kept.length === rest.length) return true; run.at = run.nodes.length; cover(run); again.push(...kept); return false; });
    if (again.length) putOff(again);
  }
  /** Takes the texts in or near the view out of the list. */
  function takeNear(list) {
    const near = new Set(), boxes = new Map(), where = element => {
      if (!element) return true;
      let is = boxes.get(element);
      if (is === undefined) { const box = element.getBoundingClientRect(); is = box.width || box.height ? box.bottom > -200 && box.top < innerHeight + 200 && box.right > -200 && box.left < innerWidth + 200 : getComputedStyle(element).display === 'contents' && where(element.parentElement || element.parentNode?.host); boxes.set(element, is); }
      return is;
    };
    const rest = list.filter(node => { if (where(node.parentElement || node.parentNode?.host)) { near.add(node); return false; } return true; });
    return {near, rest};
  }
  function slice() {
    sliceAsked = false;
    if (!cfg) return;
    const end = performance.now() + SLICE, touched = new Set();
    looks = new Map();
    while (runs.length && performance.now() < end) { const run = runs[0], some = new Set(run.nodes.slice(run.at, run.at + 40)); run.at += 40; touched.add(run); if (run.at >= run.nodes.length) runs.shift(); readAll(some); }
    finish(); for (const run of touched) cover(run);
    if (runs.length) askSlice(false);
  }
  /** The view moved, maybe to a part that has not been read yet. The texts of a run mostly follow each other down the page, so the first one near the view is found by halving; where they do
   * not, they stay hidden until their turn comes. */
  function hurry() {
    if (!runs.length) return;
    const near = new Set(), next = [], box = node => { const element = node.parentElement || node.parentNode?.host; return element ? element.getBoundingClientRect() : null; };
    for (const run of runs) {
      const {nodes} = run; let a = run.at, b = nodes.length;
      while (a < b) { const m = a + b >> 1, r = box(nodes[m]); if (r && (r.bottom > -200 || !r.height)) b = m; else a = m + 1; }
      let end = a; for (; end < nodes.length && end - a < 3000; end++) { const r = box(nodes[end]); if (r && r.height && r.top > innerHeight + 200) break; }
      if (end === a) { next.push(run); continue; }
      for (const node of nodes.slice(a, end)) if (node.isConnected) near.add(node);
      if (run.range) { blind.delete(run.range); run.range = null; }
      for (const rest of [nodes.slice(run.at, a), nodes.slice(end)]) if (rest.length) { const one = {nodes: rest, at: 0, range: null}; cover(one); next.push(one); }
    }
    if (!near.size) return;
    runs = next; looks = new Map(); readAll(near); finish();
  }
  /** Before a picture of the full page: every detail gets a range of its own, so that no line far down is hidden as a whole. After it: back to the few near the view. */
  function full(on) {
    if (!cfg || whole === on) return;
    whole = on; looks = new Map();
    if (on) {
      const rest = runs.flatMap(run => run.nodes.slice(run.at)).filter(node => node.isConnected);
      if (rest.length) { tidy(new Set(rest)); readAll(new Set(rest)); finish(); }
      leaving.clear(); bringBack([...away.keys()]);
    } else if (blurs.size > CROWD) { if (flats.size) for (const blur of blurs) if (!blur.field && blur.step === 0) for (const part of blur.parts) if (part.marks) place(part, 0); const far = [...hosts.keys()].filter(host => host.isConnected && isFar(host)); for (const host of far) sendAway(host); bringBack(checkAway(far)); }
    fitAll();
  }
  function flush(dirty) {
    looks = new Map(); let rest = null;
    if (dirty.size > BIG && !whole) ({near: dirty, rest} = takeNear([...dirty].filter(node => node.isConnected && counts(node))));
    if (rest && !many) {   // a rough count, so that a page with very many details has the bars for it from the start and need not change them (and every style on the page) on the way
      let n = blurs.size; for (const node of rest) if (ROUGH.test(node.data) && ++n > FEW) { expect = true; break; }
    }
    if (runs.length) tidy(rest ? new Set([...dirty, ...rest]) : dirty);
    readAll(dirty); finish();
    if (rest?.length) putOff(rest);
  }
  function finish() {
    if (later.size) { const more = new Set(later); later.clear(); for (const node of more) if (node.isConnected) read(lineOf(node).nodes, 0, Infinity, true); }
    for (const el of waitingFields) if (el.isConnected) readField(el);
    waitingFields.clear();
    lay();
    for (const node of longRead) fit(node); longRead.clear();
    looks = new Map();
  }
  function changed(records) {
    const dirty = new Set(); let restyle = false, redraw = drawers.size > 0;
    for (const record of records) {
      if (record.type !== 'attributes') { const el = record.target.nodeType === 3 ? record.target.parentNode : record.target, name = el?.localName, field = name === 'textarea' ? el : name === 'option' && el.closest('select'); if (field) queueField(field); }   // the words of a field can come after it
      if (record.type === 'characterData') { dirty.add(record.target); continue; }
      if (record.type === 'attributes') { const el = record.target; if (/^(?:value|placeholder)$/.test(record.attributeName)) { if (/^(?:input|textarea)$/.test(el.localName)) queueField(el); if (!drawNames.has(record.attributeName)) continue; } if (el === D.documentElement || el === D.body || hosts.has(el)) restyle = true; const drawn = fields.get(el); if (drawn?.drawn) release(drawn); redraw = true; continue; }
      for (const node of record.removedNodes) if (!node.isConnected) forget(node);
      for (const node of record.addedNodes) { if (node.localName === 'style') restyle = true; if (node.localName === 'option' || node.localName === 'select') { const select = node.closest?.('select') || record.target.closest?.('select'); if (select) queueField(select); } gather(node, dirty); }
      // two texts that were apart may stand together now
      for (const node of [record.previousSibling, record.nextSibling]) if (node && node.isConnected) { if (node.nodeType === 3) dirty.add(node); else if (INLINE.has(node.localName) && node.firstChild?.nodeType === 3) dirty.add(node.firstChild); }
    }
    if (dirty.size || waitingFields.size || runs.length) flush(dirty);   // also when only something was taken away: a range over the unread part must never end in a text that is gone
    if (restyle) recolor();
    if (restyle || redraw) askDrawn();
  }
  /** The page changed its look (Dark and Light, a class, a late style sheet): the soft shadow takes the new color, and what now needs another way of hiding gets it. */
  let recolorTimer = 0, recolorAsked = 0;
  /** In the frame that is painted next, where the styles are worked out anyway (and soon after, for a page that is not on screen). */
  function askRecolor() { if (recolorAsked) return; const go = () => { if (!recolorAsked) return; cancelAnimationFrame(recolorAsked); recolorAsked = 0; if (cfg) recolor(); }; recolorAsked = requestAnimationFrame(go); setTimeout(go, 150); }
  function recolor(again) {
    if (!blurs.size) return;
    looks = new Map();
    for (const blur of blurs) { if (blur.field) continue; for (const part of blur.parts) if (blur.step < STEPS && !away.has(part.host)) { const look = lookOf(part.host); if (look.blur ? part.item !== look.blur : part.marks?.[0][0] !== mainMark(look, blur.step) || Boolean(look.bare) !== Boolean(part.bare)) { if (part.item && !look.blur) { letGo(part.item); part.item = null; } place(part, blur.step); } } }
    const still = [...fields].filter(([el, blur]) => blur.step === 0 && !moving.has(blur) && el.isConnected).map(([el]) => el);   // their color can only be read while nothing is held on them
    for (const el of still) for (const key of keysOf(fields.get(el))) letGo(key);
    for (const el of still) { const blur = fields.get(el); if (blur.drawn) { release(blur); drawnAt(el); } else readField(el); }
    looks = new Map();
    fitAll();
    if (!again && !recolorTimer) recolorTimer = setTimeout(() => { recolorTimer = 0; if (cfg) recolor(true); }, 420);   // a color that fades to its new value
  }

  // ------------------------------------------------------------------------------------------------------------------ pointing and clicking
  let over = null, press = null, menuAt = null, last = 0, asked = 0;
  const moving = new Set();
  function tick(now) {
    asked = 0;
    const span = Math.max(0, now - last); last = Math.max(now, last);   // a frame's own time can lie a little before the moment the move began
    for (const blur of [...moving]) {
      const t = blur.want ? Math.min(1, blur.t + span / cfg.motion.open) : Math.max(0, blur.t - span / cfg.motion.close);
      blur.t = t; show(blur, 1 - (1 - t) ** 2.2);
      if (t === blur.want) moving.delete(blur);
    }
    if (moving.size) asked = requestAnimationFrame(tick);
  }
  function go(blur, want) {
    if (blur.want === want && !moving.has(blur)) return;
    blur.want = want; blur.t ??= 0;
    if (cfg.motion.reduced || !cfg.motion.open || matchMedia('(prefers-reduced-motion: reduce)').matches) { blur.t = want; moving.delete(blur); show(blur, want); return; }
    moving.add(blur);
    if (!asked) { last = performance.now(); asked = requestAnimationFrame(tick); }
  }
  const inside = (r, x, y) => x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 2 && y <= r.bottom + 2;
  function hitIn(list, x, y) {
    if (list?.size > 60) {   // a long text: ask what character lies there, not where each of its details is
      const spot = D.caretPositionFromPoint?.(x, y), near = spot && texts.get(spot.offsetNode);
      if (near) list = [...near].filter(blur => blur.parts.some(part => part.node === spot.offsetNode && part.s <= spot.offset + 1 && part.e >= spot.offset - 1));
    }
    for (const blur of list || []) for (const part of blur.parts) {
      const range = D.createRange();
      try { range.setStart(part.node, part.s); range.setEnd(part.node, part.e); } catch { continue; }
      for (const r of range.getClientRects()) if (inside(r, x, y)) return blur;
    }
    return null;
  }
  function at(target, x, y) {
    if (!blurs.size) return null;
    if (fields.has(target)) return fields.get(target);
    const own = target?.nodeType === 1 && hitIn(hosts.get(target), x, y);
    if (own) return own;
    // a link stretched over the whole card, or a closed shadow root: look at what lies under it
    const root = target?.getRootNode?.() || D;
    for (const el of (root.elementsFromPoint ? root : D).elementsFromPoint(x, y).slice(0, 8)) { if (fields.has(el)) return fields.get(el); const hit = hitIn(hosts.get(el), x, y); if (hit) return hit; }
    return null;
  }
  function point(blur) { if (blur === over) return; const before = over; over = blur; if (before && blurs.has(before)) go(before, 0); if (blur) go(blur, 1); }
  const target = event => event.composedPath()[0];
  // Pointing is a movement. What comes under a pointer that lies still (a scroll, a new line, a tab that comes to the front: the browser reports the pointer again each time) stays hidden until it moves.
  let rest = null;
  const onMove = event => {
    if (event.pointerType === 'touch') return;
    const moved = rest && (rest[0] !== event.screenX || rest[1] !== event.screenY);
    rest = [event.screenX, event.screenY, event.clientX, event.clientY];
    const blur = at(target(event), event.clientX, event.clientY);
    if (moved || !blur || blur === over) point(blur);
  };
  const onLeave = event => { if (!event.relatedTarget) { rest = null; point(null); } };
  /** The page moved under a pointer that lies still. */
  function stillThere() {
    if (!over || !rest) return;
    const boxes = over.field ? [over.field.getBoundingClientRect()] : over.parts.flatMap(part => { const range = D.createRange(); try { range.setStart(part.node, part.s); range.setEnd(part.node, part.e); } catch { return []; } return [...range.getClientRects()]; });
    if (!boxes.some(r => inside(r, rest[2], rest[3]))) point(null);
  }
  /** A click on a blur shows it, for as long as the page stays open: every place with the same value. The page never sees that click; the next one is the page's. */
  function reveal(blur) {
    shown.add(blur.key);
    for (const other of [...blurs]) if (other.key === blur.key) { if (other === over) over = null; go(other, 1); settle(other); }
  }
  function settle(blur) { const wait = () => { if (!blurs.has(blur)) return; if (moving.has(blur)) { requestAnimationFrame(wait); return; } if (blur.drawn) release(blur); else if (blur.field) readField(blur.field); else drop(blur); }; wait(); }
  function onPress(event) {
    if (event.type === 'pointerdown') { press = event.button === 0 && event.isPrimary ? at(target(event), event.clientX, event.clientY) : null; }
    if (!press) return;
    event.stopImmediatePropagation(); event.preventDefault();
    if (event.type === 'pointerdown') { const blur = press; if (blurs.has(blur)) reveal(blur); }
    if (event.type === 'click') press = null;
  }
  function onMenu(event) { menuAt = at(target(event), event.clientX, event.clientY); link.send({type: 'menu', kind: menuAt ? menuAt.k : ''}); }
  /** "Always show this", chosen in the menu for the blur under the click. */
  function keepSafe() {
    const blur = menuAt; menuAt = null;
    if (!blur || !cfg) return;
    const hash = sha(cfg.salt + '\n' + blur.v);
    safe.add(hash); link.send({type: 'safe', hash, kind: blur.k}); reveal(blur);
  }
  const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); ends.push(() => target.removeEventListener(type, fn, options)); };
  function listen() {
    listening = true;
    on(W, 'pointermove', onMove, {capture: true, passive: true}); on(D, 'pointerleave', onLeave, {capture: true, passive: true}); on(D, 'mouseout', onLeave, {capture: true, passive: true}); on(W, 'blur', event => { if (event.target === W) point(null); }, true);
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dragstart']) on(W, type, onPress, true);
    on(W, 'contextmenu', onMenu, true); on(D, 'visibilitychange', () => { rest = null; point(null); }); on(W, 'scroll', stillThere, {capture: true, passive: true});
  }
  function onFocus(event) {
    const el = target(event);
    if (el?.nodeType !== 1) return;
    if (/^(?:input|textarea|select)$/.test(el.localName)) { looks = new Map(); readField(el); return; }
    if (el.isContentEditable) { const dirty = new Set(); gather(el, dirty); flush(dirty); }
  }
  const onInput = event => { const el = target(event); if (el?.nodeType === 1 && /^(?:input|textarea|select)$/.test(el.localName)) { looks = new Map(); readField(el); } };
  /** Printing shows the page as it is. The highlights' rules are for the screen only; the elements' animations have to step aside. */
  const onPrint = event => { for (const item of [...held.values(), ...away.values()]) { if (event.type === 'beforeprint') { item.at = item.anim.currentTime; item.anim.cancel(); } else { if (item.anim.timeline) item.anim.pause(); item.anim.currentTime = item.at ?? 0; } } };

  // ------------------------------------------------------------------------------------------------------------------------------ on and off
  function start() {
    observer = new MutationObserver(changed);
    addRoot(D);
    const root = D.documentElement; if (root) observer.observe(root, {attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode', 'data-mode', 'theme']});
    const page = () => { askRecolor(); askDrawn(); }; let body = false;
    const bodyToo = () => { if (!body && D.body) { body = true; observer?.observe(D.body, {attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode']}); } };
    on(D, 'DOMContentLoaded', () => { bodyToo(); page(); }); bodyToo();
    on(W, 'load', event => { if (event.target === D || event.target?.localName === 'link' || event.target?.localName === 'style') page(); }, true);
    const dark = matchMedia('(prefers-color-scheme: dark)'); on(dark, 'change', page);
    on(W, 'scroll', () => { hurry(); fitAll(); }, {capture: true, passive: true}); on(W, 'resize', () => { hurry(); fitAll(); });   // both come before the frame they belong to is painted
    on(D, 'focusin', onFocus, true); on(D, 'focusout', event => { const el = target(event); queueMicrotask(() => { if (cfg && el?.isConnected) onFocus({composedPath: () => [el]}); }); }, true);
    on(D, 'input', onInput, true); on(D, 'change', onInput, true); on(D, 'reset', event => { const form = event.target; setTimeout(() => { if (cfg) for (const el of form.elements || []) if (/^(?:input|textarea|select)$/.test(el.localName)) readField(el); }, 0); }, true);
    on(W, 'beforeprint', onPrint); on(W, 'afterprint', onPrint);
    if (!shielded) { shielded = true; link.shield(ID, element => { const root = element.getRootNode(); if (root !== D) closed.push(new WeakRef(root)); if (cfg && root !== D) { addRoot(root); const dirty = new Set(); gather(root, dirty); flush(dirty); } }, element => { if (cfg && element?.isConnected) { looks = new Map(); readField(element); } }); }
  }
  const closed = [];   // shadow roots that only the shield could show us: kept for the next time the mode goes on
  function sweep() { const dirty = new Set(); gather(D.documentElement || D, dirty); for (const ref of closed) { const root = ref.deref(); if (root?.host?.isConnected && !seenRoots.has(root)) { addRoot(root); gather(root, dirty); } } flush(dirty); }
  function stop() {
    observer?.disconnect(); observer = null;
    for (const end of ends.splice(0)) end();
    listening = false;
    if (selectionFixed) { link.uncss(selectionFixed); selectionFixed = ''; }
    if (filledFixed) { link.uncss(filledFixed); filledFixed = ''; }
    for (const set of flats.values()) { set.clear(); CSS.highlights.delete(set.name); } flats.clear();
    for (const kind of marks.values()) kind.sets.forEach((set, step) => { set.clear(); CSS.highlights.delete(kind.name + '-' + step); });
    for (const item of [...held.values(), ...away.values()]) item.anim.cancel();
    crowd?.disconnect(); crowd = null; clearTimeout(leaveTimer); leaveTimer = 0; away.clear(); leaving.clear(); fresh.clear();
    held.clear(); texts = new Map(); blurs = new Set(); hosts = new Map(); fields = new Map(); for (const kind of marks.values()) kind.sets.clear(); seenRoots = new WeakSet(); longTexts = new WeakMap(); watched = new WeakSet(); moving.clear(); over = press = menuAt = null; waitingFields.clear(); later.clear(); longs.clear(); longRead.clear();
    clearTimeout(recolorTimer); cancelAnimationFrame(recolorAsked); recolorTimer = recolorAsked = 0;
    whole = false; many = expect = false; sliceAsked = false; sliceRound++; runs = []; blind?.clear();
    cancelAnimationFrame(drawAsked); cancelIdleCallback(drawIdle); drawAsked = drawIdle = 0; drawers.clear(); drawNames.clear(); sheets = new WeakMap();
  }
  function set(next) {
    if (cfg) stop();
    cfg = next;
    if (!cfg) { finder = null; return; }
    finder = createFinder(cfg.kinds, cfg.words); safe = new Set(cfg.safe);
    start(); sweep(); askDrawn();
  }
  return {set, full, safe: keepSafe, count: () => blurs.size, far: () => away.size};
}

/** Runs in the page's own world, before its scripts, and only where Acira may touch a page's functions (page-changes.cjs helpers). Two jobs: tell the isolated world about closed shadow
 * roots and about fields a script fills (neither can be seen from there), and leave Acira's own highlights and animations out of what the page is told, so a page cannot test which of
 * its words are on somebody's list. */
function privacyShield(id, onRoot, onField) {
  const P = Proxy, apply = Reflect.apply, define = Object.defineProperty, describe = Object.getOwnPropertyDescriptor, starts = String.prototype.startsWith, make = document.createElement.bind(document), append = Node.prototype.appendChild, remove = Element.prototype.remove, idOf = describe(Animation.prototype, 'id').get;
  const wrap = (proto, name, handler, part = 'value') => { const d = proto && describe(proto, name); if (!d || !d[part]) return; define(proto, name, {...d, [part]: new P(d[part], {apply: handler})}); };
  wrap(Element.prototype, 'attachShadow', (native, self, args) => {
    const root = apply(native, self, args);
    try { const mark = make('i'); apply(append, root, [mark]); onRoot(mark); apply(remove, mark, []); } catch { /* the page gets its root all the same */ }
    return root;
  });
  for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) wrap(proto, 'value', (native, self, args) => { apply(native, self, args); try { onField(self); } catch { /* as before */ } }, 'set');
  wrap(HTMLSelectElement.prototype, 'value', (native, self, args) => { apply(native, self, args); try { onField(self); } catch { /* as before */ } }, 'set');
  const others = (native, self, args) => { const list = apply(native, self, args), out = []; for (let i = 0; i < list.length; i++) if (apply(idOf, list[i], []) !== id) out.push(list[i]); return out; };
  wrap(Document.prototype, 'getAnimations', others); wrap(Element.prototype, 'getAnimations', others); wrap(ShadowRoot.prototype, 'getAnimations', others);
  if (typeof HighlightRegistry !== 'function') return;
  const R = HighlightRegistry.prototype, forEach = R.forEach, del = R.delete, own = name => typeof name === 'string' && apply(starts, name, [id]), M = Map, keep = self => { const map = new M(); apply(forEach, self, [(value, key) => { if (!own(key)) map.set(key, value); }]); return map; };
  for (const name of ['keys', 'values', 'entries', 'forEach', Symbol.iterator]) wrap(R, name, (native, self, args) => { const map = keep(self); return map[name](...args); });
  wrap(R, 'size', (native, self) => keep(self).size, 'get');
  for (const name of ['has', 'get', 'delete']) wrap(R, name, (native, self, args) => (own(args[0]) ? (name === 'get' ? undefined : false) : apply(native, self, args)));
  wrap(R, 'clear', (native, self) => { for (const key of keep(self).keys()) apply(del, self, [key]); });
}

/** The text main hands to a page (privacy-preload.cjs runs it in the isolated world and uses the two functions it leaves there). */
function pageScript(createFinder) { return `globalThis[Symbol.for('acira.privacy')]={page:link=>(${privacyPage.toString()})(${createFinder.toString()},link),shield:${privacyShield.toString()}};`; }
module.exports = {privacyPage, privacyShield, pageScript};
