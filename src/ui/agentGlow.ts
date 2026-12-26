/** The agent's working glow (.scratch/council/96-native-agent-design.md §4.6): the music card's aura (ui/nowPlayingAura.ts) made for a
 * whole page, as pure maths so it can be tested. The browser draws it in its own click-through window above the page
 * (desktop/agent/glow-window.cjs + src/agentGlow/glowPage.ts), never inside the page, so it is never in the agent's screenshots,
 * the recording or approval frames.
 *
 * 100 section 6: two parts. (1) the bottom band, the card's kernel unchanged in shape, 168 px of field (the card's 72), x1.5 light, top 48 px fading, with the
 * card's lit 1 px bottom edge; (2) a matching TOP band at about 60 % of the bottom one (120 px, the palette reversed, its own clock offset so it never mirrors the
 * bottom), with its own lit 1 px edge at the top. No rim round the four edges, no side or top blooms (removed 18 Nov: "trash"). */

import { paletteFromColor } from './nowPlayingPalette';

/** The bottom band: 168 px of field with crests 2.8x the card's, so the light reads up to ~110 px above the bottom edge (founder: "much more
 * glowy"); x1.5 light; the top 48 px fade out. KEPT. */
export const GLOW = { height: 168, crest: 2.8, fade: 48, gain: 1.5 } as const;
/** The top band (100 section 6): a second kernel, 120 px, crest 2.0, fade 40, gain 1.0; its palette is the bottom's reversed, its clock runs `phase` seconds ahead (so it never mirrors the
 * bottom), and its opacity is `share` (about 60 %) of the bottom band's level. */
export const GLOW_TOP = { height: 120, crest: 2.0, fade: 40, gain: 1.0, share: .6, phase: 7.3 } as const;
/** The lit edge of each band: 1 px (the card's `.np-edge`), feathered at both ends by this mask (the same gradient the card uses). */
export const GLOW_EDGE = { height: 1, mask: 'linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent)' } as const; // i18n-ignore: CSS
/** State eases (ms): the light sinks and dims like the music card's pause; done fades out; Stop is quick. */
export const GLOW_EASE = { pause: 1000, done: 600, stopped: 200, enter: 600, heartbeat: 1600, cursorGlide: 160, cursorFade: 2000 } as const;

export type GlowMode = 'working' | 'needs' | 'control' | 'done' | 'stopped' | 'off';

/** The music card's neutral light (components/sidebar/NowPlaying.tsx NEUTRAL_AURA), used when a site has no colour of its own. */
export const NEUTRAL_GLOW = ['oklch(.74 .012 270)', 'oklch(.74 .01 250)', 'oklch(.74 .012 270)', 'oklch(.74 .01 250)'];
/** The accent family when the finish's accent is a grey (the Silver finish): Acira's own blue. */
const ACCENT_FALLBACK = '#3b6eea';

const hex = (v: unknown): string | null => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null;

/** The four lights of the accent family (the "needs you" colours, and the light a site with no colour is lifted toward). */
export function accentFamily(accent: string | null | undefined): string[] {
  return paletteFromColor(hex(accent)) ?? (paletteFromColor(ACCENT_FALLBACK) as string[]);
}

/** Four lights from the site's colour (the same colour the tab glow uses, `siteColor` from main) mixed with the finish's accent family:
 * the site's own hues at the band's ends and middle, the accent's at 60 %. No site colour: the neutral light with the accent's at 40 % and 60 %. */
export function glowPalette(siteColor: string | null | undefined, accent: string | null | undefined): string[] {
  const site = paletteFromColor(hex(siteColor)), family = accentFamily(accent);
  if (site) return [site[0], site[1], family[2], site[3]];
  return [NEUTRAL_GLOW[0], family[1], family[2], NEUTRAL_GLOW[3]];
}

/** Over a LIGHT page the kernel's light (laid normally: bright, pale colours, made to be added over dark) would vanish into white, so it is
 * re-toned in place: the same hue, more saturated and deeper, a little more opaque. A dark page keeps the kernel's light as it is. */
export const LIGHT_TONE = { saturate: 1.9, deepen: .7, alpha: 1.6 } as const;
export function toneForLight(data: Uint8ClampedArray): void {
  const { saturate: s, deepen: k, alpha: ka } = LIGHT_TONE;
  for (let o = 0; o < data.length; o += 4) {
    const a = data[o + 3]; if (!a) continue;
    const r = data[o], g = data[o + 1], b = data[o + 2], l = .2126 * r + .7152 * g + .0722 * b;
    data[o] = (l + (r - l) * s) * k; data[o + 1] = (l + (g - l) * s) * k; data[o + 2] = (l + (b - l) * s) * k; data[o + 3] = a * ka;
  }
}

/** The light's multipliers per mode at clock `t` (seconds): the band level (both bands) and the edge level. Needs you: the breath slows to the 1.6 s heartbeat (.82 + .18 cos) and the edges are 20 %
 * brighter on it; with reduced motion there is no beat: the level holds at .9. */
export function modeLevels(mode: GlowMode, t: number, reduced = false): { band: number; edge: number } {
  if (mode === 'needs') { const beat = reduced ? .9 : .82 + .18 * Math.cos(2 * Math.PI * t * 1000 / GLOW_EASE.heartbeat); return { band: beat, edge: 1.2 * beat }; }
  return { band: 1, edge: 1 };
}

/** Where the person's held click or key sends them: the guard toast copy (fixed, never from the page or the model). */
/** The words of the pill and the toast in English: only the fallback. Main sends the interface language's words with every message (desktop/agent/glow-window.cjs, `texts`). */
export const GLOW_TEXTS_EN = { toast: 'The agent is using this tab.', take: 'Take over', waiting: 'Waiting for you', checking: 'Acira is checking an action', controlled: 'Controlled by agent', review: 'Review', chat: 'Go to chat', stop: 'Stop', doLook: 'Looking', doClick: 'Clicking', doType: 'Typing', doChoose: 'Choosing' } as const; // i18n-ignore
export type GlowTexts = { [K in keyof typeof GLOW_TEXTS_EN]: string };
export const GUARD_TOAST = { text: GLOW_TEXTS_EN.toast, action: GLOW_TEXTS_EN.take } as const;
