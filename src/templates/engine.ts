/**
 * The template engine: its own chunk, fetched only once a template is chosen (templates/TemplateRoot.tsx imports it). It checks the built-in pack's values
 * against the fixed list, bakes the light into pictures for the measured sizes, writes each picture into the one rule of the layer that shows it (not
 * through inherited variables: long pictures there make every style pass heavier, the art lead measured 2.0 s against 2.7 s for five tab switches; and
 * data: pictures, because the app's own policy has no blob: pictures), and runs the one motion's follow script.
 */
import layerSource from './layer/template-layer.css?raw';
import grain from './layer/grain.png?inline';
import { bake, DEFAULT_SIZES, grainMask, seeded, toBytes, type Sizes } from './bake';
import { dataUrl, encodePng } from './png';
import { checkPack, varsRule } from './values';
import { siteBlock } from './layerText';
import { templateNamed, withDayFrame } from './catalog';
import { lampsLine, sidebarWords, wordsRule } from './words';
import { frameColours } from '../runtime/ownColours';
import { startFollow } from './follow';
import { batterySaverOn } from '../ui/edgeBreath';

/** The far end of a cross-fade: a clear 2 x 2 picture (a fade between two lists of pictures needs a picture on both sides). */
const CLEAR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAC0lEQVR4nGNgQAcAABIAAXfx+gAAAAAASUVORK5CYII=';
/** Every built-in pack's values (src/templates/packs/<name>.json; the index is the catalog's). */
export const PACKS: Record<string, unknown> = Object.fromEntries(Object.entries(import.meta.glob(['./packs/*.json', '!./packs/index.json', '!./packs/*.about.json', '!./packs/*.day.json'], { eager: true, import: 'default' }))
  .filter(([file]) => !file.endsWith('/index.json') && !file.endsWith('.about.json') && !file.endsWith('.day.json')).map(([file, values]) => [file.replace(/^.*\/|\.json$/g, ''), values]));
/** Day and night (the art lead's DAY-NIGHT.md): the values read from a theme's day picture (src/templates/packs/<name>.day.json), so its Light look (the plate, the side light) comes
 *  from the picture shown in Light. A theme without one bakes its Light look from its one picture's values, as before. */
