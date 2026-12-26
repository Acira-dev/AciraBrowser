// SPDX-License-Identifier: AGPL-3.0-only
/* The Acira box remembers corrections as COUNTS ONLY (80-agent-ux.md §2.2 "How an override is remembered"): per profile, per rule id and direction,
 * the times of the last flips. Never the text. Private and Tor windows record nothing. Nothing changes silently: R10's question threshold rises
 * from 3 to 6 words after 3 flips of an R10 guess to Search within 14 days. ("When Acira is unsure: Ask" is the Settings > Acira > Behaviour row behaviour.unsureGoesTo, read by the box through features/settings/behaviour.ts; the old localStorage flag and its hint are gone.) */
import type { BoxMode, IntentRule } from './inputIntent';

const WINDOW_MS = 14 * 24 * 3600 * 1000, KEY = 'acira.box.corrections.v1:';
type Store = Record<string, number[]>;
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
const storage = (): Storage | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
function read(profileId: string, now: number, store = storage()): Store {
  try {
    const raw = JSON.parse(store?.getItem(KEY + profileId) || '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Store = {};
    for (const [key, list] of Object.entries(raw as Record<string, unknown>)) if (/^R\d{1,2}:[a-z]+>[a-z]+$/.test(key) && Array.isArray(list)) out[key] = list.filter((at): at is number => typeof at === 'number' && now - at < WINDOW_MS).slice(-10);
    return out;
  } catch { return {}; }
}

/** The person changed the box's guess `from` (made by `rule`) to `to`. Only counts are kept. */
export function noteCorrection(profileId: string | undefined, rule: IntentRule, from: BoxMode | 'idle', to: BoxMode, privateMode: boolean, now = Date.now(), store = storage()) {
  if (!profileId || privateMode || !store || from === to || from === 'idle' || rule === 'R0') return;
  const data = read(profileId, now, store), key = `${rule}:${from}>${to}`;
  data[key] = [...(data[key] ?? []), now].slice(-10);
  try { store.setItem(KEY + profileId, JSON.stringify(data)); } catch { /* full or blocked: nothing is learned */ }
}
/** Words an interrogative-start question needs (R10): 3 (audit 99 BOX-1 rule 7), or 6 once the person turned an R10 guess into Search 3 times in 14 days. */
export function questionWords(profileId: string | undefined, privateMode: boolean, now = Date.now(), store = storage()): number {
  if (!profileId || privateMode) return 3;
  return (read(profileId, now, store)['R10:ask>search']?.length ?? 0) >= 3 ? 6 : 3;
}

/** BOX-2: the "Tab switches" hint shows while the box has text, until the person has pressed Tab in it once in this profile. A per-viewer convenience (localStorage), never a setting. */
const TAB_USED = 'acira.box.tabUsed.v1:';
export function tabUsedBefore(profileId: string | undefined, store = storage()): boolean {
  if (!profileId) return false;
  try { return store?.getItem(TAB_USED + profileId) === '1'; } catch { return false; }
}
export function noteTabUsed(profileId: string | undefined, privateMode: boolean, store = storage()) {
  if (!profileId || privateMode) return;
  try { store?.setItem(TAB_USED + profileId, '1'); } catch { /* blocked: the hint simply stays */ }
}
