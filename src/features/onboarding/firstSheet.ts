// SPDX-License-Identifier: AGPL-3.0-only
import { useSyncExternalStore } from 'react';

/** What the New Tab page needs to know about "Make it yours" (MakeItYours.tsx), the sheet over the first tab after setup: whether an offer of the page's own has to wait for it (one card at a time),
 *  and whether it stands there now (the picture's line lies under its foot). Of this window only; nothing is stored. */
let holds = 0, sheet = false;
const listeners = new Set<() => void>(), tell = () => listeners.forEach(fn => fn());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** The page's offers wait until every hold is let go (each one once). */
export function holdOffers(): () => void {
  let on = true;
  holds++; tell();
  return () => { if (!on) return; on = false; holds--; tell(); };
}
export function setSheetStands(on: boolean): void { if (sheet !== on) { sheet = on; tell(); } }

export const useOffersWait = (): boolean => useSyncExternalStore(subscribe, () => holds > 0, () => false);
export const useSheetStands = (): boolean => useSyncExternalStore(subscribe, () => sheet, () => false);
