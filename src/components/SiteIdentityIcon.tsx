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

/** The parent control supplies its accessible name. Website icons never own hit targets. */
export function SiteIdentityIcon({ url, favicon, size = 16, className = '', privacy, error = false }: { url: string; favicon?: string; size?: number; className?: string; privacy?: 'private' | 'tor'; error?: boolean }) {
  const source = iconSourceOf(url, favicon);
  const [failedSource, setFailedSource] = useState('');
  const style = { width: size, height: size, flexShrink: 0, pointerEvents: 'none' as const };
  // Acira's own pages wear an informative glyph (only the New tab keeps the logo); a failed page shows the alert.
  const page = pageIcon(url, privacy, error);
  if (page === 'logo') return <AciraSymbol size={size} className={className}/>;
  if (page === 'private' || page === 'tor') return <TabPrivacyMark privacy={page} size={size} className={`site-identity-icon ${className}`}/>;
  if (page === 'chat') return <MessageSquare className={`site-identity-icon chat-tab-icon ${className}`} size={size} aria-hidden="true" style={style}/>; // TABCHAT1: the chat tab's own mark; chat-tab-icon.css wears the group's colour
  if (page) return <AciraGlyph name={page} size={size} className={`site-identity-icon ${className}`}/>;
  // The icon's tone (ui/iconTone.ts): a dark icon on a dark bar, or a light one on a light bar, is set off it (icon-tone.css).
  if (source && source !== failedSource) return <img className={`site-identity-icon ${className}`} src={source} alt="" aria-hidden="true" width={size} height={size} draggable={false} style={{ ...style, objectFit: 'contain' }} data-icon-tone={knownTone(source) || undefined} onLoad={event => { const tone = readTone(event.currentTarget); if (tone) event.currentTarget.dataset.iconTone = tone; else delete event.currentTarget.dataset.iconTone; }} onError={() => setFailedSource(source)}/>;
  return <Globe2 className={`site-identity-icon ${className}`} size={size} strokeWidth={1.5} absoluteStrokeWidth aria-hidden="true" style={style}/>;
}
