import type {ReactNode} from 'react';
import {t} from '../../i18n';
import {agentOtherMain,planName} from './accountFlow';
import {currentLocale} from '../../i18n';
import type {AccountView,ComputerRow,SecurityState} from '../../runtime/account';
import {SettingAct,SettingGroup,SettingNote,SettingRow,Switch} from '../settings/controls';
import {Front,Headline,Hero,Keys} from '../settings/look/Look';
import {Key} from '../agent-ui/Parts';
import type {SyncBody,SyncView} from '../../runtime/sync';
import type {SheetKind} from './accountFlow';
import {SyncGroup} from './SyncGroup';
import {computerLine,computerTitle,dateText} from './securityFlow';

/** Settings › Account (the person at the top of the list), drawn from the account view (no hooks: the tests render it for every view). Not offered (`available` false): nothing at all.
 *  Signed out, the page is one invitation with Create account and Sign in (the main key). While a new account waits for its mailed code (`pending` 'code') or a sign-in for its authenticator code ('second') the box asks for
 *  that instead. Signed in: who it is with their points in front (`person`), then Sync when the engine offers it (SyncGroup.tsx), without it one calm line; then the computers, the ways in (password, phone, recovery words), and
 *  Sign out and Delete account last.
 *  Round 4 (account security; main sends `view.computers` / `view.security` only while its switches are on): "Your computers" (one row per session, this one marked and signing out through the Sign out sheet, the others ending their session at once,
 *  the soft limit of ten in one line) and the Security rows (two-step sign-in as a switch whose change asks for the password again, another authenticator, the recovery key).
 *  Every button is disabled while main is busy. A signed-out page never draws sync, whatever `sync` says. */
