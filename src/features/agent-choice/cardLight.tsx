// SPDX-License-Identifier: AGPL-3.0-only
/* R101 W-RULES A (the card light): the small plan-card icon in the message box's controls row, next to the mode chip, in all three composers (the side panel's, the chat page's and the New Tab
 * box's second row). It says, BEFORE Enter, whether a plan card will come first for the words being typed, and lets the person ask for one for this message only. What it shows is the engine's
 * own reading (packages/agent-core policy/card-light.ts: `taskIntent` on the person's own words, the chosen mode; pure, never page text); it decides nothing: the runtime reads the same words
 * again when they arrive, and the one thing the box can send is a request for MORE caution (`forceCard`, validated as the literal `true` by the core and by main). Shared by the browser's
 * New Tab box and the side panel (the panel imports the browser's source the way it imports every other shared part); the glyph and the strings are the browser's own (EditorGlyph, catalogs).
 * The core file is reached by a relative import: it is a pure module with a type-only import of the contracts, so no bundler alias is needed in either app. */
import { useEffect, useId, useMemo, useRef, useState, type ButtonHTMLAttributes } from 'react';
import { EditorShape } from '../../components/EditorGlyph';
import { useT, type MessageId } from '../../i18n';
import { cardLight, sendOptionsFor, type CardLight, type CardLightState } from '../../../packages/agent-core/src/policy/card-light';
import type { PostureId } from './names';
import './cardLight.css';

export { cardLight, sendOptionsFor };
export type { CardLight, CardLightState };

/** The light follows the words after this pause (never per keystroke); a click, a mode change and an emptied box apply at once. */
export const CARD_LIGHT_DEBOUNCE_MS = 120;

/** The light's tooltip and spoken label, one catalog message per state (the same ids in the browser's and the panel's catalogs: the panel reads the browser's). */
export const CARD_LIGHT_TIP: Record<CardLight['tip'], MessageId> = {
  lit: 'nt.cb.cardlight.lit',
  dim: 'nt.cb.cardlight.dim',
  forced: 'nt.cb.cardlight.forced',
  free: 'nt.cb.cardlight.free',
  free_on: 'nt.cb.cardlight.free_on',
  read_only: 'nt.cb.cardlight.read_only',
};

/** What the light shows for the words in the box, debounced; `forced` is the per-message flag (the person's click), `currentUrl` the page "this page" would mean (optional). */
export function useCardLight(draft: string, posture: PostureId, forced: boolean, currentUrl?: string): CardLight {
  const [seen, setSeen] = useState(draft);
  useEffect(() => {
    if (seen === draft) return;
    if (!draft.trim()) { setSeen(draft); return; } // an emptied box is reflected at once
    const timer = setTimeout(() => setSeen(draft), CARD_LIGHT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, seen]);
  return useMemo(() => cardLight(seen, posture, { forced, ...(currentUrl ? { currentUrl } : {}) }), [seen, posture, forced, currentUrl]);
}

/** The per-message flag goes when the words that had it are gone: the box had words and is empty now. (It also goes when the message is sent: the caller clears it there.) */
export function useClearWhenEmptied(draft: string, active: boolean, clear: () => void): void {
  const had = useRef(false), latest = useRef(clear);
  latest.current = clear;
  useEffect(() => {
    const has = draft.trim().length > 0;
    if (had.current && !has && active) latest.current();
    had.current = has;
  }, [draft, active]);
}

/** The icon: the browser's own Workflow glyph (a flow of steps = a plan, EditorGlyph's 16 grid: not the checklist the Rules button uses), with a solid dot at its corner while a card will come (so lit and dim differ by SHAPE, not by colour alone); struck through in Act freely (the strike and a cut around it fade in and out, `data-struck`). */
function CardGlyph() {
  const id = `cl${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  return <svg className="ed-editor-icon cl-glyph" width={16} height={16} viewBox="0 0 16 16" fill="currentColor" stroke="none" aria-hidden="true" focusable="false">
    <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16"><rect width="16" height="16" fill="#fff" /><circle className="cl-dotcut" cx="13.4" cy="2.6" r="2.9" fill="#000" /><path className="cl-cut" d="M2.5 13.5L13.5 2.5" stroke="#000" strokeWidth="3.6" strokeLinecap="round" fill="none" /></mask>
    <g mask={`url(#${id})`}><EditorShape name="Workflow" /></g>
    <path className="cl-strike" d="M2.5 13.5L13.5 2.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" fill="none" />
    <circle className="cl-dot" cx="13.4" cy="2.6" r="2.0" fill="currentColor" />
  </svg>;
}

type Rest = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'onClick' | 'className' | 'title' | 'children' | 'aria-label' | 'aria-pressed' | 'aria-disabled'>;

/** The button: a real <button type="button"> in the row's DOM order, a fixed 28px hit area (the host's stylesheet), aria-label = the state's sentence, aria-pressed = "a card comes first for this message".
 *  Lit under Ask first and Read only cannot be changed: aria-disabled, still focusable for the tooltip. */
export function CardLightButton({ light, onToggle, className, ...rest }: { light: CardLight; onToggle: () => void; className: string } & Rest) {
  const t = useT();
  const tip = t(CARD_LIGHT_TIP[light.tip]);
  const on = light.card;
  return <button {...rest} type="button" className={`${className} cl-light`} data-state={light.state} data-on={on || undefined} data-struck={light.state === 'free' || undefined}
    aria-label={tip} title={tip} aria-pressed={on} aria-disabled={light.clickable ? undefined : true} onClick={() => { if (light.clickable) onToggle(); }}>
    <CardGlyph />
  </button>;
}
