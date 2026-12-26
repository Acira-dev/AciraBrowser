import { PALETTE_HUES, hueDistance } from './groupAutoColor';
import type { IconColor } from './siteIconColor';
import type { TabGroupColor } from '../runtime/types';

/** Round 101 (UI-8, founder 21 Nov evening): the colour of an agent tab group.
 *
 *  The browser's own groups wear one of its palette colours (runtime/tabGroups.ts TAB_GROUP_COLORS, drawn by the strip, the sidebar and the Mini rail from the group's `color`). An agent group
 *  wears one of them too, so it always sits in the browser's design, but the colour is not picked by the person: it follows what is open in the group. Pure: icons in, a palette colour out;
 *  `useAgentGroupColors` (ui/useAgentGroupColors.ts) reads the icons the browser already holds (ui/siteIconColor.ts: no fetch) and writes the answer to the group.
 *
 *  - The site most of the group's pages are on decides (ties: the page the person used last); its icon's dominant hue is mapped to the nearest colour of the palette below, never painted raw.
 *  - An icon with no real colour (black, white, grey: GitHub's cat) or no page open yet gives a stable pseudo-random colour seeded by the chat id, so the same chat always wears the same colour.
 *  - Status is never carried by the group colour: needs you, working and the rest live on the glyph (the dot matrix) and the tab. So the palette leaves out every colour that could be read as one of
 *    those signals next to it (AGENT_GROUP_SKIPPED), and grey (the neutral).
 *  - Hysteresis (settleAgentColor): a new colour is shown only after it has been the answer for DWELL_MS, and not within HOLD_MS of the last change, so pages loading or closing never flicker it. */

/** The palette colours an agent group may wear, in a fixed order (it breaks ties between two equally near hues). */
export const AGENT_GROUP_COLORS = ['orange', 'yellow', 'green', 'cyan', 'purple'] as const satisfies readonly TabGroupColor[];
export type AgentGroupColor = (typeof AGENT_GROUP_COLORS)[number];

/** The palette colours an agent group never wears, and why (status is never carried by the group colour). */
export const AGENT_GROUP_SKIPPED: Readonly<Record<string, string>> = Object.freeze({
  red: 'the colour of an error, a block or Stop',
  pink: 'a red-pink: reads as red at a glance on the strip',
  blue: "the browser's accent, which is the colour of \"needs you\" on the glyph and the tab",
  grey: 'the neutral: an agent group always has a colour of its own',
});

export const isAgentGroupColor = (value: unknown): value is AgentGroupColor => (AGENT_GROUP_COLORS as readonly unknown[]).includes(value);

/** The allowed palette colour nearest to a hue (OKLCH degrees, the sidebar folders' own scale: PALETTE_HUES); ties go to the earlier colour of AGENT_GROUP_COLORS. */
export function agentColorForHue(hue: number): AgentGroupColor {
  let best: AgentGroupColor = AGENT_GROUP_COLORS[0], bestDistance = Infinity;
  for (const color of AGENT_GROUP_COLORS) {
    const distance = hueDistance(hue, PALETTE_HUES[color] as number);
    if (distance < bestDistance - 1e-9) { best = color; bestDistance = distance; }
  }
  return best;
}

/** FNV-1a 32 bit: the same text always gives the same number (desktop/agent/browser-host.cjs seeds a new group's colour with the same function; tests/agent-group-color.test.ts checks they agree). */
export function seedHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
  return hash >>> 0;
}
/** The colour of a group with nothing coloured open, from the chat it belongs to. */
export const seededAgentColor = (chatId: string): AgentGroupColor => AGENT_GROUP_COLORS[seedHash(String(chatId)) % AGENT_GROUP_COLORS.length];

/** One page of the group, as the vote sees it. `color`: its icon's colour; null = no real colour; undefined = not read yet. `recency`: larger = used more lately. */
export interface AgentPage { site: string; color: IconColor | null | undefined; recency: number }

export interface AgentColorChoice {
  /** The colour the group's pages call for (the seeded one when they call for none). */
  target: AgentGroupColor;
  /** Where it came from: the open pages, or the seed (no page, or the deciding site's icon has no colour). */
  source: 'pages' | 'seed';
  /** True while the deciding site's icon is still being read: nothing should change yet. */
  pending: boolean;
  /** The site that decided, if any. */
  site?: string;
}

/** The site most of the pages are on (ties: the one holding the most recently used page, then the first seen). A page of a site counts once per page. */
export function dominantSite(pages: readonly AgentPage[]): { site: string; color: IconColor | null | undefined } | null {
  const bySite = new Map<string, { site: string; count: number; recency: number; color: IconColor | null | undefined; order: number }>();
  pages.forEach((page, order) => {
    const known = bySite.get(page.site) ?? { site: page.site, count: 0, recency: -Infinity, color: undefined as IconColor | null | undefined, order };
    known.count++; known.recency = Math.max(known.recency, page.recency);
    // pages of one site share an icon: take the most vivid reading; a real colour beats "none", and "none" beats "not read yet"
    if (page.color && (!known.color || page.color.c > known.color.c)) known.color = page.color;
    else if (page.color === null && known.color === undefined) known.color = null;
    bySite.set(page.site, known);
  });
  const ranked = [...bySite.values()].sort((a, b) => b.count - a.count || b.recency - a.recency || a.order - b.order);
  return ranked[0] ? { site: ranked[0].site, color: ranked[0].color } : null;
}

/** What the group's pages call for. */
export function chooseAgentColor(chatId: string, pages: readonly AgentPage[]): AgentColorChoice {
  const top = dominantSite(pages), seed = seededAgentColor(chatId);
  if (!top) return { target: seed, source: 'seed', pending: false };
  if (top.color === undefined) return { target: seed, source: 'seed', pending: true, site: top.site };
  if (top.color === null) return { target: seed, source: 'seed', pending: false, site: top.site };
  return { target: agentColorForHue(top.color.h), source: 'pages', pending: false, site: top.site };
}

/** A colour must have been the answer this long before it is shown (icons finish loading, pages settle). */
export const DWELL_MS = 600;
/** After a change the colour holds at least this long (pages opening one after another never make it walk through every colour). */
export const HOLD_MS = 1400;

export interface SettleState { shown: AgentGroupColor; candidate: AgentGroupColor | null; since: number; changedAt: number }
export const startSettle = (shown: AgentGroupColor, now: number): SettleState => ({ shown, candidate: null, since: now, changedAt: now - HOLD_MS });

/** One step of the hysteresis: the state after seeing `choice` at `now`, and when to look again (ms from now; null = nothing is waiting). Never mutates. */
export function settleAgentColor(state: SettleState, choice: Pick<AgentColorChoice, 'target' | 'pending'>, now: number): { state: SettleState; wait: number | null } {
  if (choice.pending || choice.target === state.shown) return { state: state.candidate ? { ...state, candidate: null } : state, wait: null };
  const since = state.candidate === choice.target ? state.since : now;
  const ready = Math.max(since + DWELL_MS, state.changedAt + HOLD_MS);
  if (now >= ready) return { state: { shown: choice.target, candidate: null, since: now, changedAt: now }, wait: null };
  return { state: { ...state, candidate: choice.target, since }, wait: Math.max(16, ready - now) };
}