export function AccountPage({view,open,note,sync,computers,endComputer,security,person,peek,plan,now=Date.now()}:{/** PLANS: the agent's plan card, right under the person's own card (and on the invitation signed out) */plan?:ReactNode;view:AccountView;open:(kind:SheetKind)=>void;note?:string;sync?:{view:SyncView;busy:boolean;send:(body:SyncBody)=>void;now?:number;tabViewer?:{on:boolean;set:(on:boolean)=>void}};
 /** The account's sessions as main listed them (null: not loaded yet, 'error': it could not be). */computers?:ComputerRow[]|null|'error';endComputer?:(id:string)=>void;
 /** What the Security group says (null: not loaded yet). */security?:SecurityState|null;/** Who it is, for the box in front: the picture, the name, and what they have here. */person?:{face:ReactNode;name:string;points?:string;rank?:string;seal?:ReactNode};now?:number;/** what peeks out above the box (the Insider card, as drawn) */peek?:ReactNode}){
 if(!view.available&&!view.signIn)return null;
 const off=view.busy,blocked=view.problem==='storage'&&!view.signedIn;   // no protected storage here (a Linux computer with no keyring): Create and Sign in cannot work, so they are not offered; the one calm line below says why
 const act=(id:string,kind:SheetKind,title:string,value?:ReactNode,more:{danger?:boolean;detail?:string}={})=><SettingAct id={id} title={title} value={value} disabled={off} onPress={()=>open(kind)} {...more}/>;
 const key=(kind:SheetKind,text:string,main=false,anchor?:string)=><Key kind={main?'main':'quiet'} data-setting={anchor} disabled={off||(blocked&&(kind==='create'||kind==='sign-in'))} onClick={()=>open(kind)}>{text}</Key>;
 const problem=<>{view.problem&&<SettingNote>{t(view.problem==='offline'?'account.problem.offline':'account.problem.storage')}</SettingNote>}{note&&<SettingNote>{note}</SettingNote>}</>;
 if(!view.signedIn){
  const ask=view.pending==='code'?{id:'account-code',title:t('account.pending.title'),line:t('account.pending.detail'),keys:key('code',t('account.pending.open'),true)}
   :view.pending==='second'?{id:'account-second',title:t('account.pendingSecond.title'),line:t('account.pendingSecond.detail'),keys:key('second-step',t('account.pendingSecond.open'),true)}
   :view.unfinished?{id:'account-unfinished',title:t('account.unfinished.title'),line:t('account.unfinished.detail',{email:view.unfinished.email}),keys:key('forgot-start',t('account.unfinished.open'),true)}
   :view.agent?{id:'account-agent',title:t('account.agent.title',{email:view.agent.email}),line:t('account.agent.detail'),keys:key('sign-in',t('account.agent.open'),true)}:null;
  return <>
   <Hero id="sync-invite" label={t('sync.group')}>
    {ask&&<Headline id={ask.id} title={ask.title} line={ask.line}><Keys narrow>{ask.keys}</Keys></Headline>}
    {!view.agent&&<Headline id="account-sign-in" title={t('sync.invite.title')} line={t('sync.invite.detail')}><Keys narrow>{view.available&&key('create',t('account.create.title'))}{key('sign-in',t('account.signIn.title'),!view.pending)}</Keys></Headline>}
   </Hero>
   {problem}
   {plan}
  </>;
 }
 /* 15.1: signed in with Google, Microsoft or GitHub, there is no password and none is needed; the row says who keeps the key then, and a password can be added (the mailed code, then the password) */
 const none=view.passwordless===true;
 const password=view.available&&!view.keyless&&<SettingRow id="account-password" title={t('account.field.password')} detail={none?undefined:t('account.changePassword.detail')} say={none?t('account.password.none'):undefined}><button type="button" className="st-button" aria-label={t(none?'account.password.addTitle':'account.changePassword.title')} disabled={off} onClick={()=>open(none?'forgot-start':'change-password')}>{t(none?'account.password.add':'account.changePassword.open')}</button></SettingRow>;
 return <>
  {view.agentOther&&<Hero id="account-agent-other" label={t('account.agentOther.title')}>
   {/* Beta 15, one account a profile: this page and Acira's agent of this profile are on two accounts (from before the rule, or the agent kept its own). Nothing is switched without the person's word. */}
   {/* the main key: the account WITH a paid plan first, so one quick press never leaves the person without it (this page's when neither or both have one; none while a plan is not known) */}
   <Headline id="account-agent-other-ask" title={t('account.agentOther.title')} line={t('account.agentOther.detail',{mine:view.email??'',theirs:view.agentOther.email})+(view.agentOther.plan?' '+t('account.agentOther.plan',{email:view.agentOther.email,plan:planName(view.agentOther.plan)}):view.agentOther.planUnknown?' '+t('account.agentOther.planMaybe',{email:view.agentOther.email}):'')}><Keys narrow>{(()=>{const main=agentOtherMain(view.agentOther),mine=key('agent-use-mine',t('account.agentOther.useMine',{email:view.email??''}),main==='mine'),theirs=key('agent-use-theirs',t('account.agentOther.useTheirs',{email:view.agentOther.email}),main==='theirs');return main==='theirs'?<>{theirs}{mine}</>:<>{mine}{theirs}</>;})()}</Keys></Headline>
  </Hero>}
  <Hero id="account-you" label={t('account.group.account')}>
   {peek}
   <div className="sx-standing">{person?.face}<div className="sx-standing__words"><b className="sx-standing__name"><bdi>{person?.name??view.email??''}</bdi></b><span className="sx-standing__line">{person?<bdi>{view.email}</bdi>:t('account.signedIn')}</span></div>{person?.points&&<div className="sx-standing__end"><b className="sx-standing__points">{person.points}</b><span className="sx-standing__line sx-standing__rank">{person.seal&&<span className="pf-token" aria-hidden="true">{person.seal}</span>}{person.rank}</span></div>}</div>
  </Hero>
  {plan}
  {problem}
  {sync?.view.available
   ?<SyncGroup view={sync.view} busy={sync.busy||off} send={sync.send} now={sync.now??Date.now()} tabViewer={sync.tabViewer} />
   :view.keyless&&view.available?<Front><SettingGroup title={t('sync.group')}>{act('account-finish','sign-in',t('profiles.account.turnOnSync'),undefined,{detail:t('account.finish.detail')})}</SettingGroup></Front>
   :<SettingNote>{t(view.available?'account.syncLater':'profiles.account.syncForInsiders')}</SettingNote>}
  {view.computers&&<Front><SettingGroup title={t('account.computers.title')} id="account-computers">
   {Array.isArray(computers)&&computers.map(row=><SettingRow key={row.id} id={`account-computer-${row.id}`} title={computerTitle(row)} say={computerLine(row,now)}>
    {row.current&&<span className="st-muted">{t('account.computers.thisOne')}</span>}
    <button type="button" className="st-button" disabled={off} onClick={()=>{if(row.current)open('sign-out');else endComputer?.(row.id);}}>{t('account.computers.end')}</button>
   </SettingRow>)}
   {computers==='error'&&<SettingRow id="account-computers-error" title={t('account.computers.error')} />}
  </SettingGroup></Front>}
  {view.computers&&Array.isArray(computers)&&<SettingNote>{t('account.computers.limit',{count:10})}</SettingNote>}
  {/* the password and the account itself are the pass holder's to change here (main refuses both without one), and an account with no Acira password has none to change */}
  {view.security&&<Front><SettingGroup title={t('account.security.title')} id="account-security">
   {password}
   <SettingRow id="account-two-step" title={t('account.twoStep.title')} detail={t('account.twoStep.detail')}>
    <Switch checked={view.twoStep===true} label={t('account.twoStep.title')} disabled={off} onChange={next=>open(next?'two-step-on':'two-step-off')} />
   </SettingRow>
   {view.twoStep===true&&act('account-two-step-add','two-step-add',t('account.twoStep.addTitle'),undefined,{detail:t('account.twoStep.addDetail')})}
   <SettingRow id="account-recovery" title={t('account.recoveryKey.title')} detail={security?.recovery?undefined:t('account.recoveryKey.none')} say={security?.recovery?t('account.recoveryKey.made',{date:dateText(security.recovery.madeAt,currentLocale())}):undefined}>
    {security?.recovery&&<button type="button" className="st-button" disabled={off} onClick={()=>open('recovery-remove')}>{t('account.recoveryKey.remove')}</button>}
    <button type="button" className="st-button" disabled={off} onClick={()=>open('recovery-start')}>{security?.recovery?t('account.recoveryKey.makeNew'):t('account.recoveryKey.make')}</button>
   </SettingRow>
  </SettingGroup></Front>}
  <Front><SettingGroup title={t('account.group.account')}>
   {!view.security&&password}
   {act('account-sign-out','sign-out',t('account.signOut'),undefined)}
   {view.available&&(view.keyless?act('account-delete','sign-in',t('account.delete.title'),undefined,{danger:true,detail:t('account.delete.needsSignIn')}) /* 22 Dec: every account can be deleted; one from before 15.1 with no Acira password signs in once more first (main proves the deletion with that) */:act('account-delete','delete',t('account.delete.title'),undefined,{danger:true,detail:t('account.delete.detail')}))}
  </SettingGroup></Front>
 </>;
}
