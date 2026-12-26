import { isMac } from '../../../ui/platform';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { agentEnabledNow, useAgentEnabled } from '../agentSwitch';
import { passwordsAvailable, pw, readable, subscribePasswordsLock, type PwDenied, type PwFlags, type PwImportPreview, type PwItem, type PwNever, type PwStatus } from '../../passwords/client';
import {vaultChatAvailable,vaultChatDraft,openVaultChatDraft,type VaultChatDraft} from '../../passwords/agent-draft';
import { CardsManager } from '../../passwords/CardsManager';
import { VaultResponseFence } from '../../passwords/cards';
import { SiteMark } from '../../rewind/SiteIcon';
import { EmailMasks } from '../../passwords/EmailMasks';
import { currentLocale, useT } from '../../../i18n';
import { SettingAct, SettingGroup, SettingNote, SettingRow, Switch } from '../controls';
import type { SettingsPanel, SettingsPanelProps } from '../panels';
import { Front, Hero, Inside } from '../look/Look';
import './passwords.css';

type Answer = { denied?: PwDenied; error?: { code: string; message: string }; cancelled?: boolean };
type Note = { text: string; bad?: boolean } | null;
const when = (at: number) => new Date(at).toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
const Button = ({ kind = 'secondary', danger, children, ...rest }: { kind?: 'primary' | 'secondary' | 'quiet'; danger?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) =>
  <button type="button" {...rest} className={`acira-button acira-button-${kind}${danger ? ' pw-danger' : ''}${rest.className ? ` ${rest.className}` : ''}`}>{children}</button>;

/** Add or open one saved login. Showing, copying and editing ask your system to verify you; the password is fetched only then. */
function Editor({ item, onClose, onChanged, say }: { item: PwItem | null; onClose: () => void; onChanged: (items: PwItem[]) => void; say: (note: Note) => void }) {
  const t = useT(), waiting = t(isMac() ? 'pwp.waiting.mac' : 'pwp.waiting');
  const [fields, setFields] = useState({ origin: item?.origin ?? 'https://', username: item?.username ?? '', password: '', note: '' });
  const [shown, setShown] = useState(false), [editing, setEditing] = useState(!item), [busy, setBusy] = useState(''), [confirmDelete, setConfirmDelete] = useState(false);
  const hide = useRef<ReturnType<typeof setTimeout>>(undefined), fence = useRef(new VaultResponseFence());
  const secretGeneration = useRef(0), hasSecret = useRef(false); hasSecret.current = Boolean(fields.password || fields.note);
  const savedItem = Boolean(item);
  const conceal = useCallback(() => { secretGeneration.current++; clearTimeout(hide.current); setShown(false); setFields(previous => ({ ...previous, password: '', note: '' })); if (savedItem) setEditing(false); }, [savedItem]);
  useEffect(() => {
    /* with the agent on, a secret on screen is taken away as soon as the window is left; with it off this editor behaves as before */
    const blurred = () => { if (hasSecret.current && agentEnabledNow()) conceal(); };
    const hidden = () => { if (document.hidden) blurred(); };
    window.addEventListener('blur', blurred); document.addEventListener('visibilitychange', hidden);
    return () => { clearTimeout(hide.current); fence.current.retire(); secretGeneration.current++; window.removeEventListener('blur', blurred); document.removeEventListener('visibilitychange', hidden); };
  }, [conceal]);
  const dismiss = () => { fence.current.retire(); conceal(); onClose(); };
  const guard = async <T extends Answer>(label: string, request: Parameters<typeof pw>[0]): Promise<T | null> => {
    const ticket = fence.current.ticket(); setBusy(label);
    try { const result = await pw<T>(request); if (!fence.current.current(ticket)) return null; if (result.denied) { say({ text: result.denied.message, bad: true }); return null; } if (result.error) { say({ text: result.error.message, bad: true }); return null; } if (result.cancelled) return null; return result; }
    catch (failure) { if (fence.current.current(ticket)) say({ text: readable(failure), bad: true }); return null; } finally { if (fence.current.current(ticket)) setBusy(''); }
  };
  const reveal = async () => {
    if (!item) return true;
    const secret = ++secretGeneration.current;
    const result = await guard<Answer & { password: string; note: string }>(waiting, { type: 'passwords.reveal', id: item.id });
    if (!result || secret !== secretGeneration.current || (agentEnabledNow() && (document.hidden || !document.hasFocus()))) return false;
    setFields(previous => ({ ...previous, password: result.password, note: result.note }));setShown(true);
    clearTimeout(hide.current);hide.current = setTimeout(agentEnabledNow() ? conceal : () => { setShown(false); if (!editing) setFields(previous => ({ ...previous, password: '', note: '' })); }, 20000);
    return true;
  };
  const copy = async (field: 'password' | 'username') => {
    if (!item) return;
    const result = await guard<Answer & { clearsInMs: number }>(field === 'password' ? waiting : '', { type: 'passwords.copy', id: item.id, field });
    if (result) say({ text: field === 'password' ? t('pwp.passwordCopied') : t('pwp.usernameCopied') });
  };
  const save = async () => {
    if (item) {
      const patch: Record<string, string> = {};
      if (fields.origin !== item.origin) patch.origin = fields.origin;
      if (fields.username !== item.username) patch.username = fields.username;
      patch.password = fields.password;patch.note = fields.note;
      const result = await guard<Answer & { items: PwItem[] }>(waiting, { type: 'passwords.update', id: item.id, ...patch });
      if (result) { onChanged(result.items); say({ text: t('pwp.saved') }); onClose(); }
    } else {
      const result = await guard<Answer & { items: PwItem[] }>(t('pwp.saving'), { type: 'passwords.save', origin: fields.origin, username: fields.username, password: fields.password, note: fields.note || undefined });
      if (result) { onChanged(result.items); say({ text: t('pwp.saved') }); onClose(); }
    }
  };
  const generate = async () => { const result = await guard<Answer & { password: string }>('', { type: 'passwords.generate' }); if (result) { setFields(previous => ({ ...previous, password: result.password })); setShown(true); } };
  const remove = async () => { if (!item) return; const result = await guard<Answer & { items: PwItem[] }>('', { type: 'passwords.delete', id: item.id }); if (result) { onChanged(result.items); say({ text: t('pwp.deleted') }); onClose(); } };
  const set = (key: keyof typeof fields) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setFields(previous => ({ ...previous, [key]: event.target.value }));
  const masked = item && !shown && !editing;
  return <div className="pw-editor" role="group" aria-label={item ? t('pwp.editorNamed', { host: item.host }) : t('pwp.addAria')} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); dismiss(); } }}>
    <label className="pw-field"><span>{t('pwp.website')}</span><input className="ab-input" value={fields.origin} readOnly={!editing} spellCheck={false} onChange={set('origin')} autoFocus={!item}/></label>
    <label className="pw-field"><span>{t('pwp.username')}</span><input className="ab-input" value={fields.username} readOnly={!editing} spellCheck={false} autoComplete="off" onChange={set('username')}/></label>
    <label className="pw-field"><span>{t('pwp.password')}</span>
      <span className="pw-secret">
        <input className="ab-input" type={shown || (editing && !item) ? 'text' : 'password'} value={masked ? '••••••••••••' : fields.password} readOnly={!editing || (!!item && !shown)} spellCheck={false} autoComplete="new-password" onChange={set('password')}/>
        {item && <Button kind="quiet" disabled={!!busy} onClick={() => { if (shown) { setShown(false); if (!editing) setFields(p => ({ ...p, password: '', note: '' })); } else void reveal(); }}>{busy === waiting ? waiting : shown ? t('pwp.hide') : t('pwp.show')}</Button>}
        {item && <Button kind="quiet" disabled={!!busy} onClick={() => void copy('password')}>{t('pwp.copy')}</Button>}
        {!item && <Button kind="quiet" onClick={() => void generate()}>{t('pwp.suggest')}</Button>}
      </span>
    </label>
    {(editing || shown) && <label className="pw-field"><span>{t('pwp.note')}</span><textarea className="ab-input" value={fields.note} readOnly={!editing} rows={2} onChange={set('note')}/></label>}
    <div className="pw-editor-actions">
      {item && <Button kind="quiet" disabled={!!busy} onClick={() => void copy('username')}>{t('pwp.copyUsername')}</Button>}
      {item && <Button kind="quiet" danger onBlur={() => setConfirmDelete(false)} onClick={() => { if (confirmDelete) void remove(); else setConfirmDelete(true); }}>{confirmDelete ? t('pwp.deletePassword') : t('pwp.deleteEllipsis')}</Button>}
      <span className="pw-spacer"/>
      <Button onClick={dismiss}>{editing && !item ? t('pwp.cancel') : t('pwp.close')}</Button>
      {item && !editing && <Button disabled={!!busy} onClick={async () => { if (await reveal()) setEditing(true); }}>{t('pwp.edit')}</Button>}
      {editing && <Button kind="primary" disabled={!!busy || !fields.password || !fields.origin} onClick={() => void save()}>{busy ? busy : item ? t('pwp.save') : t('pwp.savePassword')}</Button>}
    </div>
  </div>;
}

