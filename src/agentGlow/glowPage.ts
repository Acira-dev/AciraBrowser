/** The page of the agent's page-sized overlay window (desktop/agent/glow-window.cjs, glow/glow.html): the agent cursor, the "Controlled by Acira" pill and the input-guard toast. The light itself (the aura along the page's
 * bottom edge and its matching top band, each with its lit 1 px edge) is drawn by the two small strip windows of lightPage.ts (R101 PERF: a transparent window as big as the page must not animate). Built by scripts/build-agent-glow.mjs into desktop/agent/glow/glow.js
 * (the kernel is imported from the browser's own source, never re-typed). Main talks to it through glow-preload.cjs only. */

import { toLab, toRgb } from '../ui/nowPlayingAura';
import { mountMatrix, AGENT_PILL_GAP_MS, type MatrixShape } from '../components/DotMatrix';
import { signMoves, signValue, type SignState } from '../features/agent-ui/signShapes';
import { GLOW_EASE, glowPalette, accentFamily, GLOW_TEXTS_EN, type GlowTexts, type GlowMode } from '../ui/agentGlow';

interface PillState { kind: 'working' | 'needs' | 'checking'; account?: { name: string } }
/** Settings > Acira > Behaviour > Glow: the light around the page (drawn by the strip windows; this page only passes the value along). */
type Intensity = 'off' | 'subtle' | 'full';
interface GlowState { mode: GlowMode; intensity?: Intensity; site?: string | null; accent?: string | null; light?: boolean; theme?: 'light' | 'dark'; reduced?: boolean; guard?: boolean; hole?: number[] | null; pill?: PillState | null }
type Message = (({ type: 'state' } & GlowState) | { type: 'cursor'; x: number; y: number } | { type: 'press'; x: number; y: number } | { type: 'target'; kind: string; box?: number[] } | { type: 'cursor-hide' } | { type: 'held' } | { type: 'reveal' }) & { texts?: Partial<GlowTexts> };
interface Bridge { on(handler: (message: Message) => void): void; takeover(): void; ready(): void; action?(name: 'takeover' | 'chat' | 'stop'): void; pillRect?(rect: number[] | null): void }
declare global { interface Window { aciraGlow?: Bridge } }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const cursor = $('cursor'), cursorRot = $('cursor-rot'), cursorFloat = $('cursor-float'), toast = $('toast'), toastText = $('toast-text'), toastAction = $<HTMLButtonElement>('toast-action');

