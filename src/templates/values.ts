/**
 * The values check (a port of the art lead's rig/pack.mjs): every value of a pack is checked against the fixed list before anything of it is used. A colour
 * is a six-digit hex, a strength a number inside its range, an angle 0 to 360, a choice one of its words; a value with a default may be left out. A pack
 * carries no code and no CSS: what passes becomes the layer's --tpl-* variables (one rule) and the baker's input.
 */
import type { BakeValues } from './bake';
import { fromOklch, toOklch } from '../ui/colorMath';

const HEX = /^#[0-9a-f]{6}$/i;
type Kind = 'colour' | 'share' | 'strength' | 'angle' | 'switch' | 'choice';
type Entry = [variable: string, where: string, kind: Kind, lo?: number | readonly string[], hi?: number | null, def?: number | string];
const rgb = (hex: unknown, where: string): string => { if (typeof hex !== 'string' || !HEX.test(hex)) throw new Error(`${where} must be a six-digit hex colour, got ${String(hex)}`); const n = parseInt(hex.slice(1), 16); return `${n >> 16} ${(n >> 8) & 255} ${n & 255}`; };
const num = (v: unknown, lo: number, hi: number, where: string): number => { if (typeof v !== 'number' || !(v >= lo && v <= hi)) throw new Error(`${where} must be ${lo} to ${hi}, got ${String(v)}`); return v; };

/** The fixed list: [variable, where it is in the pack, kind, lowest, highest, default]. A variable named '' is checked and handed to the baker only. */
export const LIST: readonly Entry[] = [
  ['--tpl-sun', 'light.sun', 'colour'], ['--tpl-gold', 'light.gold', 'colour'], ['--tpl-rose', 'light.rose', 'colour'], ['--tpl-sky', 'light.sky', 'colour'], ['--tpl-deep', 'light.deep', 'colour'],
  ['--tpl-body-a', 'light.bodyA', 'colour'], ['--tpl-body-b', 'light.bodyB', 'colour'],
  ...[1, 2, 3, 4].flatMap((i): Entry[] => [[`--tpl-side-c${i}`, `side.light.${i - 1}.colour`, 'colour'], [`--tpl-side-y${i}`, `side.light.${i - 1}.at`, 'share', 0, 1], [`--tpl-side-s${i}`, `side.light.${i - 1}.strength`, 'strength', 0, .60]]),
  ['--tpl-side-sky', 'side.sky', 'strength', 0, .20],
  ['--tpl-side-shadow', 'side.shadow', 'strength', 0, .60], ['--tpl-side-foot', 'side.foot', 'strength', 0, .70],
  ['--tpl-row-tint', 'rows.tint', 'strength', 0, .40], ['--tpl-row-top', 'rows.top', 'strength', 0, .14], ['--tpl-row-shade', 'rows.shade', 'strength', 0, .40], ['--tpl-row-bloom', 'rows.bloom', 'strength', 0, .40],
  ['--tpl-row-bloom-rose', 'rows.bloomRose', 'strength', 0, .30], ['--tpl-row-glow', 'rows.glow', 'strength', 0, .40], ['--tpl-row-glow-sun', 'rows.glowSun', 'strength', 0, .40],
  ['--tpl-rim-angle', 'rows.rimAngle', 'angle', 0, 360], ['--tpl-hover-bloom', 'rows.hoverBloom', 'strength', 0, .22], ['--tpl-sheen', 'rows.sheen', 'strength', 0, .42],
  ['--tpl-tile-bloom', 'tiles.bloom', 'strength', 0, .40], ['--tpl-tile-hover', 'tiles.hover', 'strength', 0, .30], ['--tpl-tile-rim-angle', 'tiles.rimAngle', 'angle', 0, 360],
  ['--tpl-ring-at', 'ring.highlightAt', 'angle', 0, 360], ['--tpl-grain', 'grain', 'switch'],
  ['--tpl-sheen-w', 'rows.sheenWidth', 'share', .20, .60, .34], ['', 'rows.sheenWarm', 'strength', 0, 1, 1],
  ['', 'rows.lampAt.0', 'strength', 0, 1, 1], ['', 'rows.lampAt.1', 'strength', 0, 1, .64], ['', 'tiles.lampAt.0', 'strength', 0, 1, 1], ['', 'tiles.lampAt.1', 'strength', 0, 1, 1],
  ['', 'material.rim', 'strength', .6, 3, 1.5], ['', 'material.rimProfile', 'strength', 0, 1, 1], ['', 'material.depth', 'strength', .3, 2.5, 1], ['', 'material.dome', 'strength', 0, 2, 1],
  ['', 'material.edgeLine', 'strength', 0, 1.2, .75], ['', 'material.edgeShade', 'strength', 0, .8, .45], ['', 'material.highlight', 'strength', 0, .8, .46],
  ['', 'material.coat', 'strength', 0, 1, 0], ['', 'material.coatAt', 'strength', .1, .6, .30], ['', 'material.coatWidth', 'strength', .05, .4, .16],
  ['', 'material.texture', 'choice', ['none', 'hammered', 'brushed', 'paper', 'frost', 'rain', 'stone'], null, 'none'], ['', 'material.textureScale', 'strength', .5, 3, 1], ['', 'material.textureDepth', 'strength', 0, 1, .5],
  ['', 'material.mottle', 'strength', 0, 1, 0],
];
export interface Pack extends BakeValues { name: string; title?: string; grain?: boolean }
export interface Checked { name: string; vars: Record<string, string>; values: BakeValues }

