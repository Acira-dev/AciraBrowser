import {useEffect,useSyncExternalStore} from 'react';

/* Optional accounts (email and password), the interface's side. Like feedback.ts, the interface never holds a secret or a server answer of its own: it asks main over the SAME bridge
   function (window.acira.feedback, the 'acira:feedback' channel) with a typed `account.*` message and shows what main's `view` says. The answer is read from the `account` bag of the
   reply ({account:{view,ok,error}}, the way insiderCall reads `insider`); a flat reply ({view,ok,error}) is accepted too. A password is only ever in the message of ONE call: it is never
   kept, logged or put in a store here. */

export interface AccountView{
 /** False while the account service is not offered in this build or profile: then no Account row, page or search entry is shown at all. */available:boolean;
 /** Someone can sign in to an account they already have from this profile, with or without an Insider pass (`available` still says whether the whole account feature is offered). */signIn?:boolean;
 /** The addresses signed in on this computer's OTHER profiles, by profile id. */others?:Record<string,string>;
 /** The providers the sign-in sheet offers, in order. */providers?:Provider[];
 /** A provider sign-in on its way or just over (main keeps it, so the sheet finds it again after the person was in the provider's tab). */provider?:ProviderState;
 /** Signed in before 15.1 with no Acira password (an account that held nothing and was kept): no sync until they sign in once more. */keyless?:boolean;
 /** 15.1: signed in with Google, Microsoft or GitHub and no Acira password: it syncs like any other, and nothing asks for one (the service keeps the key; a password can be added). */passwordless?:boolean;
 /** The Insider pass, card and points here came with the account that is signed in: they go with it at Sign out. */passLeaves?:boolean;
 /** Signed out: a pass an account had brought was put away here without the person's doing, and they have not been told yet. 'deleted': the account was deleted; 'ended': the service ended the session (it does not always say why). */passAway?:'deleted'|'ended';
 signedIn:boolean;email:string|null;
 /** A call is running in main: every button on the page and in the sheets is disabled. */busy:boolean;
 /** Why the account cannot do its work now (one calm line on the page), null when nothing is wrong. */problem:null|'offline'|'storage';
 /** 'code': a new account is waiting for the code that was mailed to it (the code sheet opens again, for example when Settings is opened a second time); 'second': a sign-in is waiting for the code from the person's authenticator app (round 4); null otherwise. Main sends no `pending` before round 2: that reads as null. */pending:null|'code'|'second';
 /** Round 4 (account security): main sends these three ONLY while its switches are on (COMPUTERS_ENABLED / SECURITY_ENABLED): "Your computers" is offered, the Security group is offered, and the account has a verified second step. Absent reads as false: the page then draws nothing of them. */
 computers?:boolean;security?:boolean;twoStep?:boolean;
 /** 14.10: signed in to Acira through Acira's agent but not on this page yet (main sends it only then): the page shows that address and asks only for the password that opens sync here. */
 agent?:{email:string};
 /** Beta 15 (security review H6): a create whose mailed code was taken but whose password was never set (Acira stopped in between): the page leads to Forgot password for this address. */unfinished?:{email:string};
 /** Beta 15, one account a profile: signed in here AND Acira's agent of this profile on ANOTHER account (`plan`: that account's paid plan, or null). The page shows both and the person chooses. */agentOther?:{email:string;plan:string|null;/** the agent has not heard yet whether there is a plan */planUnknown?:boolean;/** only when that account has a plan: THIS page's account's paid plan (null: none) */minePlan?:string|null;/** ... not known yet */minePlanUnknown?:boolean};
 /** AI in this build asks for an Acira account (main sends it only then): the line under the page's title says so. */aiAccount?:boolean;
}
export const NO_ACCOUNT:AccountView={available:false,signedIn:false,email:null,busy:false,problem:null,pending:null};