const lineEl = $('line'), cursorLabel = $('cursor-label'), pill = $('pill'), pillDm = $<HTMLCanvasElement>('pill-dm'), toastDm = $<HTMLCanvasElement>('toast-dm'), pillLabel = $('pill-label'), pillAcct = $('pill-acct'), pillTake = $<HTMLButtonElement>('pill-take'), pillChat = $<HTMLButtonElement>('pill-chat'), pillStop = $<HTMLButtonElement>('pill-stop');
const press = (button: HTMLButtonElement, name: 'takeover' | 'chat' | 'stop') => button.addEventListener('click', event => { if (!event.isTrusted) return; window.aciraGlow?.action?.(name); });
press(pillTake, 'takeover'); press(pillChat, 'chat'); press(pillStop, 'stop');
/** The words in the interface language: main sends them with every message (glow-window.cjs); the English is the fallback until the first one. */
// DSNB4 2: one short line on each pill control (plain title attributes: this window has no tooltip component); English until main sends the words
type Tips = { tipStop: string; tipTake: string; tipChat: string; tipControlled: string }
const TIPS_EN: Tips = { tipStop: 'Stops the agent now. Nothing more is sent.', tipTake: 'You drive this tab; the agent waits.', tipChat: 'Opens the chat for this task.', tipControlled: 'The agent is working in this tab.' } // i18n-ignore
let W: GlowTexts & Tips = { ...GLOW_TEXTS_EN, ...TIPS_EN };
function applyTexts(x: Partial<GlowTexts & Tips>) {
  W = { ...GLOW_TEXTS_EN, ...TIPS_EN, ...x };
  pillTake.title = W.tipTake; pillChat.title = W.tipChat; pillStop.title = W.tipStop; pillLabel.title = W.tipControlled;
  toastText.textContent = W.toast; toastAction.textContent = W.take; pillTake.textContent = W.take;
  const stopLabel = pillStop.querySelector('span'); if (stopLabel) stopLabel.textContent = W.stop;
}
applyTexts({});
/** The pill's resting rectangle in this window (DIP): main lets the mouse in there only (the rest of the window stays click-through). */
let lastPill = '';
function reportPill() {
  const on = pill.hasAttribute('data-on'), w = pill.offsetWidth, h = pill.offsetHeight;
  const r = on && w > 0 ? [Math.round((window.innerWidth - w) / 2), Math.round(window.innerHeight - 24 - h), w, h] : null;
  const k = JSON.stringify(r); if (k === lastPill) return; lastPill = k; window.aciraGlow?.pillRect?.(r);
}
new ResizeObserver(reportPill).observe(pill);
/** The agent's one sign (features/agent-ui/signShapes.ts), as everywhere else: it works, it checks, it asks. */
const SIGNS = Object.fromEntries((['work', 'think', 'ask'] as const).map(s => [s, { id: `sign-${s}`, value: (t: number, r: number, c: number) => signValue(s, t, r, c), steady: !signMoves(s), rest: .6 }])) as Record<SignState, MatrixShape>;
/** The pill's and the toast's lights: the browser's DotMatrix painter (never a CSS grid), bare 16. Mounted while the thing is up, left a moment after it fades. */
const lights: Record<'pill' | 'toast', { matrix: ReturnType<typeof mountMatrix> | null; timer: number; key: string }> = { pill: { matrix: null, timer: 0, key: '' }, toast: { matrix: null, timer: 0, key: '' } };
function lightsOn(which: 'pill' | 'toast', canvas: HTMLCanvasElement, sign: SignState, tone: 'ink' | 'accent') {
  const l = lights[which]; clearTimeout(l.timer);
  const next = { shape: SIGNS[sign], rows: 7, dot: .74, tone, size: which === 'pill' ? 20 : 17, bare: true, reducedMotion: Boolean(state.reduced), gapMs: AGENT_PILL_GAP_MS }, key = sign + tone + next.reducedMotion;
  if (l.matrix && key === l.key) return;
  l.key = key; if (l.matrix) l.matrix.set(next); else l.matrix = mountMatrix(canvas, next);
}
function lightsOff(which: 'pill' | 'toast') {
  const l = lights[which]; clearTimeout(l.timer);
  l.timer = window.setTimeout(() => { l.matrix?.dispose(); l.matrix = null; l.key = ''; }, 320);
}
/** Fixed copy per state: never the task, a site or anything the model or the page said; the account's name only (never the home profile's, no disc). */
function renderPill(p: PillState | null | undefined, accent: string | null | undefined) {
  pill.toggleAttribute('data-on', Boolean(p));
  if (p) {
    const needs = p.kind === 'needs', checking = p.kind === 'checking';
    pill.toggleAttribute('data-needs', needs);
    // The accent is the browser's own (--ed-blue, generated into tokens.css); the person's chosen accent, when main sends one, replaces it on the pill alone.
    if (/^#[0-9a-f]{6}$/i.test(accent ?? '')) pill.style.setProperty('--ed-blue', accent!); else pill.style.removeProperty('--ed-blue');
    lightsOn('pill', pillDm, needs ? 'ask' : checking ? 'think' : 'work', needs ? 'accent' : 'ink');
    pillLabel.textContent = needs ? W.waiting : checking ? W.checking : W.controlled;
    pillTake.hidden = needs || checking;
    pillChat.textContent = needs ? W.review : W.chat;
    const a = p.account;
    pillAcct.hidden = !a || !a.name;
    if (a && a.name) pillAcct.textContent = a.name;
  } else lightsOff('pill');
  requestAnimationFrame(reportPill);
}

let probe: CanvasRenderingContext2D | null = null;
/** Any CSS colour as sRGB 0..1 (premultiplied by its alpha), through a 1 x 1 canvas (as ui/useAura.ts). */
function resolve(css: string): number[] {
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!probe) return [.5, .5, .5];
  probe.clearRect(0, 0, 1, 1); probe.fillStyle = '#000'; probe.fillStyle = css; probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data; return [d[0] / 255, d[1] / 255, d[2] / 255].map(v => v * d[3] / 255);
}

