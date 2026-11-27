import {t} from '../../i18n';
import {currentLocale} from '../../i18n';
import type {AccountView,ComputerRow,SecurityState} from '../../runtime/account';
import {SettingGroup,SettingNote,SettingRow,Switch} from '../settings/controls';
import type {SyncBody,SyncView} from '../../runtime/sync';
import type {SheetKind} from './accountFlow';
import {SyncGroup} from './SyncGroup';
import {computerLine,computerTitle,dateText} from './securityFlow';

/** Settings › Account, drawn from the account view (no hooks: the tests render it for every view). Not offered (`available` false): nothing at all. Signed out: Create an account and Sign in.
 *  While a new account waits for its mailed code (`pending` 'code') one more row, "Enter your code", opens the code sheet again. Signed in: the "You" block (email, Sign out), Change password, Delete account, and, when the engine offers sync (`sync.view.available`, never before: it ships off), the Sync group (SyncGroup.tsx); without it, one calm line that sync is still to come.
 *  Round 4 (account security; main sends `view.computers` / `view.security` only while its switches are on, so a build with both off draws exactly what it always did): "Your computers" after the You block (one row per session of the account, this
 *  one marked and signing out through the Sign out sheet, the others ending their session at once, the soft limit of ten in one line) and the Security group after Sync (two-step sign-in as a switch whose change asks for the password again,
 *  another authenticator, the recovery key). A signed-out page with a sign-in that waits for its authenticator code shows one row that opens that sheet again.
 *  Every button is disabled while main is busy. A signed-out page never draws sync, whatever `sync` says. */
export function AccountPage({view,open,note,sync,computers,endComputer,security,now=Date.now()}:{view:AccountView;open:(kind:SheetKind)=>void;note?:string;sync?:{view:SyncView;busy:boolean;send:(body:SyncBody)=>void;now?:number;tabViewer?:{on:boolean;set:(on:boolean)=>void}};
 /** The account's sessions as main listed them (null: not loaded yet, 'error': it could not be). */computers?:ComputerRow[]|null|'error';endComputer?:(id:string)=>void;
 /** What the Security group says (null: not loaded yet). */security?:SecurityState|null;now?:number}){
 if(!view.available)return null;
 const off=view.busy;
 const button=(kind:SheetKind,text:string,primary=false)=><button type="button" className={primary?'st-button primary':'st-button'} disabled={off} onClick={()=>open(kind)}>{text}</button>;
 return <>
  {view.signedIn?<>
   <SettingGroup title={t('account.group.you')}>
    <SettingRow id="account-you" title={view.email??''} detail={t('account.signedIn')}>{button('sign-out',t('account.signOut'))}</SettingRow>
    <SettingRow id="account-password" title={t('account.changePassword.title')} detail={t('account.changePassword.detail')}>{button('change-password',t('account.changePassword.open'))}</SettingRow>
    <SettingRow id="account-delete" title={t('account.delete.title')} detail={t('account.delete.detail')}>{button('delete',t('account.delete.open'))}</SettingRow>
   </SettingGroup>
   {view.computers&&<SettingGroup title={t('account.computers.title')} id="account-computers">
    {Array.isArray(computers)&&computers.map(row=><SettingRow key={row.id} id={`account-computer-${row.id}`} title={computerTitle(row)} detail={computerLine(row,now)}>
     {row.current&&<span className="st-muted">{t('account.computers.thisOne')}</span>}
     <button type="button" className="st-button" disabled={off} onClick={()=>{if(row.current)open('sign-out');else endComputer?.(row.id);}}>{t('account.computers.end')}</button>
    </SettingRow>)}
    {computers==='error'&&<SettingRow id="account-computers-error" title={t('account.computers.error')} />}
   </SettingGroup>}
   {view.computers&&Array.isArray(computers)&&<SettingNote>{t('account.computers.limit',{count:10})}</SettingNote>}
   {sync?.view.available
    ?<SyncGroup view={sync.view} busy={sync.busy||off} send={sync.send} now={sync.now??Date.now()} tabViewer={sync.tabViewer} />
    :<SettingNote>{t('account.syncLater')}</SettingNote>}
   {view.security&&<SettingGroup title={t('account.security.title')} id="account-security">
    <SettingRow id="account-two-step" title={t('account.twoStep.title')} detail={t('account.twoStep.detail')}>
     <Switch checked={view.twoStep===true} label={t('account.twoStep.title')} disabled={off} onChange={next=>open(next?'two-step-on':'two-step-off')} />
    </SettingRow>
    {view.twoStep===true&&<SettingRow id="account-two-step-add" title={t('account.twoStep.addTitle')} detail={t('account.twoStep.addDetail')}>{button('two-step-add',t('account.twoStep.addOpen'))}</SettingRow>}
    <SettingRow id="account-recovery" title={t('account.recoveryKey.title')} detail={security?.recovery?t('account.recoveryKey.made',{date:dateText(security.recovery.madeAt,currentLocale())}):t('account.recoveryKey.none')}>
     {security?.recovery&&<button type="button" className="st-button" disabled={off} onClick={()=>open('recovery-remove')}>{t('account.recoveryKey.remove')}</button>}
     {button('recovery-start',security?.recovery?t('account.recoveryKey.makeNew'):t('account.recoveryKey.make'))}
    </SettingRow>
   </SettingGroup>}
  </>:<>
   <SettingGroup title={t('account.group.account')}>
    {view.pending==='code'&&<SettingRow id="account-code" title={t('account.pending.title')} detail={t('account.pending.detail')}>{button('code',t('account.pending.open'),true)}</SettingRow>}
    {view.pending==='second'&&<SettingRow id="account-second" title={t('account.pendingSecond.title')} detail={t('account.pendingSecond.detail')}>{button('second-step',t('account.pendingSecond.open'),true)}</SettingRow>}
    <SettingRow id="account-create" title={t('account.create.title')} detail={t('account.create.detail')}>{button('create',t('account.create.open'),!view.pending)}</SettingRow>
    <SettingRow id="account-sign-in" title={t('account.signIn.title')} detail={t('account.signIn.detail')}>{button('sign-in',t('account.signIn.open'))}</SettingRow>
   </SettingGroup>
   <SettingNote>{t('account.without')}</SettingNote>
  </>}
  {view.problem&&<SettingNote>{t(view.problem==='offline'?'account.problem.offline':'account.problem.storage')}</SettingNote>}
  {note&&<SettingNote>{note}</SettingNote>}
 </>;
}