/* One type per message of the contract's table (ACCOUNTS-ROUND-2.md, "Messages"). There is no "address taken" code: the create answer is neutral, so the interface can never say it. */
export type CreateError='invalid_email'|'weak_password'|'not_allowed'|'offline'|'rate_limited'|'network_limit'|'busy_hour'|'mail_busy'|'clock'|'storage'|'failed';
export type ConfirmError='wrong_code'|'expired_code'|'offline'|'rate_limited'|'prepared'|'failed';
export type ResendError='rate_limited'|'offline'|'failed';
export type SignInError='wrong'|'key_missing'|'offline'|'rate_limited'|'storage'|'failed'|'agent_other'|'unfinished';
export type StartFreshError='wrong'|'offline'|'storage'|'failed';
export type ForgotStartError='offline'|'rate_limited';
export type ForgotFinishError='wrong_code'|'expired_code'|'weak_password'|'offline'|'storage'|'failed';
export type ChangePasswordError='wrong'|'weak_password'|'offline'|'failed';
export type DeleteError='wrong'|'has_password'|'offline'|'failed';
/* Round 4: the security messages (desktop/account/account-service.cjs, "ROUND 4"). `wrong_second` / `second_step` / `wrong_recovery` belong to forgot-finish. */
export type SecondStepError='wrong_code'|'expired_code'|'offline'|'rate_limited'|'key_missing'|'storage'|'failed';
export type SecurityError='wrong'|'wrong_code'|'expired_code'|'wrong_words'|'expired_key'|'offline'|'rate_limited'|'failed';
/** 'loses_copy': nothing was changed yet; the synced copy of the account would start over, and the person is asked first. */
export type RecoveryForgotError='second_step'|'wrong_second'|'wrong_recovery'|'loses_copy';
/** A sign-in may also end on another profile of this computer, or out of time. */
export type WayInError='elsewhere'|'timeout'|/** another account is signed in on this profile: nothing is written over it */'other_account'|/** the account got its first password meanwhile: that one is asked */'has_password';
export type AccountError=WayInError|CreateError|ConfirmError|ResendError|SignInError|StartFreshError|ForgotStartError|ForgotFinishError|ChangePasswordError|DeleteError|SecondStepError|SecurityError|RecoveryForgotError;

/** One message of the contract, without the profile id (the sheets build these). */
export type AccountBody=
 |{type:'account.state'|'account.sign-out'|'account.pass-away-seen'|'account.resend-code'}
 |{type:'account.create';email:string;password:string}
 |{type:'account.sign-in'|'account.start-fresh';email:string;password:string;/** New profile: it is made once the account is open. */forNew?:boolean;/** Beta 15: the person read the question naming the agent's other account and its plan, and goes on. */agentSwitch?:boolean}
 |{type:'account.agent-use-mine';/** none for an account that has no password */password?:string}
 |{type:'account.agent-use-theirs'}
 |{type:'account.provider-start';provider:Provider;forNew?:boolean}
 |{type:'account.provider-finish';/** none at the stage 'ready' */password?:string}
 |{type:'account.provider-focus'|'account.provider-cancel'|'account.provider-keep'}
 |{type:'account.confirm';code:string}
 |{type:'account.forgot-start';email:string}
 |{type:'account.forgot-finish';email:string;code:string;password:string;recovery?:string;second?:string;forNew?:boolean;/** The person has read that the synced copy starts over (after the answer 'loses_copy'). */lose?:boolean}
 |{type:'account.forgot-cancel'}
 |{type:'account.change-password';current:string;password:string}
 |{type:'account.delete';/** none for an account that has no password */password?:string}
 |{type:'account.second-step'|'account.two-step-confirm';code:string}
 |{type:'account.computers'|'account.security'|'account.two-step-cancel'}
 |{type:'account.computer-end';id:string}
 |{type:'account.two-step-start'|'account.two-step-off'|'account.recovery-make'|'account.recovery-remove';password:string}
 |{type:'account.recovery-confirm';password:string;answers:string};
/** The three ways in beside e-mail and password. */
export type Provider='google'|'microsoft'|'github';
/** 'waiting': its tab is open; 'unlock' / 'choose': the Acira password is asked (the one the account has / a first one); 'ready' (15.1): nothing is asked, the sheet finishes by itself; 'empty': the account holds nothing yet; 'ended': over without an account, `error` says why. */
export interface ProviderState{provider:Provider;stage:'waiting'|'unlock'|'choose'|'ready'|'empty'|'ended';email?:string;error?:'cancelled'|'timeout'|'no_account'|'elsewhere'|'other_account'|'offline'|'failed';/** 'elsewhere': the profile that has the account. */elsewhere?:string;forNew:boolean}
/** Every message names the profile its page was opened for (round 3): main refuses one that is missing or is not the window's active profile, and the account service acts on that id. */
export type AccountRequest=AccountBody&{profileId:string};
/** `step` is 'code' after a create that now waits for its mailed code; `kept` is true after a forgotten-password reset when this computer still held the data key (false: a fresh synced copy was started). */
export interface AccountResult{
 ok?:boolean;error?:AccountError;view?:AccountView;step?:'code'|'second'|'scan';kept?:boolean;/** sign-out: the pass the account had brought stays, because the account could not be seen to hold a copy. */passKept?:boolean;
 /** two-step-start: the secret to type in an authenticator app, its otpauth address and the service's own QR picture (an SVG data address, shown in an <img>; empty when none). */secret?:string;uri?:string;qr?:string;
 /** recovery-make: the 12 words (shown once) and the three positions (1 to 12, ascending) that are asked back. */words?:string[];ask?:number[];
 /** A sign-in with `forNew`: the profile that was made. `elsewhere` (with error 'elsewhere'): the profile that has the account already. */profileId?:string;elsewhere?:string;
 /** computers / computer-end. */computers?:ComputerRow[];limit?:number;ended?:'this'|'other';
 /** security. */security?:SecurityState;
 /** Beta 15, error 'agent_other': the agent's account on this profile and its paid plan (null: none); the sheet names them before anything switches. */agent?:{email:string;plan:string|null;planUnknown?:boolean};
}
/** One session of the account: `name` is null when that computer never named itself (the page says "Another computer"). Times are ISO text. */
export interface ComputerRow{id:string;current:boolean;name:string|null;platform:'mac'|'windows'|'linux'|'other';signedInAt:string|null;lastSeenAt:string|null}
export interface SecurityState{twoStep:boolean;authenticators:{id:string;name:string}[];recovery:null|{madeAt:string}}

