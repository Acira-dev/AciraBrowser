import {AciraSymbol} from './AciraSymbol';
import { AciraGlyph } from './AciraGlyphs';
import { TabPrivacyMark } from './TabPrivacyMark';
import { pageIcon } from '../ui/internalPageIcon';
import { useState } from 'react';
import { iconSourceOf } from '../ui/siteIconColor';
import { Globe2, MessageSquare } from './AppIcons';
import './tab-sleeping.css';
import './chat-tab-icon.css';
import './icon-tone.css';
import { knownTone, readTone } from '../ui/iconTone';
import type { TabSession } from '../runtime/types';
import { siteHue, siteLetter } from '../runtime/siteLetter';
import { useSidebarApps } from '../ui/sidebarApps';
import { LetterTile, OwnIconMark } from './OwnIconMark';
import { drawsOwnIcon } from './ownIconShapes';

/** What of a tab its icon is drawn from, besides its address and its site's icon. */
export type IconTab = Partial<Pick<TabSession, 'browserProfileId' | 'ownIcon' | 'favoriteId' | 'privacy' | 'pinned' | 'title' | 'customTitle'>>;
/** `tab`: the tab this icon stands for, so it wears the person's own icon (its own, or its Favorite's); left out where the icon stands for a site or a page. `own` and `name`: a Favorite's own icon and name. */
type Props = { url: string; favicon?: string; size?: number; className?: string; privacy?: 'private' | 'tor'; error?: boolean; tab?: IconTab; own?: string; name?: string };

/** A Favorite's tab wears the Favorite's own icon and follows it as it changes. */
function FavoriteTabIcon({ tab, ...rest }: Props & { tab: IconTab }) {
  const app = useSidebarApps(tab.browserProfileId, false).apps.find(item => item.id === tab.favoriteId);
  return <SiteIdentityIcon {...rest} own={app?.own} name={app?.title ?? rest.name}/>;
}

/** The parent control supplies its accessible name. Website icons never own hit targets. */
export function SiteIdentityIcon({ url, favicon, size = 16, className = '', privacy, error = false, tab, own, name }: Props) {
  const source = iconSourceOf(url, favicon);
  const [failedSource, setFailedSource] = useState('');
  const style = { width: size, height: size, flexShrink: 0, pointerEvents: 'none' as const };
  const shownOwn = own ?? tab?.ownIcon, shownName = name ?? (tab ? tab.customTitle || (tab.pinned ? tab.title : '') : '');
  if (tab?.favoriteId && !shownOwn && !tab.privacy) return <FavoriteTabIcon {...{ url, favicon, size, className, privacy, error, tab }} name={shownName}/>;
  // The person's own icon (15.1) stands for the tab in every state but one: a page that failed keeps its alert, as it does over a site's icon.
  if (!error && !privacy && drawsOwnIcon(shownOwn)) return <OwnIconMark own={shownOwn} size={size} className={className}/>;
  // Acira's own pages wear an informative glyph (only the New tab keeps the logo); a failed page shows the alert.
  const page = pageIcon(url, privacy, error);
  if (page === 'logo') return <AciraSymbol size={size} className={className}/>;
  if (page === 'private' || page === 'tor') return <TabPrivacyMark privacy={page} size={size} className={`site-identity-icon ${className}`}/>;
  if (page === 'chat') return <MessageSquare className={`site-identity-icon chat-tab-icon ${className}`} size={size} aria-hidden="true" style={style}/>; // TABCHAT1: the chat tab's own mark; chat-tab-icon.css wears the group's colour
  if (page) return <AciraGlyph name={page} size={size} className={`site-identity-icon ${className}`}/>;
  // The icon's tone (ui/iconTone.ts): a dark icon on a dark bar, or a light one on a light bar, is set off it (icon-tone.css).
  if (source && source !== failedSource) return <img className={`site-identity-icon ${className}`} src={source} alt="" aria-hidden="true" width={size} height={size} draggable={false} style={{ ...style, objectFit: 'contain' }} data-icon-tone={knownTone(source) || undefined} onLoad={event => { const tone = readTone(event.currentTarget); if (tone) event.currentTarget.dataset.iconTone = tone; else delete event.currentTarget.dataset.iconTone; }} onError={() => setFailedSource(source)}/>;
  // 15.1: no icon to show: the first letter of the site's name on a tile in the site's own calm color, so two of them can be told apart. The globe is left for addresses with no name at all.
  const letter = siteLetter(url, shownName);
  if (letter) return <LetterTile text={letter} hue={siteHue(url)} size={size} className={className}/>;
  return <Globe2 className={`site-identity-icon ${className}`} size={size} strokeWidth={1.5} absoluteStrokeWidth aria-hidden="true" style={style}/>;
}
