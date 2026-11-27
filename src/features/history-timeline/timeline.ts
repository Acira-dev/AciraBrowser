/** The words and the look of one stop of the page timeline (PageTimeline.tsx). Pure, so tests read them. */
export type StopWhere = 'behind' | 'current' | 'ahead';
export const stopWhere = (index: number, current: number): StopWhere => index === current ? 'current' : index < current ? 'behind' : 'ahead';

/** The page's own title; an Acira page under its own name (the tab strip's), anything else with no title under its address. */
export function stopTitle(row: { url: string; title: string }, appName: (url: string) => string): string {
  if (row.url.startsWith('acira://')) return appName(row.url);
  return row.title.trim() || stopSite(row.url) || row.url;
}

/** The small line under the title: the site (no www), "Acira" for the app's own pages, the file's name for a file. */
export function stopSite(url: string): string {
  if (url.startsWith('acira://')) return 'Acira';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') return decodeURIComponent(parsed.pathname.split('/').filter(Boolean).at(-1) || '');
    return parsed.hostname.replace(/^www\./, '') || parsed.protocol.replace(/:$/, '');
  } catch { return ''; }
}

/** The list's height before it is drawn (ui/popup.ts): 40 px a stop and the panel's own 12 px, and never more than twelve stops and a half (the list scrolls past that). */
export const TIMELINE_ROW = 40, TIMELINE_CHROME = 12, TIMELINE_MAX = TIMELINE_CHROME + TIMELINE_ROW * 11 + TIMELINE_ROW / 2;
export const timelineHeight = (stops: number) => Math.min(TIMELINE_MAX, TIMELINE_CHROME + TIMELINE_ROW * Math.max(1, stops));