interface Bridge{feedback?:(request:AccountRequest)=>Promise<unknown>;subscribeBrowser?:(listener:(event:{type:string;profileId?:string})=>void)=>()=>void}
const bridge=():Bridge|undefined=>(typeof window==='undefined'?undefined:(window as unknown as {acira?:Bridge}).acira);

const unread=(request:AccountRequest):AccountResult=>request.type==='account.state'?{view:NO_ACCOUNT}:{ok:false,error:'failed'};

/** One request to main. Without the desktop bridge (a browser preview) the account is "not available". An answer that cannot be read is a plain failure, never a thrown error. */
export async function accountCall(request:AccountRequest):Promise<AccountResult>{
 const api=bridge();
 if(!api?.feedback)return request.type==='account.state'?{view:NO_ACCOUNT}:{ok:false,error:'failed',view:NO_ACCOUNT};
 try{
  const reply=await api.feedback(request) as ({account?:AccountResult}&AccountResult)|null|undefined;
  const body=(reply&&typeof reply==='object'?(reply.account??reply):null) as AccountResult|null;
  return body??unread(request);
 }catch{return unread(request);}
}

// --- the view, shared by everything on this page ---------------------------------------------------------------------------------------------------
let current:AccountView=NO_ACCOUNT,known=false,loading=false,wired=false,shownFor='';
const listeners=new Set<()=>void>();
const publish=(next:AccountView)=>{current=next;for(const listener of [...listeners])listener();};
export const setAccountView=publish;
export const peekAccountView=():AccountView=>current;
/** Has main answered for this profile yet? Before that nothing is known, which is not the same as "no account". */
export const accountKnown=(profileId:string):boolean=>known&&shownFor===profileId;
export const seedAccountViewForTests=(profileId:string,view:AccountView)=>{shownFor=profileId;known=true;publish(view);};
/** Asks main for the account state again (when a component that shows it mounts, and after an event that can change it), for the profile the page is about; without one nothing is asked and nothing is shown.
 *  An ask that comes while one is on its way is not dropped: the answer on its way may have been read before the change, so one more ask follows it. */
let again=false;
export function reloadAccount(profileId:string|undefined=shownFor||undefined){
 if(!profileId){publish(NO_ACCOUNT);return;}
 shownFor=profileId;
 if(loading){again=true;return;}loading=true;again=false;
 void accountCall({type:'account.state',profileId}).then(result=>{if(result.view&&shownFor===profileId){known=true;publish(result.view);}}).catch(()=>{}).finally(()=>{loading=false;if(again||shownFor!==profileId){again=false;reloadAccount();}});
}
/** Which events of main make the view ask again, for the profile shown (an event without a profile is for all). 'account-changed': the account service changed the view. 14.11: 'feedback-changed' too: the account is
 *  offered only to a profile holding an Insider pass (account-service.cjs `usable`), and the pass comes and goes through the Insider service, which tells every window with 'feedback-changed' (a code entered in
 *  About › Extras, an activation, the server's "revoked"). Without it a Settings page that was already open kept its Account row hidden, or shown, until it was opened again. account.state only reads (no request leaves). */
export const accountEventAsksAgain=(event:{type:string;profileId?:string},shown:string):boolean=>(event.type==='account-changed'||event.type==='feedback-changed')&&(!event.profileId||event.profileId===shown);
function wire(){
 if(wired)return;wired=true;
 try{bridge()?.subscribeBrowser?.(event=>{if(accountEventAsksAgain(event,shownFor))reloadAccount();});}catch{/* a preview has no events */}
}
/** The current view; `key` null reads without asking main (tests and sizes). `profileId` is the profile the page is opened for (the window's active profile). */
export function useAccountView(key:string|null='',profileId?:string):AccountView{
 useEffect(()=>{if(key===null)return;wire();reloadAccount(profileId);},[key,profileId]);
 return useSyncExternalStore(listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},()=>current,()=>current);
}
/** Runs a request and shows the view that comes back with it. */
export async function accountAct(request:AccountRequest):Promise<AccountResult>{
 const result=await accountCall(request);
 if(result.view&&(!shownFor||shownFor===request.profileId))publish(result.view);   // the window may show another profile by now: a late answer is about the one it was asked for
 return result;
}
