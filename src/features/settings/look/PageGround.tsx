import { useEffect, useLayoutEffect } from 'react';
import type { BrowserSnapshot } from '../../../runtime/types';
import { frameAngleOf, frameMaterialOf } from '../../../runtime/ownColours';
import { pageFieldImage } from '../../../ui/frameField';
import { themeTokens } from '../../../ui/theme';
import { shopWorld, templateNamed, themePicture } from '../../../templates/catalog';
import { packReady } from '../../../ui/themePacks';
import { groundSource } from './groundSource';
import { Ground } from './Look';
import { nowDark } from './Window';

/* One look, one ground (review, N05 + N12, 23 Dec; the rule of 24 Dec, GROUND-RULE-2): every page of the browser's own (Settings, History, the private and Tor tabs, the error pages, the New Tab,
 * the full chat) lies on the same ground. This is THE token for it: put <PageGround state={state} /> as the first child of the page's root, give the root `position: relative` (or the class
 * `sx-on-ground`), and paint nothing of your own behind the words.
 *   A colour source is on (the person's own colours, one or a gradient, or a theme; groundSource.ts, the one place that says what the sources are): the soft field of it, under EVERY material.
 *   Glass, Matte and Glossy only decide whether the desktop shows through the window; the field is painted solid anyway (Look.tsx Ground, held to the words' contrast).
 *   No colour source: Glass is plain glass, the sidebar's and the side chat's surface, so the three read as one; nothing samples a painting, a photo or a profile picture (the founder, try 34: "if only the
 *   glass, then it only glasses it"). Matte and Glossy are the plain ground, the page's own colour (80 %, solid for Matte and Glossy: `.sx-ground[data-plain]`).
 *   A private or Tor window and less transparency: the plain ground whatever the source. Light and glow, and Ambient, never change the ground.
 * Its colours for words are the ones Settings reads: --au-1 (words) and --au-2 / --au-3 (quiet words), set by the stylesheet for light and dark. */
let holders = 0;
/** The page area paints nothing while at least one glass page is shown (several tabs may each hold one). `card`: a Light page on a dark frame (the deep finishes, deep colours of your own) is a light card on it,
 *  with an edge of its own like a website's, so the sidebar's light runs up to that edge and does not fade before it (site-glow.css fades it only for 'frame'). Set in the commit that shows the page, before
 *  it is painted: the wait's light card (page-loading.css) and the page area under it change in the same frame. */
function useFrameGround(on: boolean, card: boolean): void {
  useLayoutEffect(() => {
    if (!on) return;
    const root = document.documentElement; holders += 1; root.dataset.pageGround = 'frame'; if (card) root.dataset.pageGround = 'card';
    return () => { holders -= 1; if (holders <= 0) { holders = 0; delete root.dataset.pageGround; } };
  }, [on, card]);
}

let bandHolders = 0;
/** The band round the side chat follows the page that is shown (the last page to say wins; several tabs may hold one). */
function usePageBand(band: 'field' | 'clear' | undefined, field: string | undefined): void {
  useEffect(() => {
    const root = document.documentElement;
    if (!band) return;
    bandHolders += 1; root.dataset.pageBand = band;
    if (field) root.style.setProperty('--page-field', field); else root.style.removeProperty('--page-field');
    return () => { bandHolders -= 1; if (bandHolders <= 0) { bandHolders = 0; delete root.dataset.pageBand; root.style.removeProperty('--page-field'); } };
  }, [band, field]);
}

/** Whether the window is see-through here: Glass, unless less transparency is asked for. */
export function glassOf(state: BrowserSnapshot): boolean {
  const reduced = state.userReducedTransparency ?? state.settings.reducedTransparency;
  return !reduced && !state.systemReducedTransparency;
}

