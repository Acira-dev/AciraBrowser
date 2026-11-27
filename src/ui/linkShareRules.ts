import type { TabSession } from '../runtime/types';

// Beta 14.6: the pure rules of the toolbar's Share button and its card (ui/linkShare.ts sends the requests).

/** A page with an address to hand on: a web page at an http(s) address (the same rule as main's, desktop/link-share.cjs). The New Tab page and Acira's own pages have none: the button is disabled. */
export const canShareLink = (tab: Pick<TabSession, 'contentKind' | 'url'> | undefined): boolean => !!tab && tab.contentKind === 'web' && /^https?:\/\//i.test(tab.url);

/** The QR code as one SVG path: each run of dark modules in a row is one rectangle. */
export function qrPath(rows: readonly string[]): string {
  let path = '';
  rows.forEach((row, y) => { for (const run of row.matchAll(/1+/g)) path += `M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`; });
  return path;
}
