import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { isMac } from '../../ui/platform';
import { SettingGroup, SettingRow } from '../settings/controls';
import { pw, type PwDenied } from './client';
import { cardDeletion, cardList, cardMutation, revealedCardNumber, VaultResponseFence, type CardMeta } from './cards';

type Answer = { denied?: PwDenied; error?: { code: string; message: string }; cancelled?: boolean };
type Note = { text: string; bad?: boolean } | null;
const Button = ({ kind = 'secondary', danger, children, ...rest }: { kind?: 'primary' | 'secondary' | 'quiet'; danger?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) =>
  <button type="button" {...rest} className={`acira-button acira-button-${kind}${danger ? ' pw-danger' : ''}`}>{children}</button>;
const networkNames = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', jcb: 'JCB', diners: 'Diners Club', unionpay: 'UnionPay' };
const failed = (answer: unknown) => { const reply = answer as Answer | null; return !reply || reply.denied || reply.error || reply.cancelled; };

/** Secrets exist only in this trusted editor, never in metadata, settings state or browser storage. */
function CardEditor({ item, close, changed, say, working, unknown }: { item: CardMeta | null; close: () => void; changed: (cards: CardMeta[]) => void; say: (note: Note) => void; working: (busy: boolean) => void; unknown: () => void }) {
  const t = useT(), fence = useRef(new VaultResponseFence()), secretGeneration = useRef(0);
  const [number, setNumber] = useState(''), [shown, setShown] = useState(false), [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false);
  const [nickname, setNickname] = useState(item?.nickname ?? ''), [cardholder, setCardholder] = useState(item?.cardholder ?? '');
  const [month, setMonth] = useState(String(item?.expiryMonth ?? new Date().getMonth() + 1)), [year, setYear] = useState(String(item?.expiryYear ?? new Date().getFullYear()));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hasNumber = useRef(false); hasNumber.current = Boolean(number);
  const conceal = useCallback(() => { secretGeneration.current++; clearTimeout(timer.current); setShown(false); setNumber(''); }, []);
  useEffect(() => {
    // An OS verification prompt itself blurs the window. Conceal present values without cancelling a still-pending, empty reveal.
    const blurred = () => { if (hasNumber.current) conceal(); };
    const hidden = () => { if (document.hidden) blurred(); };
    window.addEventListener('blur', blurred); document.addEventListener('visibilitychange', hidden);
    return () => { fence.current.retire(); secretGeneration.current++; clearTimeout(timer.current); working(false); window.removeEventListener('blur', blurred); document.removeEventListener('visibilitychange', hidden); };
  }, [conceal, working]);
  const dismiss = () => { fence.current.retire(); conceal(); close(); };
  const reveal = async () => {
    if (!item) return;
    const ticket = fence.current.ticket(), secret = ++secretGeneration.current;
    setBusy(true); working(true);
    try {
      const reply = await pw({ type: 'passwords.cards.reveal', id: item.id, expectedRevision: item.revision });
      if (!fence.current.current(ticket) || secret !== secretGeneration.current || document.hidden || !document.hasFocus()) return;
      if (failed(reply)) { say({ text: t('vaultui.revealFailed'), bad: true }); return; }
      setNumber(revealedCardNumber(reply, item)); setShown(true);
      clearTimeout(timer.current); timer.current = setTimeout(conceal, 20000);
    } catch { if (fence.current.current(ticket)) say({ text: t('vaultui.revealFailed'), bad: true }); }
    finally { if (fence.current.current(ticket)) { setBusy(false); working(false); } }
  };
  const mutate = async (request: Parameters<typeof pw>[0], remove = false) => {
    const ticket = fence.current.ticket(); setBusy(true); working(true);
    try {
      const reply = await pw(request);
      if (!fence.current.current(ticket)) return;
      if (failed(reply)) { conceal(); say({ text: t('vaultui.cardActionFailed'), bad: true }); return; }
      if (remove && item) { changed(cardDeletion(reply, item)); say({ text: t('vaultui.cardDeleted') }); }
      else { const result = cardMutation(reply, item ?? undefined); changed(result.cards); say({ text: t(result.status === 'unchanged' ? 'vaultui.cardUnchanged' : 'vaultui.cardSaved') }); }
      conceal(); close();
    } catch {
      if (fence.current.current(ticket)) { conceal(); setUncertain(true); unknown(); say({ text: t('vaultui.cardReplyUnknown'), bad: true }); }
    } finally { if (fence.current.current(ticket)) { setBusy(false); working(false); } }
  };
  const save = () => {
    const expiryMonth = Number(month), expiryYear = Number(year);
    if (!Number.isInteger(expiryMonth) || expiryMonth < 1 || expiryMonth > 12 || !/^\d{4}$/.test(year) || expiryYear < 2000 || expiryYear > 2199 ||
      ((!item || number) && (!/^[\d -]+$/.test(number) || !/^\d{12,19}$/.test(number.replace(/[ -]/g, ''))))) { say({ text: t('vaultui.invalidCard'), bad: true }); return; }
    if (item) void mutate({ type: 'passwords.cards.update', id: item.id, expectedRevision: item.revision, ...(number ? { number } : {}), nickname, cardholder, expiryMonth, expiryYear });
    else void mutate({ type: 'passwords.cards.save', number, nickname, cardholder, expiryMonth, expiryYear });
  };
  const waiting = t(isMac() ? 'pwp.waiting.mac' : 'pwp.waiting');
  return <div className="pw-editor" role="group" aria-label={item ? t('vaultui.cardNamed', { last4: item.last4 }) : t('vaultui.addCard')} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); if (!busy) dismiss(); } }}>
    <label className="pw-field"><span>{t('vaultui.nickname')}</span><input value={nickname} maxLength={80} autoComplete="off" onChange={event => setNickname(event.target.value)} disabled={busy || uncertain} autoFocus={!item}/></label>
    <label className="pw-field"><span>{t('vaultui.cardholder')}</span><input value={cardholder} maxLength={128} autoComplete="off" onChange={event => setCardholder(event.target.value)} disabled={busy || uncertain}/></label>
    <label className="pw-field"><span>{t(item ? 'vaultui.replaceNumber' : 'vaultui.number')}</span><span className="pw-secret">
      <input type={shown ? 'text' : 'password'} inputMode="numeric" autoComplete="off" spellCheck={false} value={number} maxLength={40} disabled={busy || uncertain} onChange={event => { setNumber(event.target.value); setShown(false); }}/>
      {item && <Button kind="quiet" disabled={busy || uncertain} onClick={() => { if (shown) conceal(); else void reveal(); }}>{shown ? t('pwp.hide') : t('pwp.show')}</Button>}
    </span></label>
    <label className="pw-field"><span>{t('vaultui.month')}</span><input inputMode="numeric" autoComplete="off" maxLength={2} value={month} disabled={busy || uncertain} onChange={event => setMonth(event.target.value)}/></label>
    <label className="pw-field"><span>{t('vaultui.year')}</span><input inputMode="numeric" autoComplete="off" maxLength={4} value={year} disabled={busy || uncertain} onChange={event => setYear(event.target.value)}/></label>
    <p className="pw-note">{t('vaultui.noCvv')}</p>
    <div className="pw-editor-actions">
      {item && <Button kind="quiet" danger disabled={busy || uncertain} onBlur={() => setConfirmDelete(false)} onClick={() => { if (confirmDelete) void mutate({ type: 'passwords.cards.delete', id: item.id, expectedRevision: item.revision }, true); else setConfirmDelete(true); }}>{t(confirmDelete ? 'vaultui.confirmDelete' : 'vaultui.deleteCard')}</Button>}
      <span className="pw-spacer"/><Button disabled={busy} onClick={dismiss}>{t('pwp.close')}</Button>
      <Button kind="primary" disabled={busy || uncertain || (!item && !number)} onClick={save}>{busy ? waiting : t('pwp.save')}</Button>
    </div>
  </div>;
}

