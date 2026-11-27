import {useEffect,useSyncExternalStore} from 'react';

/* Optional accounts (email and password), the interface's side. Like feedback.ts, the interface never holds a secret or a server answer of its own: it asks main over the SAME bridge
   function (window.acira.feedback, the 'acira:feedback' channel) with a typed `account.*` message and shows what main's `view` says. The answer is read from the `account` bag of the
   reply ({account:{view,ok,error}}, the way insiderCall reads `insider`); a flat reply ({view,ok,error}) is accepted too. A password is only ever in the message of ONE call: it is never
   kept, logged or put in a store here. */

export interface AccountView{
 /** False while the account service is not offered in this build or profile: then no Account row, page or search entry is shown at all. */available:boolean;
 signedIn:boolean;email:string|null;
 /** A call is running in main: every button on the page and in the sheets is disabled. */busy:boolean;
 /** Why the account cannot do its work now (one calm line on the page), null when nothing is wrong. */problem:null|'offline'|'storage';
 /** 'code': a new account is waiting for the code that was mailed to it (the code sheet opens again, for example when Settings is opened a second time); 'second': a sign-in is waiting for the code from the person's authenticator app (round 4); null otherwise. Main sends no `pending` before round 2: that reads as null. */pending:null|'code'|'second';
 /** Round 4 (account security): main sends these three ONLY while its switches are on (COMPUTERS_ENABLED / SECURITY_ENABLED): "Your computers" is offered, the Security group is offered, and the account has a verified second step. Absent reads as false: the page then draws nothing of them. */
 computers?:boolean;security?:boolean;twoStep?:boolean;
}
export const NO_ACCOUNT:AccountView={available:false,signedIn:false,email:null,busy:false,problem:null,pending:null};

/* One type per message of the contract's table (ACCOUNTS-ROUND-2.md, "Messages"). There is no "address taken" code: the create answer is neutral, so the interface can never say it. */
export type CreateError='invalid_email'|'weak_password'|'not_allowed'|'offline'|'rate_limited'|'storage'|'failed';
export type ConfirmError='wrong_code'|'expired_code'|'offline'|'rate_limited'|'failed';
export type ResendError='rate_limited'|'offline'|'failed';
export type SignInError='wrong'|'key_missing'|'offline'|'rate_limited'|'storage'|'failed';
export type StartFreshError='wrong'|'offline'|'storage'|'failed';
export type ForgotStartError='offline'|'rate_limited';
export type ForgotFinishError='wrong_code'|'expired_code'|'weak_password'|'offline'|'storage'|'failed';
export type ChangePasswordError='wrong'|'weak_password'|'offline'|'failed';
export type DeleteError='wrong'|'offline'|'failed';
/* Round 4: the security messages (desktop/account/account-service.cjs, "ROUND 4"). `wrong_second` / `second_step` / `wrong_recovery` belong to forgot-finish. */
export type SecondStepError='wrong_code'|'expired_code'|'offline'|'rate_limited'|'key_missing'|'storage'|'failed';
export type SecurityError='wrong'|'wrong_code'|'expired_code'|'wrong_words'|'expired_key'|'offline'|'rate_limited'|'failed';
export type RecoveryForgotError='second_step'|'wrong_second'|'wrong_recovery';
export type AccountError=CreateError|ConfirmError|ResendError|SignInError|StartFreshError|ForgotStartError|ForgotFinishError|ChangePasswordError|DeleteError|SecondStepError|SecurityError|RecoveryForgotError;

/** One message of the contract, without the profile id (the sheets build these). */
export type AccountBody=
 |{type:'account.state'|'account.sign-out'|'account.resend-code'}
 |{type:'account.create'|'account.sign-in'|'account.start-fresh';email:string;password:string}
 |{type:'account.confirm';code:string}
 |{type:'account.forgot-start';email:string}
 |{type:'account.forgot-finish';email:string;code:string;password:string;recovery?:string;second?:string}
 |{type:'account.change-password';current:string;password:string}
 |{type:'account.delete';password:string}
 |{type:'account.second-step'|'account.two-step-confirm';code:string}
 |{type:'account.computers'|'account.security'|'account.two-step-cancel'}
 |{type:'account.computer-end';id:string}
 |{type:'account.two-step-start'|'account.two-step-off'|'account.recovery-make'|'account.recovery-remove';password:string}
 |{type:'account.recovery-confirm';password:string;answers:string};
/** Every message names the profile its page was opened for (round 3): main refuses one that is missing or is not the window's active profile, and the account service acts on that id. */
export type AccountRequest=AccountBody&{profileId:string};
/** `step` is 'code' after a create that now waits for its mailed code; `kept` is true after a forgotten-password reset when this computer still held the data key (false: a fresh synced copy was started). */
export interface AccountResult{
 ok?:boolean;error?:AccountError;view?:AccountView;step?:'code'|'second'|'scan';kept?:boolean;
 /** two-step-start: the secret to type in an authenticator app, its otpauth address and the service's own QR picture (an SVG data address, shown in an <img>; empty when none). */secret?:string;uri?:string;qr?:string;
 /** recovery-make: the 12 words (shown once) and the three positions (1 to 12, ascending) that are asked back. */words?:string[];ask?:number[];
 /** computers / computer-end. */computers?:ComputerRow[];limit?:number;ended?:'this'|'other';
 /** security. */security?:SecurityState;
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
let current:AccountView=NO_ACCOUNT,loading=false,wired=false,shownFor='';
const listeners=new Set<()=>void>();
const publish=(next:AccountView)=>{current=next;for(const listener of [...listeners])listener();};
export const setAccountView=publish;
export const peekAccountView=():AccountView=>current;
/** Asks main for the account state again (when a component that shows it mounts, and after an 'account-changed' event), for the profile the page is about; without one nothing is asked and nothing is shown. */
export function reloadAccount(profileId:string|undefined=shownFor||undefined){
 if(!profileId){publish(NO_ACCOUNT);return;}
 shownFor=profileId;
 if(loading)return;loading=true;
 void accountCall({type:'account.state',profileId}).then(result=>{if(result.view&&shownFor===profileId)publish(result.view);}).catch(()=>{}).finally(()=>{loading=false;if(shownFor!==profileId)reloadAccount();});
}
function wire(){
 if(wired)return;wired=true;
 try{bridge()?.subscribeBrowser?.(event=>{if(event.type==='account-changed'&&(!event.profileId||event.profileId===shownFor))reloadAccount();});}catch{/* a preview has no events */}
}
/** The current view; `key` null reads without asking main (tests and sizes). `profileId` is the profile the page is opened for (the window's active profile). */
export function useAccountView(key:string|null='',profileId?:string):AccountView{
 useEffect(()=>{if(key===null)return;wire();reloadAccount(profileId);},[key,profileId]);
 return useSyncExternalStore(listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},()=>current,()=>current);
}
/** Runs a request and shows the view that comes back with it. */
export async function accountAct(request:AccountRequest):Promise<AccountResult>{
 const result=await accountCall(request);
 if(result.view)publish(result.view);
 return result;
}
