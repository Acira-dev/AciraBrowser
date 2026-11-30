import { runtime } from '../runtime/client';
import type { Rectangle, TabSession } from '../runtime/types';
import { canShareLink } from './linkShareRules';
import { copyText } from './pageActions';

// Beta 14.6: the requests of the share card (features/ShareCard.tsx). The work is main's (desktop/link-share.cjs: the clean address, the clipboard, each target, the Mac share menu).
export { canShareLink, qrPath } from './linkShareRules';

export interface ShareLinkInfo { ok: boolean; url: string; title: string; removed: number; qr: { size: number; rows: string[] } | null; more: boolean }

export const linkShare = (tabId: string, action: 'info' | 'copy' | 'target' | 'more', extra: { to?: string; anchor?: Rectangle } = {}) =>
  Promise.resolve(runtime.service({ type: 'link.share', tabId, action, ...extra })) as Promise<unknown>;

/** "Copy page address" outside the keyboard (the Acira menu's row, the address field's button): the same CLEAN link its key copies (beta 14.7; main's cleaner, desktop/link-share.cjs).
 * A file page has no tracking parameters to take out and is copied as it is. Rejects when nothing was copied. */
export const copyPageLink = (tab: Pick<TabSession, 'id' | 'contentKind' | 'url'>): Promise<void> => canShareLink(tab)
  ? linkShare(tab.id, 'copy').then(result => { if (!(result as { ok?: boolean } | undefined)?.ok) throw new Error('The link was not copied'); })
  : copyText(tab.url);