/** Mounted only after the current profile's actual native vault unlock. */
export function CardsManager({ available }: { available: boolean }) {
  const t = useT(), fence = useRef(new VaultResponseFence()), latestRead = useRef(0);
  const [cards, setCards] = useState<CardMeta[]>([]), [loading, setLoading] = useState(true), [query, setQuery] = useState('');
  const [openId, setOpenId] = useState(''), [adding, setAdding] = useState(false), [note, setNote] = useState<Note>(null), [editorGeneration, setEditorGeneration] = useState(0);
  const [working, setWorking] = useState(false), [needsRefresh, setNeedsRefresh] = useState(false);
  const load = useCallback(async () => {
    if (!available) return;
    const ticket = fence.current.ticket(), read = ++latestRead.current;
    setLoading(true); setOpenId(''); setAdding(false); setEditorGeneration(value => value + 1);
    try {
      const result = await pw({ type: 'passwords.cards.list' });
      if (!fence.current.current(ticket) || latestRead.current !== read) return;
      if (failed(result)) { setCards([]); setNote({ text: t('vaultui.cardActionFailed'), bad: true }); return; }
      setCards(cardList(result)); setNeedsRefresh(false); setNote(null);
    } catch { if (fence.current.current(ticket) && latestRead.current === read) { setCards([]); setNote({ text: t('vaultui.cardActionFailed'), bad: true }); } }
    finally { if (fence.current.current(ticket) && latestRead.current === read) setLoading(false); }
  }, [available, t]);
  useEffect(() => { void load(); return () => { fence.current.retire(); }; }, [load]);
  const shown = useMemo(() => { const q = query.trim().toLowerCase(); return q ? cards.filter(card => [card.nickname, card.network, card.last4, card.cardholder].some(value => value.toLowerCase().includes(q))) : cards; }, [cards, query]);
  return <SettingGroup title={t('vaultui.cards')} id="passwords-cards">
    <p className="pw-note">{t('vaultui.cardsDetail')}</p>
    {!available ? <p className="pw-note">{t('vaultui.cardsUnavailable')}</p> : <>
      <div className="pw-bar pw-card-bar">
        <label className="pw-search" data-placeholder={t('vaultui.searchCards')}><svg viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25L13 13"/></svg><input type="search" placeholder={t('vaultui.searchCards')} aria-label={t('vaultui.searchCards')} value={query} disabled={working} onChange={event => setQuery(event.target.value)}/></label>
        <Button disabled={loading || working} onClick={() => void load()}>{t('vaultui.refresh')}</Button>
        <Button kind="primary" disabled={loading || working || needsRefresh} onClick={() => { setOpenId(''); setAdding(true); setNote(null); }}>{t('vaultui.addCard')}</Button>
      </div>
      {loading ? <p className="pw-note" role="status">{t('vaultui.loadingCards')}</p> : <>
        {adding && <CardEditor key={`new-${editorGeneration}`} item={null} close={() => setAdding(false)} changed={setCards} say={setNote} working={setWorking} unknown={() => setNeedsRefresh(true)}/>}
        {shown.map(card => <div className="pw-item" key={card.id} data-open={openId === card.id || undefined}>
          <SettingRow title={card.nickname || t('vaultui.cardNamed', { last4: card.last4 })} detail={t('vaultui.cardDetail', { network: card.network === 'unknown' ? t('vaultui.network.unknown') : networkNames[card.network], last4: card.last4, expiry: `${String(card.expiryMonth).padStart(2, '0')}/${card.expiryYear}` })}>
            <span className="pw-row-end">{card.expired && <span className="pw-chip" data-tone="bad">{t('vaultui.expired')}</span>}<Button kind="quiet" disabled={working || needsRefresh} onClick={() => { setOpenId(openId === card.id ? '' : card.id); setAdding(false); setNote(null); }}>{t(openId === card.id ? 'pwp.close' : 'pwp.open')}</Button></span>
          </SettingRow>
          {openId === card.id && <CardEditor key={`${card.id}-${card.revision}-${editorGeneration}`} item={card} close={() => setOpenId('')} changed={setCards} say={setNote} working={setWorking} unknown={() => setNeedsRefresh(true)}/>}
        </div>)}
        {!cards.length && !adding && <p className="pw-empty"><strong>{t('vaultui.noCards')}</strong><span>{t('vaultui.noCardsDetail')}</span></p>}
        {cards.length > 0 && !shown.length && <p className="pw-empty">{t('vaultui.noMatch')}</p>}
      </>}
      <p className="pw-live popup-status" role="status" aria-live="polite" data-bad={note?.bad || undefined}>{note?.text || ''}</p>
    </>}
  </SettingGroup>;
}