/** Checks a pack (throws with the first value that is wrong) and gives its variables and the values the baker reads. */
export function checkPack(pack: unknown, day = false): Checked {
  const V = pack as Record<string, unknown>;
  if (!V || typeof V !== 'object' || typeof V.name !== 'string' || !/^[a-z0-9-]{1,40}$/.test(V.name)) throw new Error('bad pack name');
  const vars: Record<string, string> = {};
  for (const [name, where, kind, lo, hi, def] of LIST) {
    let v: unknown = where.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), V);
    if (v === undefined) { if (def === undefined) throw new Error('missing value: ' + where); v = def; }
    if (kind === 'choice') { if (!(lo as readonly string[]).includes(v as string)) throw new Error(`${where} must be one of ${(lo as readonly string[]).join(', ')}, got ${String(v)}`); continue; }
    if (kind === 'switch') { if (typeof v !== 'boolean') throw new Error(`${where} must be true or false, got ${String(v)}`); if (name) vars[name] = v ? '1' : '0'; continue; }
    if (kind === 'colour') { const c = rgb(v, where); if (name) vars[name] = c; continue; }
    const x = num(v, lo as number, hi as number, where);
    if (name) vars[name] = kind === 'share' ? (x * 100).toFixed(1) + '%' : kind === 'angle' ? x + 'deg' : String(x);
  }
  // the band of the one motion: its colour, from cool white (0) to the light's own gold (1)
  const L = V.light as Record<string, string>, rows = V.rows as Record<string, unknown>, warm = typeof rows.sheenWarm === 'number' ? rows.sheenWarm : 1;
  const g = rgb(L.gold, 'light.gold').split(' ').map(Number), k = rgb(L.sky, 'light.sky').split(' ').map(Number), cool = k.map(c => Math.round(255 * .78 + c * .22));
  vars['--tpl-sheen-c'] = g.map((c, i) => Math.round(c * warm + cool[i] * (1 - warm))).join(' ');
  vars['--tpl-sun-ink'] = sunInk(rgb(L.sun, 'light.sun').split(' ').map(Number) as [number, number, number]).join(' ');
  Object.assign(vars, edgeLight(pack as BakeValues, day));
  return { name: V.name, vars, values: pack as BakeValues };
}
/** The theme's sun as ink for a light surface (the loading line in Light: THEME-DESIGN-STUDY P1): the same colour taken towards black, in its own hue, until it reads
 *  at SUN_INK_CONTRAST against white (Acira's own line asks 3.2 of the chrome; white is the lightest a Light toolbar is). A sun dark enough already is kept as it is. */
