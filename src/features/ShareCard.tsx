import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from '../components/AppIcons';
import { ShareTargetGlyph, type ShareGlyphName } from '../components/ShareGlyphs';
import type { TabSession } from '../runtime/types';
import { t } from '../i18n';
import { linkShare, qrPath, type ShareLinkInfo } from '../ui/linkShare';
import '../styles/share-card.css';

// Beta 14.6: the share card the toolbar's Share button opens (the popup's header says "Share link" and closes it). Laid out after the Windows share window (a member's picture of it), in Acira's card style: one box with the
// page's icon, its title and the CLEAN link, two small buttons at its end (Copy, QR code); "Share using"; a grid of round targets with their names. The work is main's (desktop/link-share.cjs). Nothing is stored.
// The Windows share window itself is not used: Electron offers no call for it. Showing it takes the WinRT DataTransferManager through IDataTransferManagerInterop::ShowShareUIForWindow with this window's handle, that is
// a small native Node module (C++/WinRT) built for Windows x64, packaged and signed with the app, plus its build step on the Windows PC: a new binary in the signing set. With it, the button would open that window on
// Windows instead of this card, and "More…" would have a Windows meaning too.

const targets: { id: Exclude<ShareGlyphName, 'qr' | 'more'>; name?: string }[] = [
  { id: 'email' }, { id: 'whatsapp', name: 'WhatsApp' }, { id: 'telegram', name: 'Telegram' }, { id: 'x', name: 'X' }, { id: 'facebook', name: 'Facebook' }, { id: 'linkedin', name: 'LinkedIn' }, { id: 'reddit', name: 'Reddit' }, { id: 'discord', name: 'Discord' }
];
/** How long the Copy button shows its check. */
export const copiedMs = 1600;

export function ShareCard({ tab, icon, close }: { tab: TabSession; icon: ReactNode; close: () => void }) {
  const [link, setLink] = useState<ShareLinkInfo | null>(null), [copied, setCopied] = useState(false), [code, setCode] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => { let live = true; void linkShare(tab.id, 'info').then(value => { if (live) setLink(value as ShareLinkInfo); }).catch(() => {}); return () => { live = false; }; }, [tab.id, tab.url, tab.title]);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!link?.ok) return <div className="share-card" data-popup-pending={link ? undefined : true}/>;
  const copy = () => { void linkShare(tab.id, 'copy').then(result => { if (!(result as { ok?: boolean }).ok) return; setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), copiedMs); }).catch(() => {}); };
  const share = (to: string) => { void linkShare(tab.id, 'target', { to }).catch(() => {}); close(); };
  const side = link.qr ? link.qr.size + 8 : 0;   // four quiet modules on each side
  return <div className="share-card">
    <div className="share-card-box">
      <span className="share-card-icon" aria-hidden="true">{icon}</span>
      <span className="share-card-text" title={link.url}><span className="share-card-title">{link.title || link.url}</span><span className="share-card-url" dir="ltr">{link.url}</span></span>
      <button type="button" className="share-card-action" data-copied={copied || undefined} data-initial-focus="true" aria-label={copied ? t('linkshare.copied') : t('linkshare.copy')} title={copied ? t('linkshare.copied') : t('linkshare.copy')} onClick={copy}>{copied ? <Check size={16}/> : <Copy size={16}/>}</button>
      <button type="button" className="share-card-action" aria-label={t('linkshare.qrLabel')} title={t('linkshare.qrLabel')} aria-pressed={code} onClick={() => setCode(open => !open)}><ShareTargetGlyph name="qr" size={16}/></button>
    </div>
    <span className="share-card-said" role="status">{copied ? t('linkshare.copied') : ''}</span>
    {link.removed > 0 && <p className="share-card-removed">{t('linkshare.removed', { count: link.removed })}</p>}
    {/* The QR code takes the grid's place, at about its height: a card that grew past the area its glass was taken from showed a darker band under it. */}
    {code ? (link.qr ? <figure className="share-card-code"><svg className="share-card-qr" viewBox={`-4 -4 ${side} ${side}`} role="img" aria-label={t('linkshare.qrLabel')} shapeRendering="crispEdges"><rect className="share-card-qr-paper" x={-4} y={-4} width={side} height={side}/><path className="share-card-qr-ink" d={qrPath(link.qr.rows)}/></svg><figcaption className="share-card-caption">{t('linkshare.qrCaption')}</figcaption></figure>
      : <p className="share-card-caption share-card-too-long">{t('linkshare.tooLong')}</p>)
      : <><h3 className="share-card-using">{t('linkshare.using')}</h3>
    <div className="share-card-grid">
      {targets.map(item => <button key={item.id} type="button" className="share-card-target" data-share-target={item.id} onClick={() => share(item.id)}><span className="share-card-round"><ShareTargetGlyph name={item.id} size={20}/></span><span className="share-card-name">{item.name ?? t('linkshare.email')}</span></button>)}
      {link.more && <button type="button" className="share-card-target" data-share-target="more" onClick={event => { const box = event.currentTarget.getBoundingClientRect(); void linkShare(tab.id, 'more', { anchor: { x: box.x, y: box.y, width: box.width, height: box.height } }).catch(() => {}); }}><span className="share-card-round"><ShareTargetGlyph name="more" size={20}/></span><span className="share-card-name">{t('linkshare.more')}</span></button>}
    </div></>}
  </div>;
}
