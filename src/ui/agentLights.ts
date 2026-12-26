import { chatTabKey, isChatTabKey, type AgentLiveState, type AgentTab, type AgentTabs } from './agentTabs';

/** 100 section 4 (founder, 18 Nov: "oversized", "so blue", "flashing, not different"): the agent's lights are the browser's own tab loader, 14 px, round dots at .7 of the cell on a 2x backing store, ink on
 *  the surface, in every state and both themes: no plate, no chip, no ring. A 5x5 matrix whose UNLIT dots are drawn as a faint grid (ink at .16 light / .20 dark: a footprint of 1.36:1 / 1.5-1.7:1, not a grey slab)
 *  and whose LIT dots are the surface's primary ink; the accent is for "needs you" only, and in that state the whole grid wears it (the unlit dots at LIGHTS.needsGrid, the beat reaching the full accent). The numbers live here, in one place.
 *  Before: 18 px whole-pixel squares with the grid at .54 / .50 (lit against unlit only 4:1 and 3:1: a grey slab that barely flickered) and a whole accent wash for needs you. */
export const LIGHTS = Object.freeze({
  /** Edge of the matrix in CSS px: the browser's tab loader (App.tsx chipIcon, sidebar rows, TabSwitcher) is 14 px; the toolbar glyph box is 16, the address button 24. One size everywhere so the three read alike. */
  size: 14,
  /** Alpha of the ink for dots that are not lit, per theme (the CSS variable --dm-unlit in agent-presence.css carries it to the canvas). ONE value for the whole product (founder, 21 Nov: the toolbar button's
   *  unlit dots were dark and heavy next to the Chats menu's, which "reads well"): the agent view's rows and menus (ui/matrixTone.ts toneColors) and the toolbar draw the same grid. */
  unlitLight: 0.085,
  unlitDark: 0.085,
  /** "Needs you" (visual QA, 21 Nov: between beats it read as a plain ink grid, so the state was missed at a glance): the WHOLE grid is the accent for as long as the state lasts. The beats are a change of brightness
   *  (the lit dots go to the full accent), never the accent switching on and off: the unlit dots are drawn in the accent at this share, the centre dot is held lit (DotMatrix presets.needsYou). Reduce motion: the
   *  same steady accent grid, one still frame of the beat. */
  needsGrid: 0.16,
  /** Nothing else rests at a floor: in every other state the unlit grid is the ink at the levels above. */
  needsFloor: 0,
  /** The most urgent state wins on the Acira button and the Acira tab (26.5). */
  urgency: Object.freeze(['needs', 'control', 'checking', 'working'] as const),
});