let state: GlowState = { mode: 'off' };
/** The run's first light, as the cursor's fill (sRGB 0..255, through the same Lab round trip the light uses), and the palette it was taken from. */
let fill: number[] | null = null, key = '';
function targetPalette(s: GlowState): string[] { return s.mode === 'needs' ? accentFamily(s.accent) : glowPalette(s.site, s.accent); }

let cursorTimer = 0;
function apply(next: GlowState) {
  state = { ...state, ...next };
  const palette = targetPalette(state), k = palette.join('|') + (state.mode === 'needs' ? '#n' : '');
  if (k !== key) { fill = toRgb(toLab(resolve(palette[0]))); key = k; const [r, g, b] = fill, light = .2126 * r + .7152 * g + .0722 * b > .5; cursorLabel.toggleAttribute('data-dark', light); }
  const on = state.mode === 'working' || state.mode === 'needs' || state.mode === 'control';
  document.documentElement.dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
  // the page's one thin line (glow.html #line): in the run's first light, the accent while it waits for the person; none when Behaviour > Glow is off
  if (fill) lineEl.style.setProperty('--line', `rgb(${fill.map(v => Math.round(v * 255)).join(' ')})`);
  if (/^#[0-9a-f]{6}$/i.test(state.accent ?? '')) lineEl.style.setProperty('--ed-blue', state.accent!); else lineEl.style.removeProperty('--ed-blue');
  lineEl.toggleAttribute('data-needs', state.mode === 'needs');
  lineEl.style.transitionDuration = still() ? '0ms' : '';
  lineEl.toggleAttribute('data-on', live() && state.intensity !== 'off'); // with the light (lightPage.ts): gone on Take over, Stop and the end
  document.body.toggleAttribute('data-guard', Boolean(state.guard));
  renderPill(state.mode === 'working' || state.mode === 'needs' ? state.pill : null, state.accent);
  if (!state.guard) hideToast();
  if (state.mode === 'control' || !on) { hideCursor(); clearMarks(); }
}

/* ---- The agent cursor (round 101, I5, spec 105 §2.17) ----
 * The look and the motion of cua-driver's cursor (trycua/cua, MIT; THIRD_PARTY_NOTICES.md): a rounded dart with no tail whose tip is the pointer, the run's first light as its fill, a white rim and a soft haze of
 * eight strokes (glow.html draws it; the haze is the same path eight times, built here). POINTER-PATH (founder, 10 Dec: "even the mouse sometimes is not going in the right way";
 * the team's go): it stays UPRIGHT like the system pointer (it used to lean at most 40 degrees toward its heading, so moving down it travelled almost tail-first) and
 * travels near-straight (the path bows 3 % of its length, toward where the tip points) with a sine ease of 300-500 ms (was 600-900 behind an agent that had already pressed); it floats a little when it rests (3 px over 4 s) and eases that to nothing before every action; no click ripple, no bounce; it fades out after 2 s of nothing.
 * With reduced motion it jumps and never floats. It is drawn in this overlay window only, so it is never in a screenshot or a replay frame. */
const HAZE: ReadonlyArray<readonly [number, number]> = [[44, .02], [36, .024], [29, .03], [23, .038], [18, .048], [14, .06], [10, .075], [7, .095]];
{
  const dart = cursor.querySelector('.dart')?.getAttribute('d') ?? '', group = $('cursor-haze');
  for (const [width, opacity] of HAZE) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'haze'); path.setAttribute('d', dart); path.setAttribute('stroke-width', String(width)); path.setAttribute('stroke-opacity', String(opacity));
    group.appendChild(path);
  }
}
const CURSOR_MS = { min: 300, max: 500, perPx: .25, floatAfter: 500, rush: 180, dwell: 120 } as const; // rush: a leg hurried because the agent is already further on; dwell: the pointer rests on a press before the next leg (CLICKMARK)
interface Move { x0: number; y0: number; x1: number; y1: number; cx: number; cy: number; t0: number; dur: number }
let move: Move | null = null, curX = 0, curY = 0, curShown = false, curRaf = 0, floatTimer = 0;
const sine = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;
/** The apex lands on a whole device pixel (so the arrow is drawn the same, sharp, at 100, 125, 150 and 200 % scaling); the arc's own maths stays in fractions. */
const snap = (v: number) => { const d = window.devicePixelRatio || 1; return Math.round(v * d) / d; };
function placeCursor(x: number, y: number, lean: number) {
  cursor.style.transform = `translate(${snap(x)}px, ${snap(y)}px)`;
  cursorRot.style.transform = `rotate(${lean.toFixed(1)}deg)`;
}
/** The float eases to exactly nothing before the next action (it is the computed transform that eases, so it never snaps). */
function stillCursor() {
  clearTimeout(floatTimer);
  if (!cursor.hasAttribute('data-float')) return;
  const now = getComputedStyle(cursorFloat).transform;
  cursor.removeAttribute('data-float');
  cursorFloat.style.transform = now === 'none' ? '' : now;
  void cursorFloat.offsetWidth;
  cursorFloat.style.transform = '';
}
function armFloat() { clearTimeout(floatTimer); if (!state.reduced) floatTimer = window.setTimeout(() => { if (curShown && !move) cursor.setAttribute('data-float', ''); }, CURSOR_MS.floatAfter); }
function stepCursor(now: number) {
  curRaf = 0;
  const m = move; if (!m) return;
  const t = Math.min(1, (now - m.t0) / m.dur), e = sine(t), u = 1 - e;
  const x = u * u * m.x0 + 2 * u * e * m.cx + e * e * m.x1, y = u * u * m.y0 + 2 * u * e * m.cy + e * e * m.y1;
  curX = x; curY = y; placeCursor(x, y, 0); // POINTER-PATH: upright all the way, like the system pointer
  if (t < 1) curRaf = requestAnimationFrame(stepCursor); else { move = null; armFloat(); landed(); }
}
/** What the pointer is doing, in plain words (fixed copy from main's catalog: never the page's or the model's words, so never an address). */
function say(doing: 'look' | MarkKind | '') { cursorLabel.textContent = doing === '' ? '' : doing === 'click' ? W.doClick : doing === 'type' ? W.doType : doing === 'select' ? W.doChoose : W.doLook; }
function hideCursor() { say(''); cursor.removeAttribute('data-on'); cursor.removeAttribute('data-float'); clearTimeout(floatTimer); cancelAnimationFrame(curRaf); curRaf = 0; move = null; curShown = false; path.length = 0; pendingPress = null; dwelling = false; clearTimeout(dwellTimer); pendingMark = null; }
/** After a while with no mouse event the pointer fades, except while a field is being typed into (the keys move no mouse): it stays with the field's mark. */
function fadeCursor() { if (typing) { clearTimeout(cursorTimer); cursorTimer = window.setTimeout(fadeCursor, GLOW_EASE.cursorFade); return; } hideCursor(); }
/** `rush`: this leg takes CURSOR_MS.rush (the agent is already further on), from wherever the pointer is now, even toward the point it was already gliding to. */
function moveCursor(x: number, y: number, rush = false) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || state.mode === 'control' || !(state.mode === 'working' || state.mode === 'needs')) return;
  const rgb = fill ? fill.map(v => Math.round(v * 255)).join(' ') : '120 140 255';
  cursor.style.setProperty('--cursor-fill', `rgb(${rgb})`);
  clearTimeout(cursorTimer); cursorTimer = window.setTimeout(fadeCursor, GLOW_EASE.cursorFade);
  stillCursor();
  if (!cursorLabel.textContent) say('look');
  if (state.reduced || !curShown) { curShown = true; move = null; cancelAnimationFrame(curRaf); curRaf = 0; curX = x; curY = y; placeCursor(x, y, 0); cursor.setAttribute('data-on', ''); if (!state.reduced) armFloat(); return; }
  if (!cursorLabel.textContent) say('look');
  cursor.setAttribute('data-on', '');
  const tx = move ? move.x1 : curX, ty = move ? move.y1 : curY;
  if (!rush && Math.abs(tx - x) < 1 && Math.abs(ty - y) < 1) { if (!move) armFloat(); return; } // a press or a release where it already is: nothing moves
  if (rush && Math.abs(curX - x) < 1 && Math.abs(curY - y) < 1) return;
  // from where it is now, along a gentle arc (the control point stands off the straight line by 18 % of its length, always to the same side of the travel)
  // POINTER-PATH: near-straight; the control point stands 6 % of the length off the chord (the path bows 3 %), on the side the tip points to (up-left), so the tip leads
  const dx = x - curX, dy = y - curY, dist = Math.hypot(dx, dy), side = dy - dx >= 0 ? 1 : -1;
  move = { x0: curX, y0: curY, x1: x, y1: y, cx: (curX + x) / 2 + (-dy / (dist || 1)) * dist * .06 * side, cy: (curY + y) / 2 + (dx / (dist || 1)) * dist * .06 * side, t0: performance.now(), dur: rush ? CURSOR_MS.rush : Math.min(CURSOR_MS.max, Math.max(CURSOR_MS.min, CURSOR_MS.min + dist * CURSOR_MS.perPx)) };
  if (!curRaf) curRaf = requestAnimationFrame(stepCursor);
}