export const DAY_PACKS: Record<string, unknown> = Object.fromEntries(Object.entries(import.meta.glob('./packs/*.day.json', { eager: true, import: 'default' })).map(([file, values]) => [file.replace(/^.*\/|\.day\.json$/g, ''), values]));
/** The shared mottle field, fetched (its own chunk) only for a pack that uses it. */
let mottle: Float64Array | null = null;
async function mottleField(): Promise<Float64Array> {
  if (!mottle) { const { MOTTLE } = await import('./mottle-field'); const bytes = Uint8Array.from(atob(MOTTLE), c => c.charCodeAt(0)); mottle = Float64Array.from(bytes, b => b / 255); }
  return mottle;
}
/** The layer as shipped: the grain and the clear picture written in (the art lead's layer/build.py). */
export const LAYER = layerSource.replace(/url\(GRAIN\)/g, `url("${grain}")`).replace(/url\(CLEAR\)/g, `url("${CLEAR}")`);
const hash = (text: string) => { let h = 2166136261; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
/** Changes when the layer or a pack changes: a cached stylesheet from another build is baked again. */
export const VERSION = hash(LAYER + JSON.stringify(PACKS) + JSON.stringify(DAY_PACKS));

/** The sizes the pictures are drawn for, in device pixels (the open row's and a Favorite's height and corner; a width is never baked in). */
export function measure(): Sizes {
  const q = (s: string) => document.querySelector<HTMLElement>(s), k = window.devicePixelRatio || 1;
  const box = (e: HTMLElement | null): [number, number, number] | null => { if (!e) return null; const r = e.getBoundingClientRect(); if (r.height < 4) return null; return [Math.round(r.width * k), Math.round(r.height * k), Math.round(parseFloat(getComputedStyle(e).borderTopLeftRadius) * k)]; };
  const row = box(q('.acira-sidebar .sb-tab[aria-current=true]') || q('.acira-sidebar .sb-tab')), tile = box(q('.acira-sidebar .sb-app'));
  return { dpr: k, row: row ?? [Math.round(224 * k), Math.round(32 * k), Math.round(8 * k)], tile: tile ?? [Math.round(68 * k), Math.round(40 * k), Math.round(6 * k)] };
}
export const sizesKey = (s: Sizes) => `${s.dpr}|${s.row[1]}|${s.row[2]}|${s.tile[0]}|${s.tile[1]}|${s.tile[2]}`;

/** The whole stylesheet for one template at these sizes: the layer with each picture in its rule, then the pack's variables. `light`: the pictures lit for Acira's Light
 *  appearance (bake's Light derivation, LIGHT-TABS); the layer and its rules are the same. */
export async function templateCss(name: string, sizes: Sizes = DEFAULT_SIZES, light = false): Promise<string> {
  const pack = (light && DAY_PACKS[name]) || PACKS[name]; if (!pack) throw new Error('no template named ' + name);
  const entry = templateNamed(name), checked = checkPack(pack, light);
  const pictures = bake(checked.values, sizes, { texture: !!entry?.texture, mottle: entry?.mottle ? await mottleField() : null }, light), rand = seeded(3).next, urls: Record<string, string> = {};
  for (const [id, p] of Object.entries(pictures)) urls[id] = `url("${dataUrl(await encodePng(p.w, p.h, toBytes(p, rand, id === '--tpl-img-frame' ? 6 : 0)))}")`;
  // the grain's strength along the side light (bake's grainMask: less where lit); plain rounding, so the others' dither is the one they always had
  const g = grainMask(checked.values); urls['--tpl-img-grain'] = `url("${dataUrl(await encodePng(g.w, g.h, toBytes(g, null)))}")`;
  // the shipped texture tile (bake.py's own, 96 points: 2x for a pixel ratio of 1.5 or more, else 1x), shown at its own size as the layer lays it
  if (entry?.texture) urls['--tpl-img-texture'] = `url("/templates/${name}/texture${light ? '-light' : ''}@${sizes.dpr >= 1.5 ? 2 : 1}x.png")`;
  // the Favorite tiles at rest: the texture at half its depth (shipped by the add step beside the full one); a pack with no texture has none at rest either
  urls['--tpl-img-texture-rest'] = entry?.texture ? `url("/templates/${name}/texture-rest${light ? '-light' : ''}@${sizes.dpr >= 1.5 ? 2 : 1}x.png")` : 'none';
  return siteBlock(LAYER, false).replace(/var\((--tpl-img-[a-z-]+)\)/g, (_, id: string) => urls[id] ?? 'none') + '\n' + varsRule(checked) + (entry ? '\n' + wordsRule(name, sidebarWords(pictures['--tpl-img-frame']!, frameColours(withDayFrame({ ...entry.settings, template: entry.name }, light) as Parameters<typeof frameColours>[0]), !light), !light) : '') + '\n' + lampsLine(pictures['--tpl-img-frame']!, light);
}

/** What the root component gives the engine: put the stylesheet in, and the cache to keep it for the next start. */
export interface SheetRecord { name: string; version: string; sizes: string; css: string; light?: boolean }
export interface Host { setCss: (css: string) => void; save: (entry: SheetRecord) => void; cached: (light: boolean) => { name: string; version: string; sizes: string } | null }
/** Starts a template's engine: bakes (unless the cached sheet is for this build and these sizes), runs the follow script and keeps data-template-still in step with battery saver. Returns stop. */
/** The sheet of a theme for this window's sizes, made without showing it (the theme's reveal, MORPH 1: the look is complete before the motion starts). */
export async function prepareSheet(name: string, light = false): Promise<SheetRecord> {
  const sizes = measure();
  return { name, version: VERSION, sizes: sizesKey(sizes), css: await templateCss(name, sizes, light), light };
}
/** `light`: Acira is in its Light appearance. The other appearance's sheet is baked too, once the shown one is in and the window is idle, so a switch between
 *  them swaps the sheet in one frame and never bakes during it. */
export function startEngine(name: string, host: Host, light = false): () => void {
  let live = true, baking = 0, timer = 0, battery: (EventTarget & { charging: boolean; level: number }) | null = null;
  const root = document.documentElement;
  let other = 0;
  const fresh = (look: boolean, key: string) => { const have = host.cached(look); return !!have && have.name === name && have.version === VERSION && have.sizes === key; };
  const rebake = async () => {
    const sizes = measure(), key = sizesKey(sizes);
    if (!fresh(light, key)) {
      const mine = ++baking, css = await templateCss(name, sizes, light);
      if (!live || mine !== baking) return;
      host.setCss(css); host.save({ name, version: VERSION, sizes: key, css, light });
    }
    // the other appearance's sheet, when the window is idle (kept, never shown here)
    window.clearTimeout(other);
    other = window.setTimeout(() => { if (live && !fresh(!light, key)) void templateCss(name, sizes, !light).then(css => { if (live) host.save({ name, version: VERSION, sizes: key, css, light: !light }); }, () => undefined); }, 2000);
  };
  // the sizes change with the pixel ratio (another display) or the interface's size: look again when the window settles after a resize
  const resized = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { if (live) void rebake(); }, 600); };
  const still = () => { if (batterySaverOn(battery)) root.setAttribute('data-template-still', ''); else root.removeAttribute('data-template-still'); };
  void rebake();
  // once more when the window has settled: at a start the sidebar's rows may not be there yet, and the first bake then used the usual sizes (it bakes again only if they differ)
  const settle = window.setTimeout(() => { if (live) void rebake(); }, 1500);
  window.addEventListener('resize', resized);
  const stopFollow = startFollow();
  void (navigator as unknown as { getBattery?: () => Promise<EventTarget & { charging: boolean; level: number }> }).getBattery?.().then(b => {
    if (!live) return; battery = b; still(); b.addEventListener('levelchange', still); b.addEventListener('chargingchange', still);
  }).catch(() => undefined);
  return () => {
    live = false; window.clearTimeout(timer); window.clearTimeout(settle); window.clearTimeout(other); window.removeEventListener('resize', resized); stopFollow();
    if (battery) { battery.removeEventListener('levelchange', still); battery.removeEventListener('chargingchange', still); }
    root.removeAttribute('data-template-still');
  };
}
