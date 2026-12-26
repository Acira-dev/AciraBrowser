import { useEffect } from 'react';
import { noelPrefs } from './noelSettings';
import { configure } from './winter/controller';
import { frostStrip } from './winter/frostStrip';
import type { Settings } from '../runtime/types';
import './noel.css';

/**
 * Noël, the opt-in Christmas theme (the design plan). This component renders nothing: it tells the page what the person chose
 * (`<html data-noel="sidebar|window|off">`, `data-noel-hat`), makes the frost the first time it is needed, and hands the choice to the snow's controller.
 * With the theme off there is no attribute, no canvas and no listener doing work: it costs what it cost before.
 */
const made: { dark?: boolean; light?: boolean } = {};
/** The frost picture of each appearance, once painted: the painting and its PNG (about 40 ms of script the first time, 12 Dec profile) is the part that can be done ahead. */
const pictures: { dark?: string; light?: string } = {};
const pictureOf = (dark: boolean): string => { const key = dark ? 'dark' : 'light'; return (pictures[key] ??= frostStrip(dark, 7)); };
/** Paint the frost ahead, while nothing moves (an idle moment): Noël's New Tab offer calls it while it is on screen, so "Turn it on" only adopts the ready rule and the first
 *  switch-on of a page has no 40 ms task in the frames of the card's own change (found in the 11 Dec frames: one 46 to 54 ms frame, the first switch-on only). */
export function warmFrost(dark: boolean): void {
  const key = dark ? 'dark' : 'light'; if (made[key] || pictures[key]) return;
  const run = () => { try { pictureOf(dark); } catch { /* painted when Noël starts instead */ } };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 3000 }); else setTimeout(run, 400);
}
/** The frost's rule for one appearance. 14.8: the picture is a data URL of some hundred thousand letters (the interface's policy draws data: pictures, not blob: ones); as a custom property on the root every plate that wears the
 * frost put the whole text into its own style again on EVERY style pass (the trace of a Mini switch's press: 16 ms a pass against 5 without the theme, five passes before the first moving frame). In a rule it is read once. */
export const frostRule = (dark: boolean, picture: string): string => `${dark ? '' : '.app[data-appearance=light] '}.noel-fx::before{background-image:url(${picture})}`;
/** The frost tile for one appearance, made once (about 20 ms), a task of its own so no frame waits for it. */
function ensureFrost(dark: boolean, done: () => void): void {
  const key = dark ? 'dark' : 'light'; if (made[key]) { done(); return; }
  setTimeout(() => {
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(frostRule(dark, pictureOf(dark))); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; made[key] = true; } catch { /* no frost: the snow and the tree still show */ }
    done();
  }, 0);
}
export function NoelRoot({ settings, dark }: { settings: Pick<Settings, 'noelOn' | 'noelSnow' | 'noelHat' | 'noelKeepSnowing' | 'reducedMotion'>; dark: boolean }) {
  const p = noelPrefs(settings), reduced = !!settings.reducedMotion;
  useEffect(() => {
    const root = document.documentElement;
    if (!p.on) {
      for (const name of ['data-noel', 'data-noel-hat', 'data-noel-frost', 'data-noel-new']) root.removeAttribute(name);
      configure({ on: false, snow: p.snow, dark, reduced, keep: p.keep }); return;
    }
    const first = !root.hasAttribute('data-noel');
    root.setAttribute('data-noel', p.snow);
    if (p.hat) root.setAttribute('data-noel-hat', ''); else root.removeAttribute('data-noel-hat');
    if (first) { root.setAttribute('data-noel-new', ''); window.setTimeout(() => root.removeAttribute('data-noel-new'), 1400); }
    configure({ on: true, snow: p.snow, dark, reduced, keep: p.keep });
    let live = true;
    ensureFrost(dark, () => { if (live) root.setAttribute('data-noel-frost', ''); });
    return () => { live = false; };
  }, [p.on, p.snow, p.hat, dark, reduced]);
  return null;
}
