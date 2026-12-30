import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { BrowserAction, BrowserSnapshot, TabSession } from '../runtime/types';
import { runtime } from '../runtime/client';
import { tabCardHost } from '../runtime/tabCard';
import { tabDisplayTitle } from '../runtime/tabTitle';
import { t } from '../i18n';
import { mediaToggle } from '../ui/mediaRows';
import { mainMediaTab, mediaTabsOf, orderCards, soundLookOf, trackText } from '../ui/nowPlaying';
import { paletteFromColor, samplePalette } from '../ui/nowPlayingPalette';
import { askPeek, goToPreview, isPreviewRow, previewRowDispatch, usePreviewMediaRows } from '../ui/previewMedia';
import { isSiteRow, sidePanelRequest, siteRowDispatch, useSidePanelState, useSiteMediaRows } from '../ui/sidePanelSites';
import { stripEase, stripMs } from '../ui/motionTokens';
import { takeStripRoom } from '../ui/stripRoom';
import { useMediaInfo } from '../ui/useMediaInfo';
import { useWindowInactive } from '../ui/windowActive';
import { SiteIdentityIcon } from './SiteIdentityIcon';
import { SoundToggle } from './SoundToggle';
import { useIslandSounds } from '../features/island/islandStore';
import { NowPlayingCard } from './sidebar/NowPlaying';
import { PlayPause } from './sidebar/NowPlayingIcons';
import './media-chip.css';

/** The player for tabs along the top (15.1; a member's ask). With the tabs in the sidebar the now-playing card lives there; with them on top there was no player at all. Now the end of the tab row holds a small
 *  chip while something plays (or was paused from here): its artwork, its name and the sound bars. A click opens the sidebar's own card under it (components/sidebar/NowPlaying.tsx: seek, volume, previous and
 *  next, picture in picture), and the bars turn into play / pause under the pointer, as the compact card's do. Nothing is drawn, asked or kept while nothing plays. */

/** Every sound that has a card, the main one first: the same tabs, side panel sites and previews as the sidebar's block. */
export function useLiveMedia(state: BrowserSnapshot): { live: TabSession[]; main?: string } {
  const sites = useSiteMediaRows(state), previews = usePreviewMediaRows(state);
  return useMemo(() => { const all = [...mediaTabsOf(state), ...sites, ...previews]; return { live: orderCards(all), main: mainMediaTab(all)?.id }; }, [state.tabs, state.otherWorkspaceTabs, sites, previews]);
}

/** The room the chip takes at the end of the row, px: with a name, and without one. */
export const CHIP_ROOM = { wide: 176, small: 62 } as const;
/** The tabs' own curve and time (styles/tab-motion.css): the chip and the row beside it are one movement. */
const PACE = { '--mc-t': `calc(${stripMs}ms * var(--motion-f,1))`, '--mc-ease': stripEase };

/** The chip. `small`: the row has no room for a name (many tabs, a narrow window, the compact row): the artwork and the bars only. */
export function MediaChip({ state, small, onOpen }: { state: BrowserSnapshot; small: boolean; onOpen: (node: HTMLElement) => void }) {
  const mine = useIslandSounds(), { live: all } = useLiveMedia(state), live = all.filter(tab => !mine.has(tab.id)), held = useRef<TabSession | null>(null), [, redraw] = useState(0), on = live.length > 0;
  if (on) held.current = live[0];
  // After the last sound the chip closes the way it came; then nothing is left of it (its place in the row is 0 wide long before this).
  useEffect(() => { if (on) return; const timer = window.setTimeout(() => { if (held.current) { held.current = null; redraw(n => n + 1); } }, state.settings.reducedMotion ? 0 : 1200); return () => window.clearTimeout(timer); }, [on]);// eslint-disable-line react-hooks/exhaustive-deps
  // the first frame is drawn closed, so the row opens for the chip instead of jumping
  const [open, setOpen] = useState(false), slot = useRef<HTMLDivElement>(null), width = small ? CHIP_ROOM.small : CHIP_ROOM.wide, shown = on && open, there = !!held.current;
  useLayoutEffect(() => { if (!on) { setOpen(false); return; } const frame = requestAnimationFrame(() => setOpen(true)); return () => cancelAnimationFrame(frame); }, [on]);
  // the tabs start to make room, or to take it back, in the frame the chip does (ui/stripRoom.ts)
  useLayoutEffect(() => { if (there) takeStripRoom(slot.current, shown ? width : 0); }, [there, shown, width]);
  useLayoutEffect(() => { if (there) return () => takeStripRoom(null); }, [there]);
  if (!held.current) return null;
  return <div ref={slot} className="media-chip-slot" data-on={shown || undefined} data-small={small || undefined} style={{ '--mc-w': `${width}px`, ...PACE } as CSSProperties} inert={!on || undefined}><Chip key={held.current.id} tab={held.current} more={live.length - 1} state={state} onOpen={onOpen}/></div>;
}

