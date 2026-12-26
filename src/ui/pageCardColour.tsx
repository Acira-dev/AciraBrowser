import { useEffect, useLayoutEffect, useState } from 'react';
import type { ServiceRequest, ServiceResult } from '../runtime/types';
import { runtime } from '../runtime/client';
import { usePageBlank } from './chromeEdge';
import '../styles/page-card-colour.css';

/** Beta 15 (K24 follow-up): the card the interface draws where a website stands wears the page's own colour.
 *  In a glide (the sidebar opening or closing, a layout switch) the card is seen wherever the page's own view has not arrived yet. In its sheet colour that was a band of
 *  another colour beside the page: 27 px of charcoal beside a white page while the sidebar opened with the side chat open (dark), a light strip beside a dark page at the
 *  sidebar's edge (Light). Main already gives the page's VIEW the page's own canvas colour, or the white canvas (desktop/page-backing.cjs); it tells the interface the same
 *  colour for a tab (a `page-colour` event when it changes, the service `page.colour` when asked), and the card of that tab takes it.
 *  Where nothing is told (no answer yet, a New Tab page, a private page behind its veil, a browser that does not answer) the card keeps its sheet colour, as before. */
type PageColourEvent = { type: 'page-colour'; tabId: string; colour: string | null };
type PageColourRequest = { type: 'page.colour'; tabId: string };
type PageColourResult = ServiceResult & { pageColour?: string | null };

const HEX = /^#[0-9a-f]{6}$/i;
/** Only a plain opaque colour is ever put on the card; anything else is "nothing told". */
export const cardColour = (value: unknown): string | null => (typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : null);

const KEPT = 200;
const known = new Map<string, string | null>();
const listeners = new Set<() => void>();
let listening = false;
const keep = (tabId: string, colour: string | null) => { known.delete(tabId); known.set(tabId, colour); if (known.size > KEPT) known.delete(known.keys().next().value as string); };
function listen(): void {
  if (listening) return;
  listening = true;
  try {
    runtime.subscribeBrowser(event => {
      const told = event as unknown as PageColourEvent;
      if (!told || told.type !== 'page-colour' || typeof told.tabId !== 'string') return;
      keep(told.tabId, cardColour(told.colour));
      listeners.forEach(listener => listener());
    });
  } catch { listening = false; }
}

/** The colour main has told for this tab's page ("#rrggbb"), or null while nothing is told. Asked once for the tab in front, then kept up to date by main's events. */
export function usePageCardColour(tabId: string | undefined, native: boolean): string | null {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!tabId || !native) return;
    listen();
    let alive = true;
    const on = () => { if (alive) redraw(n => n + 1); };
    listeners.add(on);
    void runtime.service({ type: 'page.colour', tabId } satisfies PageColourRequest as unknown as ServiceRequest).then(result => {
      if (!alive) return;
      const colour = cardColour((result as PageColourResult | undefined)?.pageColour);
      if (known.get(tabId) !== colour || !known.has(tabId)) { keep(tabId, colour); on(); }
    }, () => { /* a browser that does not answer: the sheet colour stays */ });
    return () => { alive = false; listeners.delete(on); };
  }, [tabId, native]);
  return tabId && native ? known.get(tabId) ?? null : null;
}

/** Puts the colour on the page's card (`.page-content`), as a custom property and a mark the stylesheet reads (styles/page-card-colour.css). It renders nothing: the card is the
 *  app's own element, and only these two things on it are this component's.
 *  Until a new view's page has drawn its first content (main's `page-blank`, the same word that shows the waiting surface: ui/PageLoading.tsx) the card is not marked: there is no page
 *  to match yet, and what stands there is the waiting surface's (in Light a new view was told the white canvas at the navigation's start, so the card went white under it; in dark the
 *  first-paint cover already kept it unmarked). From the first content on, the card wears the page's colour. */
export function PageCardColour({ tabId, native }: { tabId: string | undefined; native: boolean }) {
  const told = usePageCardColour(tabId, native), blank = usePageBlank(tabId ?? ''), colour = blank ? null : told;
  useLayoutEffect(() => {
    const card = document.querySelector<HTMLElement>('.browser-body > .page-area > .page-content');
    if (!card) return;
    // the card, and the page area that holds it: the area has the sheet's fill too, and in the sidebar's slide its picture runs a few px ahead of the card's at the sidebar's edge
    // (filmed, Light with a dark page: an 8 px light strip there for two frames); the stylesheet lets the area wear the colour only while no side chat stands in it
    const marked = [card, card.parentElement].filter((el): el is HTMLElement => el instanceof HTMLElement);
    for (const el of marked) {
      if (colour) { el.style.setProperty('--page-own', colour); el.setAttribute('data-own-colour', ''); }
      else { el.style.removeProperty('--page-own'); el.removeAttribute('data-own-colour'); }
    }
    return () => { for (const el of marked) { el.style.removeProperty('--page-own'); el.removeAttribute('data-own-colour'); } };
  }, [colour, tabId, native]);
  return null;
}

/** For tests: forget everything told. */
export function forgetPageCardColours(): void { known.clear(); }