// A profile change retires every editor, preview, search and asynchronous response with the old profile.
function Passwords(props: SettingsPanelProps) {
  return <ProfilePasswords key={props.state.activeBrowserProfileId} {...props}/>;
}

function ProfilePasswords({ state, dispatch }: SettingsPanelProps) {
  const t = useT(), waiting = t(isMac() ? 'pwp.waiting.mac' : 'pwp.waiting');
  // W-SYNC3: the vault lock, the Cards manager and "Saved logins and cards in Acira tasks" exist for Acira's agent. With the agent OFF this page is the browser's own (upstream's):
  // the list is open, nothing is gated behind an unlock. Turning the agent on locks the vault (main) and this page follows.
  const agentEnabled = useAgentEnabled();
  const isPrivate = Boolean(state.browserProfiles.find(p => p.id === state.activeBrowserProfileId)?.private);
  const [status, setStatus] = useState<PwStatus | null>(null), [items, setItems] = useState<PwItem[]>([]), [never, setNever] = useState<PwNever[]>([]);
  const agentOn = agentEnabled || status?.locked === true; // a locked vault is the agent layer by definition: never a page with no way to unlock it
  const [flags, setFlags] = useState<Record<string, PwFlags>>({}), [summary, setSummary] = useState({ total: 0, weak: 0, reused: 0 });
  const [query, setQuery] = useState(''), [openId, setOpenId] = useState(''), [adding, setAdding] = useState(false), [note, setNote] = useState<Note>(null), [busy, setBusy] = useState('');
  const fence = useRef(new VaultResponseFence()), latestRead = useRef(0);
  const draftOwnerKey=state.activeBrowserProfileId+':'+state.activeTabId;
  const [draftBusy,setDraftBusy]=useState(''),[draftNote,setDraftNote]=useState<{owner:string;text:string}|null>(null),draftPending=useRef<VaultChatDraft|null>(null),draftSending=useRef<object|null>(null),draftOwner=useRef(draftOwnerKey);
  if(draftOwner.current!==draftOwnerKey){draftOwner.current=draftOwnerKey;draftPending.current=null;draftSending.current=null;}
  const [viewGeneration, setViewGeneration] = useState(0), [lockPending, setLockPending] = useState(false), [lockUnknown, setLockUnknown] = useState(false);
  const verifying = useRef(false); verifying.current = Boolean(busy) || lockPending;
  const [preview, setPreview] = useState<PwImportPreview | null>(null), [imported, setImported] = useState<{ text: string; token?: string } | null>(null), [confirmAll, setConfirmAll] = useState(false);
  const conceal = useCallback(() => {
    fence.current.retire(); latestRead.current++;
    setItems([]); setNever([]); setFlags({}); setSummary({ total: 0, weak: 0, reused: 0 });
    setOpenId(''); setAdding(false); setPreview(null); setImported(null); setConfirmAll(false); setNote(null); setQuery(''); setBusy('');
    setViewGeneration(value => value + 1);
  }, []);
  useEffect(()=>subscribePasswordsLock(()=>{
    // The shared native service can Lock from another window or the OS. Retire every pending reveal/unlock immediately.
    conceal();setLockPending(false);setLockUnknown(false);setStatus(previous=>({...previous,ok:false,locked:true}));
  }),[conceal]);

  async function openSavedItemChat(){
    if(draftSending.current)return;
    const owner=draftOwner.current,request=draftPending.current?.tab_id===state.activeTabId?draftPending.current:vaultChatDraft(state.activeTabId),ticket={};
    draftPending.current=request;draftSending.current=ticket;setDraftBusy(owner);setDraftNote(null);
    try{
      const value=await openVaultChatDraft(request);if(draftOwner.current!==owner||draftSending.current!==ticket)return;
      draftPending.current=null;setDraftNote({owner,text:t(value.state==='queued'||value.state==='transferred'?'vaultui.chatOpened':'vaultui.chatNotOpened')});
    }catch{if(draftOwner.current===owner&&draftSending.current===ticket)setDraftNote({owner,text:t('vaultui.chatUnconfirmed')});}
    finally{if(draftSending.current===ticket){draftSending.current=null;setDraftBusy('');}}
  }
  const load = useCallback(async () => {
    if (!passwordsAvailable() || isPrivate) return;
    const ticket = fence.current.ticket(), read = ++latestRead.current;
    const current = () => fence.current.current(ticket) && latestRead.current === read;
    try {
      const next = await pw<PwStatus>({ type: 'passwords.status' }); if (!current()) return;
      setStatus(next); setLockUnknown(false);
      if (!next.ok || (agentEnabled && next.locked !== false)) { conceal(); return; }
      const list = await pw<{ items?: PwItem[]; never?: PwNever[] }>({ type: 'passwords.list' }); if (!current()) return;
      if (!Array.isArray(list.items) || !Array.isArray(list.never)) { conceal(); setStatus(null); setNote({ text: t('pwp.cantOpen'), bad: true }); return; }
      setItems(list.items); setNever(list.never);
      const check = await pw<{ total: number; weak: number; reused: number; flags: Record<string, PwFlags> }>({ type: 'passwords.check' }); if (!current()) return;
      setFlags(check.flags); setSummary({ total: check.total, weak: check.weak, reused: check.reused });
    } catch { if (current()) { conceal(); setStatus(null); setNote({ text: t('pwp.cantOpen'), bad: true }); } }
  }, [isPrivate, conceal, t, agentEnabled]);
  useEffect(() => {
    // Returning from the OS verification prompt must not retire that very unlock with a still-locked status read.
    void load(); const focused = () => { if (!verifying.current && agentEnabledNow()) void load(); }; window.addEventListener('focus', focused);
    return () => { fence.current.retire(); window.removeEventListener('focus', focused); };
  }, [load]);
  const lock = async () => {
    conceal(); setLockUnknown(false); setLockPending(true); setStatus(previous => ({ ...previous, ok: false, locked: true }));
    const ticket = fence.current.ticket();
    try {
      const reply = await pw<Answer & { locked?: boolean; status?: PwStatus }>({ type: 'passwords.lock' }); if (!fence.current.current(ticket)) return;
      if (reply.locked !== true || reply.status?.locked !== true) { setLockUnknown(true); return; }
      setStatus(reply.status);
    } catch { if (fence.current.current(ticket)) setLockUnknown(true); }
    finally { if (fence.current.current(ticket)) setLockPending(false); }
  };
  const unlock = async () => {
    const ticket = fence.current.ticket(); setBusy(waiting); setNote(null);
    try {
      const reply = await pw<Answer & { unlocked?: boolean; status?: PwStatus }>({ type: 'passwords.unlock' }); if (!fence.current.current(ticket)) return;
      if (reply.unlocked !== true || reply.status?.locked !== false || !reply.status.ok) { setNote({ text: t('vaultui.unlockFailed'), bad: true }); return; }
      setStatus(previous => ({ ...previous, ...reply.status })); await load();
    } catch { if (fence.current.current(ticket)) setNote({ text: t('vaultui.unlockFailed'), bad: true }); }
    finally { if (fence.current.current(ticket)) setBusy(''); }
  };
  const changed = (next: PwItem[]) => { setItems(next); void load(); };
  const shown = useMemo(() => { const q = query.trim().toLowerCase(); return q ? items.filter(item => item.host.toLowerCase().includes(q) || item.username.toLowerCase().includes(q)) : items; }, [items, query]);
  const act = async <T extends Answer>(label: string, request: Parameters<typeof pw>[0], ok: (result: T) => void) => {
    const ticket = fence.current.ticket(); setBusy(label);
    try { const result = await pw<T>(request); if (!fence.current.current(ticket)) return; if (result.denied) setNote({ text: result.denied.message, bad: true }); else if (result.error) setNote({ text: result.error.message, bad: true }); else if (!result.cancelled) ok(result); }
    catch (failure) { if (fence.current.current(ticket)) setNote({ text: readable(failure), bad: true }); } finally { if (fence.current.current(ticket)) setBusy(''); }
  };
  if (!passwordsAvailable()) return null;
  if (isPrivate) return <SettingGroup><SettingRow id="passwords-offer" title={t('pwp.privateTitle')} detail={t('pwp.privateDetail')}/></SettingGroup>;
  const usable = agentOn ? Boolean(status?.ok && status.locked === false && !lockPending && !lockUnknown) : !(status && !status.ok);
  const locked = agentOn && status?.locked === true;
  const unusable = !usable;
  return <>
    {agentOn && <Front><SettingGroup title={t('vaultui.title')}>
      <SettingRow id="passwords-lock" title={t(lockPending ? 'vaultui.locking' : locked ? 'vaultui.locked' : 'vaultui.unlocked')} detail={t(usable ? 'vaultui.unlockedDetail' : 'vaultui.lockedDetail')}>
        <span className="pw-row-end pw-vault-actions">
          {(locked || !status) && <Button kind="primary" disabled={!!busy || lockPending || lockUnknown || status?.available === false} onClick={() => void unlock()}>{busy || t('vaultui.unlock')}</Button>}
          {(!locked || !!busy) && <Button disabled={lockPending} onClick={() => void lock()}>{t('vaultui.lock')}</Button>}
          <Button disabled={lockPending || !!busy} onClick={() => void load()}>{t('vaultui.refresh')}</Button>
        </span>
      </SettingRow>
      {!status && <p className="pw-note" role="status">{t('vaultui.loading')}</p>}
      {locked && status?.available === false && <p className="pw-note" data-bad role="alert">{status.message || t('pwp.cantOpen')}</p>}
      {lockUnknown && <p className="pw-note" data-bad role="alert">{t('vaultui.lockUnknown')}</p>}
      {note && !usable && <p className="pw-live" role="status" data-bad={note.bad || undefined}>{note.text}</p>}
    </SettingGroup></Front>}
    {usable && <Fragment key={viewGeneration}>
      <Hero id="passwords" label={t('pwp.savedPasswords')}><Inside><SettingGroup title={t('pwp.savedPasswords')} id="passwords-list" about={`${t(isMac() ? 'pwp.note.encrypted.mac' : 'pwp.note.encrypted')}${items.length ? ` ${t('pwp.lastChange', { date: when(Math.max(...items.map(item => item.updatedAt))) })}` : ''}`}>
        <div className="pw-bar">
          <label className="pw-search" data-placeholder={t('pwp.search')}><svg viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25L13 13"/></svg><input type="search" className="pw-search-input ab-input" placeholder={t('pwp.search')} aria-label={t('pwp.search')} value={query} onChange={event => setQuery(event.target.value)}/></label>
        </div>
        {summary.total > 0 && <p className="pw-summary" aria-live="polite">{summary.weak || summary.reused ? [summary.weak && t('pwp.weakCount', { count: summary.weak }), summary.reused && t('pwp.reusedCount', { count: summary.reused })].filter(Boolean).join(' · ') : t('pwp.allStrong', { count: summary.total })}<span>{t('pwp.checkedHere')}</span></p>}
        {adding && <Editor item={null} onClose={() => setAdding(false)} onChanged={changed} say={setNote}/>}
        {shown.map(item => <div key={item.id} className="pw-item" data-open={openId === item.id || undefined}>
          <SettingRow title={item.host}>
            <span className="pw-row-end">
              <span className="sx-value">{item.username || t('pwp.noUsername')}</span>
              <SiteMark url={item.origin} size={16}/>
              {flags[item.id]?.strength === 'weak' && <span className="pw-chip" data-tone="bad">{t('pwp.weak')}</span>}
              {flags[item.id]?.reused ? <span className="pw-chip" data-tone="warn">{t('pwp.reused')}</span> : null}
              {flags[item.id]?.strength === 'fair' && !flags[item.id]?.reused ? <span className="pw-chip">{t('pwp.fair')}</span> : null}
              <Button kind="quiet" onClick={() => { setOpenId(openId === item.id ? '' : item.id); setAdding(false); }}>{openId === item.id ? t('pwp.close') : t('pwp.open')}</Button>
            </span>
          </SettingRow>
          {openId === item.id && <Editor item={item} onClose={() => setOpenId('')} onChanged={changed} say={setNote}/>}
        </div>)}
        {!items.length && !adding && <p className="pw-empty"><strong>{t('pwp.noSaved')}</strong><span>{t('pwp.noSavedBody')}</span></p>}
        {items.length > 0 && !shown.length && <p className="pw-empty"><span>{t('pwp.noMatch', { query: query.trim() })}</span></p>}
        <p className="pw-live popup-status" role="status" aria-live="polite" data-bad={note?.bad || undefined}>{note?.text || ''}</p>
      </SettingGroup></Inside></Hero>
    </Fragment>}
    <Front><SettingGroup>
      <SettingRow id="passwords-offer" title={t('pwp.offer')} detail={t('pwp.offerDetail')}>
        <Switch checked={status?.enabled ?? true} disabled={!status || unusable === true} label={t('pwp.offer')} onChange={enabled => void act('', { type: 'passwords.settings', enabled }, () => setStatus(previous => previous && { ...previous, enabled }))}/>
      </SettingRow>
      {unusable && !locked && status && <p className="pw-note" data-bad role="alert">{status?.message || t('pwp.cantOpen')}</p>}
      {/* as drawn: Add password is a row under the list; it opens the form at the top of the list */}
      {usable && <SettingAct id="passwords-add" title={t('pwp.addPassword')} onPress={() => { setAdding(true); setOpenId(''); document.querySelector('[data-setting="passwords"]')?.scrollIntoView({ block: 'nearest' }); }} />}
    </SettingGroup></Front>
    {usable && <Fragment key={viewGeneration + 0.5}>
      {agentOn && <CardsManager available={status?.cardsAvailable === true}/>}
      <EmailMasks dispatch={dispatch}/>
      <SettingGroup title={t('pwp.importExport')}>
        <SettingRow id="passwords-import" title={t('pwp.importCsv')} detail={t('pwp.importCsvDetail')}>
          <Button disabled={!!busy} onClick={() => void act<Answer & PwImportPreview>(t('pwp.choosing'), { type: 'passwords.import.preview' }, result => { if (result.unreadable) setNote({ text: result.unreadable, bad: true }); else { setImported(null); setPreview(result); } })}>{t('pwp.importBtn')}</Button>
        </SettingRow>
        {preview?.token && <div className="pw-preview" role="group" aria-label={t('pwp.importPreview')}>
          <p><strong>{preview.name}</strong>: {[t('pwp.prevNew', { count: preview.new ?? 0 }), preview.update ? t('pwp.prevUpdated', { count: preview.update }) : '', preview.same ? t('pwp.prevSame', { count: preview.same }) : '', preview.skipped ? t('pwp.prevSkipped', { count: preview.skipped }) : ''].filter(Boolean).join(t('pwp.sep'))}{t('pwp.stop')}</p>
          <div className="pw-editor-actions"><span className="pw-spacer"/><Button onClick={() => setPreview(null)}>{t('pwp.cancel')}</Button><Button kind="primary" disabled={!!busy || !(preview.new || preview.update)} onClick={() => void act<Answer & { added: number; updated: number; failed: number; items: PwItem[] }>(t('pwp.importing'), { type: 'passwords.import.apply', token: preview.token! }, result => { changed(result.items); setImported({ text: `${t('pwp.importedCount', { count: result.added })}${result.updated ? `${t('pwp.sep')}${t('pwp.importedUpdated', { count: result.updated })}` : ''}${t('pwp.stop')}`, token: preview.token }); setPreview(null); })}>{busy === t('pwp.importing') ? t('pwp.importing') : t('pwp.import')}</Button></div>
        </div>}
        {imported && <p className="pw-live">{imported.text} {t('pwp.fileStillPlain')} {imported.token && <button type="button" className="pw-link" onClick={() => void act<Answer & { fileDeleted: boolean }>('', { type: 'passwords.import.delete-file', token: imported.token! }, result => setImported({ text: result.fileDeleted ? t('pwp.fileDeleted') : t('pwp.fileCantDelete') }))}>{t('pwp.deleteFile')}</button>}</p>}
        <SettingRow id="passwords-export" title={t('pwp.exportCsv')} detail={t(isMac() ? 'pwp.exportCsvDetail.mac' : 'pwp.exportCsvDetail')}>
          <Button disabled={!!busy || !items.length} onClick={() => void act<Answer & { exported?: number; empty?: boolean; name?: string }>(waiting, { type: 'passwords.export' }, result => setNote(result.empty ? { text: t('pwp.exportEmpty') } : { text: t('pwp.exportDone', { count: result.exported ?? 0, name: result.name ?? '' }) }))}>{busy === waiting ? waiting : t('pwp.exportBtn')}</Button>
        </SettingRow>
        <SettingRow id="passwords-delete-all" title={t('pwp.deleteAllTitle')} detail={t('pwp.deleteAllDetail')}>
          <Button danger disabled={!!busy || !items.length} onBlur={() => setConfirmAll(false)} onClick={() => { if (!confirmAll) { setConfirmAll(true); return; } setConfirmAll(false); void act<Answer & { deleted?: number; items?: PwItem[] }>(waiting, { type: 'passwords.deleteAll' }, result => { changed(result.items ?? []); setNote({ text: t('pwp.deletedCount', { count: result.deleted ?? 0 }) }); })}}>{confirmAll ? t('pwp.deleteAll') : t('pwp.deleteAllEllipsis')}</Button>
        </SettingRow>
      </SettingGroup>
      {never.length > 0 && <SettingGroup title={t('pwp.neverSaved')} id="passwords-never">
        {never.map(site => <SettingRow key={site.id} title={site.origin.replace(/^https?:\/\//, '')} detail={t('pwp.neverDetail')}>
          <Button kind="quiet" onClick={() => void act<Answer & { never: PwNever[] }>('', { type: 'passwords.never.remove', id: site.id }, result => setNever(result.never))}>{t('pwp.remove')}</Button>
        </SettingRow>)}
      </SettingGroup>}
    </Fragment>}
    {agentOn && <SettingGroup title={t('vaultui.agentTitle')} id="passwords-agent-access">
      <SettingRow title={t('vaultui.agentUnavailableTitle')} detail={t('vaultui.agentUnavailable')}>
        {vaultChatAvailable()&&<Button disabled={draftBusy===draftOwnerKey||isPrivate||!state.activeTabId} onClick={()=>void openSavedItemChat()}>{t('vaultui.openChat')}</Button>}
      </SettingRow>
      {draftNote?.owner===draftOwnerKey&&<p className="pw-note" role="status">{draftNote.text}</p>}
      {/* a safety notice 14.11 shows for a reason: one short line, the whole of it read out (22 Dec) */}
      <p className="sx-line" aria-description={t('vaultui.agentSeparation')}>{t('vaultui.agentSeparationShort')}</p>
    </SettingGroup>}
  </>;
}
const panel: SettingsPanel = { section: 'Passwords', icon: 'KeyRound', order: 22, Component: Passwords };
export default panel;