function Chip({ tab, more, state, onOpen }: { tab: TabSession; more: number; state: BrowserSnapshot; onOpen: (node: HTMLElement) => void }) {
  const { info, art, refresh } = useMediaInfo(tab, false), inactive = useWindowInactive(), chip = useRef<HTMLDivElement>(null);
  const text = trackText(info, tabDisplayTitle(tab) || tab.url, tabCardHost(tab.url)), playing = tab.media === 'playing', look = soundLookOf(tab, info, info?.volume ?? 1);
  const [palette, setPalette] = useState<string[] | null>(null);
  useEffect(() => { if (!art) { setPalette(null); return; } let alive = true; void samplePalette(art).then(p => { if (alive) setPalette(p); }); return () => { alive = false; }; }, [art]);
  const tint = (palette ?? paletteFromColor(tab.siteColor))?.[0], word = playing ? t('sidebarmedia.pause') : t('sidebarmedia.play');
  const toggle = () => { void runtime.browserCommand(mediaToggle(tab)).catch(() => {}); refresh(300); };
  return <div ref={chip} className="media-chip" data-playing={playing || undefined} style={tint ? { '--mc-tint': tint } as CSSProperties : undefined}>
    <button type="button" className="media-chip-open" data-popup-trigger aria-haspopup="dialog" aria-label={`${t('nowplaying.open')}: ${text.title}`} title={text.artist ? `${text.title} · ${text.artist}` : text.title} onClick={() => { if (chip.current) onOpen(chip.current); }}>
      <span className="media-chip-art">{art ? <img className="media-chip-img" src={art} alt="" draggable={false}/> : <SiteIdentityIcon url={tab.url} favicon={tab.favicon} size={16} error={false}/>}</span>
      <span className="media-chip-name" dir="auto">{text.title}</span>
      {more > 0 && <span className="media-chip-more" aria-hidden="true">+{more}</span>}
    </button>
    <button type="button" className="media-chip-play" aria-label={word} title={word} onClick={toggle}>
      <span className="media-chip-bars" data-on={look || undefined} aria-hidden="true"><SoundToggle variant="card" sound={look ?? 'playing'} reducedMotion={state.settings.reducedMotion || inactive}/></span>
      <span className="media-chip-glyph" aria-hidden="true"><PlayPause playing={playing}/></span>
    </button>
  </div>;
}

/** What the chip opens: the cards themselves, one of them open (the main sound first), the others a press away. When the last sound is gone it closes. */
export function NowPlayingPanel({ state, dispatch, close }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; close: () => void }) {
  const { live, main } = useLiveMedia(state), side = useSidePanelState(), [picked, setPicked] = useState<string | null>(null), shown = useRef<TabSession[]>([]);
  if (live.length) shown.current = live;
  const open = picked && live.some(tab => tab.id === picked) ? picked : live[0]?.id;
  useEffect(() => { if (!live.length) close(); }, [live.length]);// eslint-disable-line react-hooks/exhaustive-deps
  const go = (tab: TabSession) => { if (isSiteRow(tab)) void sidePanelRequest({ type: 'sidepanel.open', id: tab.id }); else if (isPreviewRow(tab)) goToPreview(tab, dispatch); else if (tab.id !== state.activeTabId) dispatch({ type: 'tab.select', id: tab.id }); close(); };
  return <div className="np-panel np-list" role="group" aria-label={t('sidebarmedia.region')}>{shown.current.map(tab => <NowPlayingCard key={tab.id} tab={tab} main={tab.id === main} full={tab.id === (open ?? shown.current[0]?.id)}
    active={isSiteRow(tab) ? side.open === tab.id : isPreviewRow(tab) ? !tab.away : tab.id === state.activeTabId} dispatch={isSiteRow(tab) ? siteRowDispatch(dispatch) : isPreviewRow(tab) ? previewRowDispatch(dispatch, askPeek) : dispatch}
    reduced={state.settings.reducedMotion} onOpen={() => setPicked(tab.id)} onFold={close} onGo={() => go(tab)}/>)}</div>;
}