export function PageGround({ state, profileId }: { state: BrowserSnapshot; profileId?: string }) {
  const s = state.settings, tab = state.tabs.find(item => item.id === state.activeTabId);
  const profile = state.browserProfiles.find(item => item.id === (profileId ?? tab?.browserProfileId)) ?? state.browserProfiles.find(item => item.id === state.activeBrowserProfileId);
  const privateWindow = Boolean(profile?.private) || tab?.privacy === 'private' || tab?.privacy === 'tor', glass = glassOf(state);
  const dark = nowDark(s.appearance), solidMaterial = frameMaterialOf(s) !== 'glass';   // 24 Dec: every look has its material
  useFrameGround(glass, !dark && themeTokens({ ...s, windowFinish: privateWindow ? (tab?.privacy === 'tor' ? 'tor' : 'private') : undefined }, false)['--chrome-tone'] === 'dark');
  // a theme's picture as the New Tab shows it: the downloaded one (its day picture in Light) once the pack is here, the shop's picture until then
  const theme = templateNamed(s.template);
  const source = groundSource(s, () => theme ? (packReady(theme.name, 'base') ? themePicture(theme, !dark) : shopWorld(theme, !dark)) : undefined);
  const has = Boolean(source.gradient || source.colour || source.picture);
  // a colour source shows its field under EVERY material (Glass, Matte and Glossy only decide whether the desktop shows through); with none, Glass is plain glass, Matte and Glossy the plain ground;
  // a private or Tor window and less transparency are the plain ground whatever the source
  const off = !glass || privateWindow || (!has && solidMaterial);
  // THE PAGE ON THE WINDOW'S FIELD (24 Dec, the team's pick "C's place with A's colours"; ui/frameField.ts pageFieldImage): where the toolbar, the sidebar and the side chat end
  // and the page begins there is no edge of colour. Glass: the frame's field in place, in the page's own colours (their hue and colourfulness, the lightness only as far as the words
  // need). Matte and Glossy: the window's own solid field runs through the page (the page paints that same field, so no layout's own surface can stand in front of it).
  const colours = source.gradient ?? (source.colour ? [source.colour] : []);
  const angle = frameAngleOf(s), own = pageFieldImage(colours, dark, '', angle);   // the fallback where the window paints no field of its own (one colour, no Glossy)
  // ONE SURFACE (24 Dec, the team after the pictures): on Glass the page paints nothing at all, so the window's own field and the desktop run through it exactly as
  // they do through the toolbar, the sidebar and the side chat; the frame's veil holds the page's words (ui/semanticColors.ts pageWords). Matte and Glossy paint the solid field.
  // Light: the words over a light field need more than the veil gives over a colourful desktop (measured 3.6:1 on the built page with nothing painted), so the page paints
  // the window's field in place itself (the same colours and diagonal, ui/frameField.ts pageFieldImage, its lightness held for the words): the same surface, a little denser.
  // Beta 15 (the team, 24 Dec: dark, My colors + Matte, ONE colour: the page was far more colourful than the strip and the row above it, 79,47,138 under 40,29,61):
  // with one colour and no Glossy the window paints no field, only its plain colour, and the page's own field for that colour is much lighter and more vivid in dark. The page
  // takes the window's plain colour there (look.css --ground-one, defined only where the frame itself is dark, so light words always stand on a dark page), as it takes the
  // window's field with two colours. Light keeps the page's own field: it is within a few levels of the frame already, and a dark frame under a Light page would be unreadable.
  const one = dark ? `var(--ground-one, ${own})` : own;
  const placed = off || !colours.length ? undefined : solidMaterial ? `var(--frame-solid-mirror, var(--frame-solid, ${one}))` : dark ? 'none' : own;
  // the band round the side chat (newtab/agentSidePane.ts), which the see-through chat shows: in light with a colour on it is the page's own field in place, so page and chat
  // are one; in dark with a colour on, clear (the window's field). Colors off keeps the band as it was: with tabs on top nothing paints the frame's veil under the page
  // area, so a clear band showed the bare window ("Off: plain glass" read 2.9:1 on the built page, 24 Dec)
  // build 36: light with Colors off is clear too. The window already paints the frame's veil once under everything (frost-preview.css), so the band adds nothing: the page and the
  // chat are the same plain glass as with the sidebar, never the top bar's white
  const band = off || solidMaterial ? undefined : colours.length ? (dark ? 'clear' : 'field') : dark ? undefined : 'clear';
  usePageBand(band, band === 'field' ? pageFieldImage(colours, dark, 'fixed', angle) : undefined);
  return <Ground gradient={source.gradient} picture={source.picture} color={source.colour} dark={dark} off={off} solid={!has && solidMaterial} plainGlass={!off && !has} placed={placed} full={(s.glassOpacity ?? 0) >= 100} />;
}
