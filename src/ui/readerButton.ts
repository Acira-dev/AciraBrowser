import { useReducer, useRef } from 'react';
import type { TabSession } from '../runtime/types';
import { isWebsite } from '../runtime/newTabPage';

/** 14.6 (VAZZ, 26 Nov: "scooted inside or outside the address bar"): the Reader button at the right end of the address field. It is drawn only
 * for a page main found to be an article after its load (desktop/browser-services/readerable.cjs sets `tab.readable`), and while Reader is open.
 * It takes no room (it stands in the Copy link button's zero-width slot), so the address text and the field's other icons never move for it; the
 * text under it fades out (toolbar-controls.css, address-reader). */

/** One document, one answer: a plain #anchor is the same page; a #/route or #!route is another (readerable.cjs documentKey). */
export const readerDocument = (url: string): string => (/#(?![!/])/.test(url) ? url.slice(0, url.indexOf('#')) : url);

/** Whether the field offers Reader for this tab now. `open` = Reader is showing this tab's page. */
export function readerOffered(tab: Pick<TabSession, 'contentKind' | 'url' | 'error' | 'loading' | 'readable'>, open: boolean): boolean {
  if (!isWebsite(tab) || tab.error) return false;
  return open || (!tab.loading && !!tab.readable && readerDocument(tab.readable) === readerDocument(tab.url));
}

export interface ReaderPlace { tabId: string; kept: boolean; hovered: boolean }
/** Whether the button's place at the field's end is taken. The one thing that moves for it is the hover-only Copy link button, which stands one
 * place further in beside it; so while the pointer is on the address bar the place stays as it was (a page found readable then gets its button
 * as the pointer leaves, and a button that goes leaves its place empty until then): nothing ever moves under the pointer. A tab switch, and
 * Reader being open (the person's own doing, pressed state shown at once), take the place straight away. */
export function readerPlace(place: ReaderPlace, tabId: string, offered: boolean, open: boolean): boolean {
  if (place.tabId !== tabId || !place.hovered || open) place.kept = offered;
  place.tabId = tabId;
  return place.kept;
}

export function useReaderButton(tab: Pick<TabSession, 'id' | 'contentKind' | 'url' | 'error' | 'loading' | 'readable'>, open: boolean) {
  const place = useRef<ReaderPlace>({ tabId: tab.id, kept: false, hovered: false }), offered = readerOffered(tab, open), now = useRef(offered);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  now.current = offered;
  const kept = readerPlace(place.current, tab.id, offered, open);
  return {
    /** The button is drawn. */shown: kept && offered,
    /** What the bar carries for its CSS: the button is there, or its place is kept empty. */state: kept ? (offered ? 'on' as const : 'kept' as const) : undefined,
    // Neither re-renders anything unless the place has to change: the pointer crosses this bar all the time.
    enter: () => { place.current.hovered = true; },
    leave: () => { place.current.hovered = false; if (now.current !== place.current.kept) redraw(); },
  };
}
