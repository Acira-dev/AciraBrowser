import type { ReactNode } from 'react';

// Beta 14.6: the round targets of the share card (features/ShareCard.tsx). Simple one-colour glyphs in the toolbar icons' own line (1.25 on the 16 grid, round ends), drawn here: no brand's coloured logo.
const shapes: Record<string, ReactNode> = {
  email: <><rect x="2" y="3.5" width="12" height="9" rx="1.75"/><path d="M2.75 4.75 8 8.75l5.25-4"/></>,
  whatsapp: <><path d="M2.5 13.5l.9-2.85A5.75 5.75 0 1 1 5.4 12.6z"/><path d="M5.9 5.9c0 2.3 1.9 4.2 4.2 4.2l.65-1.05-1.5-.75-.65.65c-.8-.35-1.4-.95-1.75-1.75l.65-.65-.75-1.5z"/></>,
  telegram: <><path d="M13.75 2.75 2.25 7.25l3.6 1.4 1.4 4.6 2.15-2.75 3.35 2.25z"/><path d="M5.85 8.65l5.15-3.4-3.75 4.4v3.6"/></>,
  x: <path d="M3.25 3.25l9.5 9.5M12.75 3.25l-9.5 9.5"/>,
  facebook: <path d="M10.75 2.75H9.5a2.25 2.25 0 0 0-2.25 2.25v8.25M5 8h5"/>,
  linkedin: <path d="M4 7v5.75M4 4.1v.05M7.5 12.75V7M7.5 9.25c0-1.35 1-2.25 2.25-2.25S12 7.9 12 9.25v3.5"/>,
  reddit: <><path d="M8 6.25c2.9 0 5.25 1.5 5.25 3.4S10.9 13.1 8 13.1s-5.25-1.55-5.25-3.45S5.1 6.25 8 6.25zM8 6.25l.8-3.4 2.7.6M6.1 11c1.1.75 2.7.75 3.8 0M6 8.9v.05M10 8.9v.05"/><circle cx="12.4" cy="3.65" r=".9"/></>,
  discord: <path d="M5.75 4.1C4.6 4.3 3.6 4.8 3.6 4.8S2.1 7.3 2.1 11.1c1.1 1.25 3.15 1.55 3.15 1.55L6 11.4M10.25 4.1c1.15.2 2.15.7 2.15.7s1.5 2.5 1.5 6.3c-1.1 1.25-3.15 1.55-3.15 1.55L10 11.4M4.9 10.9c1.9 1 4.3 1 6.2 0M5.75 4.6c1.45-.45 3.05-.45 4.5 0M6.1 8.15v.6M9.9 8.15v.6"/>,
  more: <path d="M3.5 8v.05M8 8v.05M12.5 8v.05" strokeWidth={2.25}/>,
  qr: <><rect x="2.5" y="2.5" width="4" height="4" rx=".75"/><rect x="9.5" y="2.5" width="4" height="4" rx=".75"/><rect x="2.5" y="9.5" width="4" height="4" rx=".75"/><path d="M9.5 9.5h1.75v1.75M13.5 9.5v.05M9.5 13.5v.05M13.5 12v1.5H12"/></>
};

export type ShareGlyphName = keyof typeof shapes;

export function ShareTargetGlyph({ name, size = 18 }: { name: ShareGlyphName; size?: number }) {
  return <svg className="share-glyph" aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round">{shapes[name]}</svg>;
}