/* ---- CLICKMARK: what the agent clicks, types into or selects (founder, 10 Dec: "you rarely see what exactly he's clicking on") ----
 * Main sends the element's box ('target': core's own measure of the element, the same read that gave the press point) and every press ('press': the agent's mousePressed). The box is outlined at
 * once, in the pointer's colour; the press is drawn when the pointer ARRIVES (it glides 600-900 ms, the real press is already done), with a short dip of the pointer. A clicked or selected box goes
 * a moment after the press (or after `quiet` when no press comes: a select is set by script); a field being typed into stays marked until main says the text is in ('end'), and at least `typed`
 * after the pointer reached it. A select or a field focused by script moves the pointer there too, so the eye is led to it. Reduce Motion: the same marks, still (no fade, growth or dip).
 * Nothing here runs at rest: two small layers, opacity and transform only, around an action. */
const marks = $('marks'), markBox = $('mark-box'), markPress = $('mark-press');
const MARK_MS = { held: 600, quiet: 1400, typed: 900, typeCap: 30_000, press: 520, dip: 110, lead: 140 } as const;
type MarkKind = 'click' | 'type' | 'select';
interface Mark { kind: MarkKind; box: number[]; ended: boolean }
let boxKind: MarkKind | '' = '', boxTimer = 0, typing = false, pendingPress: { x: number; y: number } | null = null, pressTimer = 0, dipTimer = 0, leadTimer = 0, cursorAt = 0;
const still = () => Boolean(state.reduced) || matchMedia('(prefers-reduced-motion: reduce)').matches;
const live = () => state.mode === 'working' || state.mode === 'needs';
/** When the pointer is (or will be) where it is going: the end of the glide in flight, else now. */
const arrival = () => (move ? move.t0 + move.dur : performance.now());
function markColour() {
  const rgb = fill ? fill.map(v => Math.round(v * 255)).join(' ') : '120 140 255';
  marks.style.setProperty('--mark', `rgb(${rgb})`);
  marks.toggleAttribute('data-still', still());
}
function dropBox(after: number) {
  clearTimeout(boxTimer);
  boxTimer = window.setTimeout(() => { markBox.removeAttribute('data-on'); boxKind = ''; typing = false; if (curShown) say('look'); }, Math.max(0, after));
}
function showBox(kind: MarkKind, box: number[]) {
  if (!live() || box.length !== 4 || !box.every(Number.isFinite)) return;
  // 3 px of air all round, kept inside the window so a box at the edge still shows its ring
  const W = window.innerWidth, H = window.innerHeight;
  const x0 = Math.max(1, box[0] - 3), y0 = Math.max(1, box[1] - 3), x1 = Math.min(W - 1, box[0] + box[2] + 3), y1 = Math.min(H - 1, box[1] + box[3] + 3);
  if (x1 - x0 < 4 || y1 - y0 < 4) return; // off the visible page
  markColour(); say(kind);
  if (markBox.hasAttribute('data-on')) { markBox.style.transition = 'none'; markBox.removeAttribute('data-on'); void markBox.offsetWidth; markBox.style.transition = ''; } // a new target: the old ring goes at once
  markBox.style.transform = `translate(${snap(x0)}px, ${snap(y0)}px)`;
  markBox.style.width = `${snap(x1) - snap(x0)}px`; markBox.style.height = `${snap(y1) - snap(y0)}px`;
  markBox.dataset.kind = kind;
  markBox.setAttribute('data-on', '');
  boxKind = kind; typing = kind === 'type';
  dropBox(kind === 'type' ? MARK_MS.typeCap : MARK_MS.quiet);
}
/** No mouse event of the agent's reaches this window for a select or a field set by script (none is sent) or for anything inside a frame of another site (its events are in that
 *  frame's own coordinates): the pointer goes to the target itself, and a click is pressed where it lands. A mouse event within `lead` means the pointer is on its way anyway. */