export const SUN_INK_CONTRAST = 3.6;
const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export const luminance = ([r, g, b]: readonly number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function sunInk(sun: [number, number, number]): [number, number, number] {
  for (let k = 1; k > 0; k -= 0.01) { const c = sun.map(v => Math.round(v * k)) as [number, number, number]; if (1.05 / (luminance(c) + 0.05) >= SUN_INK_CONTRAST) return c; }
  return [0, 0, 0];
}
/** The window's edge in Seamless (template-layer.css, section E): the sidebar's own side light, at its own heights and in its own colours, on the few points of frame that
 *  are left round the page. One lamp (the strongest of the side light's), the others faint beside it, and its quiet answer at the foot: never a
 *  ring. By night the lamp is held between a floor and a ceiling of brightness, so it shows on a dark frame and never melts into a white page. By day every lamp is
 *  raised to a light tone in its own hue (dayLamp). Still, and as strong as the person's Light dial says (--tpl-light-k). Each is the paint of a sliver as wide as the strip. */
export const EDGE_FLOOR = 96, EDGE_CEILING = 190;
const level = (c: readonly number[]) => .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
export function heldLamp(c: [number, number, number]): [number, number, number] {
  const l = level(c);
  if (l > EDGE_CEILING) return c.map(v => Math.round(v * EDGE_CEILING / l)) as [number, number, number];
  if (l >= EDGE_FLOOR) return c;
  // lifted in its own hue first (at most 2.4 times, so a near-black lamp keeps its colour), then what is missing as white
  const k = Math.min(2.4, EDGE_FLOOR / Math.max(l, 1)), up = c.map(v => Math.min(255, v * k)), now = level(up), t = now >= EDGE_FLOOR ? 0 : (EDGE_FLOOR - now) / (255 - now);
  return up.map(v => Math.round(v + (255 - v) * t)) as [number, number, number];
}
/** A lamp by day. A day picture's side light is often a dark tone (Neon Coast's is a brown): across a whole sidebar, faint, it models the surface; on a strip this thin, at this
 *  strength, it is a dirty shadow. So on the pale frame a lamp keeps its hue and is raised until it reads as light: never darker than DAY_TONE's lower end, and with enough
 *  colour to be seen where it can no longer be brighter. A grey lamp has no hue to keep: it takes the theme's sun, or its accent where the sun is white. */
export const DAY_TONE = [.8, .86] as const, DAY_CHROMA = [.07, .11] as const, GREY = .03;
const within = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));
export function dayLamp(colour: string, light: { sun: string; rose: string }): string {
  const [L, C, h] = toOklch(colour), sun = toOklch(light.sun);
  return fromOklch(within(L, DAY_TONE), within(C * 1.25, DAY_CHROMA), C >= GREY ? h : sun[1] >= GREY ? sun[2] : toOklch(light.rose)[2]);
}
export function edgeLight(pack: BakeValues, day = false): Record<'--tpl-edge-near' | '--tpl-edge-foot', string> {
  const V = pack as unknown as { light: { sun: string; rose: string }; side: { light: { at: number; colour: string; strength: number }[] } };
  const of = (hex: string, where: string) => rgb(hex, where).split(' ').map(Number) as [number, number, number];
  const lamps = [...V.side.light].sort((a, b) => b.strength - a.strength), lamp = lamps[0], tone = (hex: string) => of(day ? dayLamp(hex, V.light) : hex, 'side.light'), held = (day ? tone(lamp.colour) : heldLamp(tone(lamp.colour))).join(' ');
  const a = (v: number) => `calc(${+v.toFixed(3)} * var(--tpl-light-k, 1))`, REACH = 16;   // how far from the window's edge a lamp would fall off (points): the strip shows its bright part
  return {
    '--tpl-edge-near': lamps.map(l => { const c = l === lamp ? held : tone(l.colour).join(' '), f = Math.pow(l.strength / (lamp.strength || 1), .7);
      return `radial-gradient(ellipse ${REACH}px ${l === lamp ? 20 : 16}% at 0% ${+(l.at * 100).toFixed(1)}%, rgb(${c} / ${a(.92 * f)}) 0%, rgb(${c} / ${a(.54 * f)}) 45%, rgb(${c} / 0) 100%)`; }).join(', '),
    // (its sliver is 70 % of the window wide: its middle is a third of the way along the window)
    '--tpl-edge-foot': `radial-gradient(ellipse 44% ${REACH}px at 48% 100%, rgb(${held} / ${a(.56)}), rgb(${held} / 0) 100%)`,
  };
}
/** The pack's variables as the one rule the layer reads them from. */
export const varsRule = (c: Checked): string => `:root[data-template="${c.name}"][data-template][data-template] .app.style-acira{${Object.entries(c.vars).map(([k, v]) => `${k}:${v}`).join(';')}}`;
