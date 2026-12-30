import { useEffect, useState } from 'react';
import { templateNamed } from '../templates/catalog';

/**
 * What the agent panel's ground is made from (the founder's try build 19, 10 Dec). Until then the browser held the theme's picture for the panel's
 * words and sent it as small lossy WebP pictures (a 160 x 90 room light, a 720 x 960 window): in a flat, dark picture the coder keeps one colour per
 * 4 x 4 block, and stretched 8.4 times over the pane they showed as a mosaic. The team's pick, A "Frame light": no picture at all. The panel
 * makes its own ground on its own device pixels (agent-panel src/ui/ground), lit by the same lamps that light the window's frame, so the sidebar and
 * the panel read as one surface lit by one light from the page between them. All the panel needs from here is this one short line.
 */
/**
 * The theme's FRAME for the panel (10 Dec, after the founder's try build 19; 11 Dec, the founder: "make it like how the sidebar is"): what the browser
 * paints round the sidebar, for the panel to paint the same round itself, mirrored about the page. One short line of plain numbers and colours:
 *  - `l` the side light's lamps (templates/bake.ts frame(): height, colour, strength), `s` its sky, shadow and foot, `c` the sky's and the deep's colour,
 *    resolved for the bake the frame wears (Light: the theme's day values, the lamps at half, no foot or shadow, a white sky, the deep mixed with the
 *    body); `b1` when that bake is Light (the grain's own mask reads the pack's full strengths);
 *  - `f` the frame's own colours (its diagonal field, ui/frameField.ts; only when the frame is solid, as a theme's is), `r1` with the sidebar on the right;
 *  - `k` the theme's Light and Grain dials (Make it yours) when they are not as made, `p0` when its side-light part is off;
 *  - `t` the top bar's height in window pixels (the light comes in below it, as the template layer lays it).
 * '' with no theme. The panel's ground reads it strictly (agent-panel ui/ground/math.ts parseLight).
 */
type PackSide = { light?: { light?: Record<string, unknown>; side?: { light?: { at?: unknown; colour?: unknown; strength?: unknown }[]; sky?: unknown; shadow?: unknown; foot?: unknown } } };
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const hex = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.slice(1).toLowerCase() : null);
const fix = (v: number) => String(Math.round(v * 1000) / 1000);
export const LIGHT_LINE_MAX = 300;
export interface FrameOptions { /** the frame's own colours (frameGradient) and material: a field only when it is solid */ colours?: unknown; material?: unknown; /** the direction it runs, when it is not corner to corner (`a`) */ angle?: unknown; sidebarRight?: boolean;
  /** the theme's dials as Make it yours keeps them (per cent) and its parts */ light?: unknown; grain?: unknown; lightPart?: boolean; interfaceScale?: number }
export function frameLightLine(pack: unknown, bakeDark: boolean, o: FrameOptions = {}): string {
  const p = (pack ?? {}) as NonNullable<PackSide['light']>, side = p.side, colours = p.light;
  if (!side || !Array.isArray(side.light) || !colours) return '';
  const k = bakeDark ? 1 : 0.5, lamps: string[] = [];
  for (const l of side.light.slice(0, 6)) { const at = num(l.at, 0, 1), c = hex(l.colour), st = num(l.strength, 0, 1); if (at === null || !c || st === null) return ''; lamps.push(`l${fix(at)},${c},${fix(st * k)}`); }
  const sky = num(side.sky, 0, 1), shadow = num(side.shadow, 0, 1), foot = num(side.foot, 0, 1), skyC = hex(colours.sky), deepC = hex(colours.deep), bodyA = hex(colours.bodyA);
  if (sky === null || shadow === null || foot === null || !skyC || !deepC || !bodyA) return '';
  const mixHex = (a: string, b: string, t: number) => [0, 2, 4].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
  const field = o.material !== 'glass' && Array.isArray(o.colours) ? o.colours.slice(0, 4).map(hex) : [];
  const dial = (v: unknown) => { const n = num(v, 0, 200); return n === null ? 1 : n / 100; }, lightK = dial(o.light), grainK = dial(o.grain);
  const scale = num(o.interfaceScale, 50, 300) ?? 100;
  const parts = [...lamps, `s${fix(sky)},${fix(bakeDark ? shadow : 0)},${fix(bakeDark ? foot : 0)}`, `c${bakeDark ? skyC : 'ffffff'},${bakeDark ? deepC : mixHex(bodyA, deepC, 0.35)}`];
  if (!bakeDark) parts.push('b1');
  if (field.length >= 1 && field.every(Boolean)) parts.push(`f${field.join(',')}`);
  const angle = num(o.angle, 0, 345); if (field.length >= 2 && angle !== null && angle !== 135) parts.push(`a${fix(angle)}`);
  if (o.sidebarRight) parts.push('r1');
  if (lightK !== 1 || grainK !== 1) parts.push(`k${fix(lightK)},${fix(grainK)}`);
  if (o.lightPart === false) parts.push('p0');
  parts.push(`t${fix((36 * scale) / 100)}`);
  const line = parts.join(';');
  return line.length <= LIGHT_LINE_MAX ? line : '';
}
type Tweak = { parts?: { light?: boolean }; light?: number; grain?: number } | undefined;
/** The frame line for the effective theme and look (the bake as the template's root picks it: `dark` is the frame's, a deep finish in Light included). */
export function useAgentLight(template: string | undefined, dark: boolean, frame: { colours?: unknown; material?: unknown; angle?: unknown; sidebarRight?: boolean; interfaceScale?: number; tweak?: Tweak }): string {
  const [line, setLine] = useState('');
  const bakeDark = dark;
  const key = JSON.stringify([frame.colours, frame.material, frame.angle, frame.sidebarRight, frame.interfaceScale, frame.tweak?.parts?.light, frame.tweak?.light, frame.tweak?.grain]);
  useEffect(() => {
    let live = true;
    if (!template || !templateNamed(template)) { setLine(''); return; }
    // the pack's own values, as the engine picks them (Light: the day values when the theme has them), each its own small chunk: never the engine
    // itself, which only the root component reaches (tests/template-off.test.ts)
    const files = import.meta.glob(['../templates/packs/*.json', '!../templates/packs/index.json', '!../templates/packs/*.about.json'], { import: 'default' }) as Record<string, () => Promise<unknown>>;
    const load = (!bakeDark && files[`../templates/packs/${template}.day.json`]) || files[`../templates/packs/${template}.json`];
    if (!load) { setLine(''); return; }
    const o: FrameOptions = { colours: frame.colours, material: frame.material, angle: frame.angle, sidebarRight: frame.sidebarRight, interfaceScale: frame.interfaceScale, light: frame.tweak?.light, grain: frame.tweak?.grain, lightPart: frame.tweak?.parts?.light !== false };
    void load().then(pack => { if (live) setLine(frameLightLine(pack, bakeDark, o)); }, () => { if (live) setLine(''); });
    return () => { live = false; };
  }, [template, bakeDark, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return template ? line : '';
}