function armLead(m: Mark) {
  clearTimeout(leadTimer);
  const at = cursorAt;
  leadTimer = window.setTimeout(() => {
    if (cursorAt !== at) return;
    const cx = m.box[0] + m.box[2] / 2, cy = m.box[1] + m.box[3] / 2;
    follow(cx, cy);
    if (m.kind === 'click') pressAt(cx, cy);
    else if (m.kind === 'select' && boxKind === 'select' && !pendingMark && !path.some(p => p.mark)) dropBox(arrival() - performance.now() + MARK_MS.typed); // nothing is pressed: the ring stays a moment after the pointer reached it
  }, MARK_MS.lead);
}
/** A target shown when the pointer heads for it (the replay below): the ring, and how long it stays. */
function showMark(m: Mark) {
  showBox(m.kind, m.box);
  if (m.kind === 'type' && m.ended) { typing = false; dropBox(arrival() - performance.now() + MARK_MS.typed); }
  else if (m.kind === 'select') dropBox(arrival() - performance.now() + MARK_MS.typed);
}
function endTyping() {
  // the text went into the LATEST field the agent typed into: one still waiting for the pointer, if any
  const queued = pendingMark ?? [...path].reverse().find(p => p.mark)?.mark;
  if (queued) { if (queued.kind === 'type') queued.ended = true; return; }
  if (boxKind !== 'type') return;
  typing = false;
  dropBox(arrival() - performance.now() + MARK_MS.typed);
}
function firePress(x: number, y: number) {
  markColour();
  // placed with `translate` (applied after `scale`): with `transform` the growing ring would travel in from the corner instead of opening at the tip
  markPress.style.translate = `${snap(x)}px ${snap(y)}px`;
  markPress.removeAttribute('data-on'); void markPress.offsetWidth; markPress.setAttribute('data-on', '');
  clearTimeout(pressTimer); pressTimer = window.setTimeout(() => markPress.removeAttribute('data-on'), still() ? 420 : MARK_MS.press);
  if (!still()) { cursor.setAttribute('data-press', ''); clearTimeout(dipTimer); dipTimer = window.setTimeout(() => cursor.removeAttribute('data-press'), MARK_MS.dip); }
  if (boxKind === 'click' || boxKind === 'select') dropBox(MARK_MS.held);
  else if (boxKind === 'type' && !typing) dropBox(MARK_MS.typed);
}
/* The agent's own path, replayed by the pointer: a point the agent reached while the pointer was still gliding waits here (with whether it pressed there), and while any wait
 * the leg in flight is hurried (CURSOR_MS.rush), so the pointer keeps up with a fast agent and every press is drawn under its tip, in the order it happened. An agent that pauses
 * between actions sees the same unhurried glide as before. */
