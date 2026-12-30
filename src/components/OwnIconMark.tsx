import type { CSSProperties } from 'react';
import { isEmoji, parseOwnIcon, type OwnIconColor } from '../runtime/ownIcon';
import { ownIconColor } from '../ui/ownIconColor';
import { OwnDrawing } from './ownIconShapes';
import './site-letter.css';

/** The hue (OKLCH degrees) a letter tile takes from a tab group color; gray has none. */
const HUE: Record<OwnIconColor, number | null> = { blue: 250, purple: 300, pink: 355, red: 25, orange: 55, yellow: 90, green: 148, cyan: 215, grey: null };

/** One or two letters on a small tile in a calm color (site-letter.css): a site that has no icon, or letters the person chose. An SVG, so it is as sharp and as big as an icon in every place one is drawn. */
export function LetterTile({ text, hue, size = 16, className = '' }: { text: string; hue: number | null; size?: number; className?: string }) {
  const two = [...text].length > 1;
  return <svg className={`site-identity-icon site-letter ${className}`} data-neutral={hue === null || undefined} style={{ '--site-hue': hue ?? 0, width: size, height: size, flexShrink: 0, pointerEvents: 'none' } as CSSProperties} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    <rect className="site-letter-tile" width="16" height="16" rx="4" /><text className="site-letter-mark" x="8" y={two ? 10.75 : 11.8} textAnchor="middle" fontSize={two ? 7.6 : 10.4}>{text}</text></svg>;
}

/** The person's own icon (runtime/ownIcon.ts) in the box a site icon has. */
export function OwnIconMark({ own, size = 16, className = '' }: { own: string; size?: number; className?: string }) {
  const icon = parseOwnIcon(own);
  if (!icon) return null;
  if (icon.kind === 'text' && !isEmoji(icon.value)) return <LetterTile text={icon.value} hue={icon.color ? HUE[icon.color] : null} size={size} className={`own-icon ${className}`} />;
  const box = { width: size, height: size, flexShrink: 0, pointerEvents: 'none', ...(icon.kind === 'icon' && icon.color ? { color: ownIconColor(icon.color) } : {}) } as CSSProperties;
  return <svg className={`site-identity-icon own-icon ${className}`} data-own={icon.kind === 'icon' ? 'drawing' : 'emoji'} style={box} width={size} height={size} viewBox="0 0 16 16" fill="currentColor" stroke="none" aria-hidden="true">
    {icon.kind === 'icon' ? <OwnDrawing id={icon.value} /> : <text className="own-emoji" x="8" y="8" textAnchor="middle" dominantBaseline="central" fontSize="13">{icon.value}</text>}</svg>;
}