/** A computed text colour as [r, g, b, alpha] (0-255): rgb()/rgba(), and the colour(srgb ...) form the browser gives a colour that was mixed (a muted row's text is a mix: it read as "unknown" here and the sign fell back to the light theme's dark ink, nearly invisible on a dark sidebar). */
export const parseRgb = (value: string): [number, number, number, number] | null => {
  const text = value.trim(), match = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(text);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
  const mixed = /^color\(\s*(?:srgb|srgb-linear|display-p3)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(text);
  if (!mixed) return null;
  // the row dims its own text with that alpha; the sign keeps the ink at full strength (as it always did in light, where the fallback ink was opaque)
  return [Math.round(Number(mixed[1]) * 255), Math.round(Number(mixed[2]) * 255), Math.round(Number(mixed[3]) * 255), 1];
};
const FALLBACK_INK: [number, number, number, number] = [37, 38, 43, 1];
/** The lit and unlit colours of the agent's lights: the grid is ALWAYS drawn, at `unlit` of the surrounding ink, in every tone; lit is the ink, or the accent for needs you (tone accent). */
export function lightsColors(tone: string, textColor: string, accent: string, unlit: number): [string, string] {
  const ink = parseRgb(textColor) ?? FALLBACK_INK, a = Number.isFinite(unlit) ? Math.min(1, Math.max(0, unlit)) : LIGHTS.unlitLight;
  const grid = `rgba(${ink[0]},${ink[1]},${ink[2]},${+(ink[3] * a).toFixed(3)})`;
  if (tone === 'accent') {
    // needs you: lit = the accent, unlit = the accent at LIGHTS.needsGrid, so the accent is on for the whole state and the beat is brightness only
    const hex = /^#([0-9a-f]{6})$/i.test(accent.trim()) ? accent.trim() : '#3b6eea', n = parseInt(hex.slice(1), 16);
    return [hex, `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${LIGHTS.needsGrid})`];
  }
  return [`rgba(${ink[0]},${ink[1]},${ink[2]},${ink[3]})`, grid];
}

/** WCAG contrast of two sRGB colours (tests and the measuring harness). */
export function contrastRatio(a: readonly number[], b: readonly number[]): number {
  const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  const lum = (p: readonly number[]) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
  const hi = Math.max(lum(a), lum(b)), lo = Math.min(lum(a), lum(b));
  return (hi + 0.05) / (lo + 0.05);
}
/** `ink` laid over `surface` at `alpha` (what the screen shows for a dot that is only partly opaque). */
export const over = (ink: readonly number[], surface: readonly number[], alpha: number): number[] => [0, 1, 2].map(i => Math.round(surface[i] + (ink[i] - surface[i]) * alpha));

/** The tabs a run holds (the entries main keys apart for the Acira chat tabs describe a run already counted there). */
const held = (tabs: AgentTabs | undefined): AgentTab[] => Object.entries(tabs ?? {}).filter(([key]) => !isChatTabKey(key)).map(([, tab]) => tab);
/** The most urgent state of the window's runs, from main's per-tab map and counts: needs you > you have a tab > the investigator checks > Acira works; a run that just ended is a check
 *  for the 4 s main keeps it. undefined when nothing is live. `awaiting` counts runs that wait for the person AND runs whose tab the person holds (main's counts), so the tabs that say
 *  "control" are taken out of it before it is read as "needs you". */
export function mostUrgentState(counts: { running?: number; awaiting?: number } | undefined, tabs: AgentTabs | undefined): AgentLiveState | 'done' | undefined {
  const states = held(tabs).map((tab: AgentTab) => tab.state);
  const control = states.filter(state => state === 'control').length, needsTabs = states.filter(state => state === 'needs').length;
  const awaiting = Math.max(0, Number(counts?.awaiting) || 0), running = Math.max(0, Number(counts?.running) || 0);
  if (needsTabs > 0 || awaiting - control > 0) return 'needs';
  if (control > 0) return 'control';
  if (states.includes('checking')) return 'checking';
  if (running > 0 || states.includes('working')) return 'working';
  return states.includes('done') ? 'done' : undefined;
}
/** How many runs wait for the person (not the ones whose tab the person holds). */
export function needsCount(counts: { awaiting?: number } | undefined, tabs: AgentTabs | undefined): number {
  const control = held(tabs).filter(tab => tab.state === 'control').length;
  return Math.max(0, (Number(counts?.awaiting) || 0) - control);
}

/** UX pass FA (U2-16, replaces 26.5's "every Acira tab shows the most urgent state of the window"): an Acira (chat) tab shows the state of ITS OWN chat's run, and main names it (desktop/agent/agent-main.cjs tabsFor adds
 *  the window's chat page tabs, by the chat each one holds). A chat whose run ended shows the idle mark, so the one live tab can be told from the finished ones; the toolbar button and the lights in the address field
 *  still say the most urgent state of the window (mostUrgentState). Kept as the one place the strip and the sidebar rows read the map through: it returns the map as main sent it. */
export function withAcirTabs(tabs: AgentTabs, chatTabIds: readonly string[]): AgentTabs {
  let out: Record<string, AgentTab> | undefined;
  for (const id of chatTabIds) {
    const own = tabs[chatTabKey(id)];
    if (own && !tabs[id]) (out ??= { ...tabs })[id] = own;
  }
  return out ?? tabs;
}
/** A chat page (acira://chat): the Acira tab. */
export const isChatPage = (url: string | undefined): boolean => typeof url === 'string' && url.toLowerCase().startsWith('acira://chat');