const path: Array<{ x: number; y: number; press: boolean; mark?: Mark }> = [];
let dwelling = false, dwellTimer = 0, pendingMark: Mark | null = null;
/** The pointer is still gliding, resting on a press, or has points waiting. */
const busy = () => Boolean(move) || dwelling || path.length > 0;
const near = (a: { x: number; y: number }, x: number, y: number) => Math.abs(a.x - x) < 1 && Math.abs(a.y - y) < 1;
/** The agent's mouse is at (x, y) (main's 'cursor'). */
function follow(x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (state.reduced || !curShown || (!move && !dwelling)) { path.length = 0; moveCursor(x, y); if (pendingMark) { const m = pendingMark; pendingMark = null; showMark(m); } return; }
  const last = path.length ? path[path.length - 1]! : move ? { x: move.x1, y: move.y1 } : { x: curX, y: curY };
  if (near(last, x, y)) { // a press or a release where it is going anyway
    clearTimeout(cursorTimer); cursorTimer = window.setTimeout(fadeCursor, GLOW_EASE.cursorFade);
    if (pendingMark) { const m = pendingMark; pendingMark = null; if (path.length) path[path.length - 1]!.mark ??= m; else showMark(m); }
    return;
  }
  path.push({ x, y, press: false, ...(pendingMark ? { mark: pendingMark } : {}) });
  pendingMark = null;
  if (path.length > 12) path.splice(0, path.length - 12); // a runaway queue keeps its newest points
  if (move && move.t0 + move.dur - performance.now() > CURSOR_MS.rush) moveCursor(move.x1, move.y1, true); // the leg in flight hurries
}
/** The agent pressed at (x, y): drawn now if the pointer is there, else when it reaches that point on its path. */
function pressAt(x: number, y: number) {
  if (!live() || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const last = path[path.length - 1];
  if (last && near(last, x, y)) { last.press = true; return; }
  if (move && near({ x: move.x1, y: move.y1 }, x, y)) { pendingPress = { x, y }; return; }
  firePress(x, y);
}
/** A leg ended (stepCursor): its press is drawn, and the next point of the path starts (hurried while more wait behind it). */
function landed() {
  const p = pendingPress; pendingPress = null; if (p) firePress(p.x, p.y);
  const go = () => {
    dwelling = false;
    const next = path.shift();
    if (!next) return;
    if (next.press) pendingPress = { x: next.x, y: next.y };
    moveCursor(next.x, next.y, path.length > 0);
    if (next.mark) showMark(next.mark);
  };
  // a press the agent already left behind: the pointer rests on it a moment (arrive, press, go), so the click reads
  if (p && path.length) { dwelling = true; clearTimeout(dwellTimer); dwellTimer = window.setTimeout(go, still() ? 0 : CURSOR_MS.dwell); } else go();
}
function clearMarks() {
  clearTimeout(boxTimer); clearTimeout(pressTimer); clearTimeout(dipTimer); clearTimeout(leadTimer);
  markBox.removeAttribute('data-on'); markPress.removeAttribute('data-on'); cursor.removeAttribute('data-press');
  boxKind = ''; typing = false; pendingPress = null; path.length = 0; dwelling = false; clearTimeout(dwellTimer); pendingMark = null;
}
function target(kind: string, box?: number[]) {
  if (kind === 'end') { endTyping(); return; }
  if (!(kind === 'click' || kind === 'type' || kind === 'select') || !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || !live()) return;
  const m: Mark = { kind, box, ended: false };
  // the pointer is still on its way to an earlier target: this one's ring waits for it, so ring, pointer and press always show the SAME target
  if (busy()) pendingMark = m; else showBox(kind, box);
  armLead(m);
}

/** Back after a browser popup covered the page (main hid this window): everything returns on a 120 ms fade. */
function reveal() {
  const body = document.body;
  body.style.transition = 'none'; body.style.opacity = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => { body.style.transition = state.reduced ? 'none' : 'opacity 120ms cubic-bezier(.2,0,0,1)'; body.style.opacity = '1'; }));
}

