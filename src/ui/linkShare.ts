import { runtime } from '../runtime/client';
import type { Rectangle } from '../runtime/types';

// Beta 14.6: the requests of the share card (features/ShareCard.tsx). The work is main's (desktop/link-share.cjs: the clean address, the clipboard, each target, the Mac share menu).
export { canShareLink, qrPath } from './linkShareRules';

export interface ShareLinkInfo { ok: boolean; url: string; title: string; removed: number; qr: { size: number; rows: string[] } | null; more: boolean }

export const linkShare = (tabId: string, action: 'info' | 'copy' | 'target' | 'more', extra: { to?: string; anchor?: Rectangle } = {}) =>
  Promise.resolve(runtime.service({ type: 'link.share', tabId, action, ...extra })) as Promise<unknown>;
