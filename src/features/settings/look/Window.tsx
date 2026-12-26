import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { artworkCatalog, readNewTabPreferences, selectedArtwork } from '../../../ui/newTabPreferences';
import { isMac } from '../../../ui/platform';
import './Look';

/* Your own window, small: where the tabs are, how wide the sidebar is, which side it is on, and the painting that lies in the page. A picture (never read out; what it stands for has a name beside it). */
export type WindowLayout = 'toolbar' | 'top-sidebar' | 'sidebar' | 'sidebar-address' | 'mini' | 'hidden';
export interface MiniWindowProps { width?: number; height?: number; layout?: WindowLayout; /** the sidebar's share of the window, in percent */ sidebar?: number; right?: boolean; dark: boolean; /** what lies in the page; none: a plain page */ picture?: string; children?: ReactNode }
const LIGHTS = ['#ff5f57', '#febc2e', '#28c840'];

export function MiniWindow({ width: w = 284, height: h = 178, layout = 'sidebar', sidebar = 22, right = false, dark, picture, children }: MiniWindowProps) {
  const u = w / 100, ink = dark ? '255 255 255' : '20 24 40', top = layout === 'toolbar' || layout === 'top-sidebar', address = layout === 'sidebar-address', mini = layout === 'mini';
  const S = layout === 'toolbar' || layout === 'hidden' ? 0 : mini ? 6 : sidebar, head = address ? 0 : 9 * u / 2.2 + 6, from = top ? 8 * u : head, sx = right ? w - S * u : 0, g = 2.2 * u;
  const parts: ReactNode[] = [], part = (x: number, y: number, W: number, H: number, alpha: number, r = 2.5) => parts.push(<i key={parts.length} className="sx-win__part" style={{ left: x, top: y, width: W, height: H, borderRadius: r, background: `rgb(${ink} / ${alpha})` }} />);
  if (isMac()) LIGHTS.forEach((color, i) => parts.push(<i key={color} className="sx-win__part" style={{ left: g + i * 2.7 * u, top: g, width: 1.7 * u, height: 1.7 * u, borderRadius: '50%', background: color }} />));
  if (top) for (let i = 0; i < 4; i++) part((13 + i * 17) * u, 1.5 * u, 15.5 * u, 4.6 * u, i === 1 ? .2 : .07, 4);
  if (!address) part((layout === 'top-sidebar' && !right ? S + 4 : right ? 30 : Math.max(S, 12) + 6) * u, top ? from : 2 * u, 44 * u, 4.4 * u, .1, 5);
  if (S && mini) for (let i = 0; i < 6; i++) part(sx + 1.8 * u, (8 + i * 6.5) * u, 2.8 * u, 2.8 * u, i === 1 ? .42 : .17, 3);
  if (S && !mini) {
    const deep = address ? 6 : 0, each = (S - 3.4) / 3;
    for (let i = 0; i < 3; i++) part(sx + (2.2 + i * each) * u, (8.5 + deep) * u, (each - 1.2) * u, 4.6 * u, .14, 4);
    if (address) part(sx + 2.2 * u, 7 * u, (S - 4.4) * u, 4.6 * u, .13, 4);
    if (layout !== 'top-sidebar') for (let i = 0; i < 5; i++) part(sx + 2.2 * u, (16 + deep + i * 6) * u, (S - 4.4) * u, 4.7 * u, i === 1 ? .22 : .07, 4);
  }
  const page: CSSProperties = { left: (right ? 1.6 : Math.max(S, 1.6)) * u, right: (right ? Math.max(S, 1.6) : 1.6) * u, top: address ? 1.6 * u : Math.max(from + (top ? 6.4 * u : 0), 8 * u), bottom: 1.6 * u, backgroundColor: dark ? '#15161a' : '#ffffff', ...(picture ? { backgroundImage: `linear-gradient(${dark ? 'rgb(12 14 20 / .18), rgb(12 14 20 / .18)' : 'rgb(255 255 255 / .12), rgb(255 255 255 / .12)'}), url("${picture}")` } : {}) };
  return <span className="sx-win" aria-hidden="true" style={{ width: w, height: h, background: dark ? '#22242b' : '#e9ebf1' }}>{parts}<i className="sx-win__page" style={page} />{children}</span>;
}

/** The painting this profile's New Tab shows (its small copy), for the little windows; your own pictures stay in their library, so a museum painting stands in for them. */
export function usePainting(profileId: string, privateMode = false): string {
  return useMemo(() => { try { const art = selectedArtwork(readNewTabPreferences(profileId, privateMode), profileId), one = art.src.startsWith('/') ? art : artworkCatalog[0]!; return one.thumb ?? one.src; } catch { return paintingAt(0); } }, [profileId, privateMode]);
}
/** Others beside it, always the same ones. */
export const paintingAt = (index: number): string => { const one = artworkCatalog[index % artworkCatalog.length]!; return one.thumb ?? one.src; };

/** What signing in does, seen: your window here, and the same one on the other computer (its outline while it waits). */
export function TwoWindows({ profileId, dark, both }: { profileId: string; dark: boolean; both?: boolean }) {
  const picture = usePainting(profileId), mine = <MiniWindow width={206} height={130} dark={dark} picture={picture} />;
  return <div className="sx-twowin">{mine}<i className="sx-twowin__dots" />{both ? mine : <span className="sx-twowin__waits"><u className="sx-twowin__row" /><u className="sx-twowin__row" /><u className="sx-twowin__row" /><u className="sx-twowin__row" /><b className="sx-twowin__page" /></span>}</div>;
}
/** Whether Acira stands in its dark look right now (the picture is drawn in it). */
export const nowDark = (chosen?: 'light' | 'dark' | 'system'): boolean => chosen === 'dark' || chosen !== 'light' && (typeof document === 'undefined' || document.querySelector('.app')?.getAttribute('data-theme') !== 'light');