let toastTimer = 0;
function showToast() {
  if (!state.guard) return;
  lightsOn('toast', toastDm, 'work', 'ink');
  toast.setAttribute('data-on', '');
  clearTimeout(toastTimer); toastTimer = window.setTimeout(hideToast, 3200);
}
function hideToast() { toast.removeAttribute('data-on'); lightsOff('toast'); }

// The input guard: while Acira acts, this window takes the page's clicks and wheel (main makes it catch the mouse); the toast says how to take over.
const held = (event: Event) => { if (!state.guard) return; event.preventDefault(); if (event.type !== 'wheel' && event.type !== 'mousemove') showToast(); };
for (const type of ['mousedown', 'contextmenu', 'auxclick', 'dblclick']) window.addEventListener(type, event => { if ((event.target as Element | null)?.closest?.('#toast, #pill')) return; held(event); }, true);
window.addEventListener('wheel', held, { capture: true, passive: false });
toastAction.addEventListener('click', event => { if (!event.isTrusted) return; hideToast(); window.aciraGlow?.takeover(); });

window.addEventListener('resize', () => { reportPill(); });

window.aciraGlow?.on(message => {
  if (!message || typeof message !== 'object') return;
  if (message.texts) applyTexts(message.texts);
  if (message.type === 'state') apply(message);
  else if (message.type === 'cursor') { cursorAt++; follow(message.x, message.y); }
  else if (message.type === 'press') pressAt(message.x, message.y);
  else if (message.type === 'target') target(message.kind, message.box);
  else if (message.type === 'cursor-hide') { hideCursor(); clearMarks(); }
  else if (message.type === 'held') showToast();
  else if (message.type === 'reveal') reveal();
});
window.aciraGlow?.ready();
