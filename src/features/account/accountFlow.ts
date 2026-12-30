import {t} from '../../i18n';
import {PLAN_NAME} from './planNames';
import type {AccountBody,AccountError,AccountRequest,AccountResult,AccountView} from '../../runtime/account';

/* The logic of the Account sheets, kept apart from the drawing so it can be run without a page: what is checked before anything is sent, which sentence an answer gets, which sheet follows
   which, and the one function that runs a sheet's call and clears the password and code fields when it returns. A password or a code is only ever in the arguments of one call here: nothing
   keeps it. (The email address is not secret: it may be handed from one sheet to the next.) */

export const MIN_PASSWORD=10;
export const CODE_LENGTH=6;
export type SheetKind='create'|'code'|'sign-in'|'key-missing'|'forgot-start'|'forgot-finish'|'sign-out'|'change-password'|'delete'
 |'second-step'|'two-step-on'|'two-step-add'|'two-step-scan'|'two-step-off'|'recovery-start'|'recovery-words'|'recovery-confirm'|'recovery-remove'
 /* Beta 15, one account a profile: the agent of this profile is on another account; the person picks which account the profile keeps */
 |'agent-use-mine'|'agent-use-theirs';
/** `current` (the present password, for Change password) and `code` (the six digits) are only read by the sheets that have them. Round 4: `answers` (the three asked recovery words, separated by spaces), `recovery` (the 12 words typed on the
 *  forgotten-password sheet) and `second` (the authenticator code on that sheet) are read only by the sheets that have them. */
export interface SheetValues{email:string;password:string;again:string;current?:string;code?:string;answers?:string;recovery?:string;second?:string;/** New profile: the sign-in makes it. */forNew?:boolean;/** The warning about the synced copy was read. */lose?:boolean}
/** What one sheet hands the next (never a password or a code): the scan sheet gets the secret and the QR picture, the recovery sheets get the words (shown once) and the asked positions. */
export interface SheetData{secret?:string;qr?:string;words?:string[];ask?:number[]}
/** The sheets whose only field is the password again (screen 7c): they differ in their words only. */
export const PASSWORD_ONLY:readonly SheetKind[]=['two-step-on','two-step-add','two-step-off','recovery-start','recovery-remove','agent-use-mine'];
/** The sheets that ask for six digits in six boxes. */
export const CODE_SHEETS:readonly SheetKind[]=['code','forgot-finish','second-step','two-step-scan'];
/** What stops a sheet before any call is made (null: nothing does). 'mismatch' is the "type it again" field and 'incomplete_code' fewer than six digits; the others are the server's own codes, raised locally. */
export type Blocked='invalid_email'|'weak_password'|'mismatch'|'incomplete_code'|'incomplete_words'|'wrong_words';

const looksLikeEmail=(email:string)=>/^[^\s@]+@[^\s@]+$/.test(email.trim());
const codeIsWhole=(code:string|undefined)=>new RegExp('^\\d{'+CODE_LENGTH+'}$').test(code??'');

export function blockedBefore(kind:SheetKind,values:SheetValues):Blocked|null{
 if(kind==='sign-out'||kind==='agent-use-theirs'||kind==='key-missing'||kind==='delete'||kind==='recovery-words'||PASSWORD_ONLY.includes(kind))return null;
 if(kind==='second-step'||kind==='two-step-scan')return codeIsWhole(values.code)?null:'incomplete_code';
 if(kind==='recovery-confirm')return (values.answers??'').trim().split(/\s+/).filter(Boolean).length===3?null:'incomplete_words';
 if(kind==='create'||kind==='sign-in'||kind==='forgot-start'){if(!looksLikeEmail(values.email))return 'invalid_email';}
 if(kind==='code'||kind==='forgot-finish'){if(!codeIsWhole(values.code))return 'incomplete_code';}
 if(kind==='create'||kind==='change-password'||kind==='forgot-finish'){
  if([...values.password].length<MIN_PASSWORD)return 'weak_password';
  if(values.password!==values.again)return 'mismatch';
 }
 // The recovery key is optional on the forgotten-password sheet: when something is typed it must be twelve words, and a second-step code that is typed must be six digits.
 if(kind==='forgot-finish'){
  if((values.recovery??'').trim()&&(values.recovery??'').trim().split(/[\s,\-_.]+/).filter(Boolean).length!==12)return 'incomplete_words';
  if((values.second??'').trim()&&!codeIsWhole((values.second??'').trim()))return 'incomplete_code';
 }
 return null;
}

/** The request a sheet sends, for the profile the page was opened for (main refuses it when the window has moved to another). The email is trimmed; the password and the code are passed as typed. */
export function requestFor(kind:SheetKind,values:SheetValues,profileId:string):AccountRequest{
 return {...bodyFor(kind,values),profileId};
}
function bodyFor(kind:SheetKind,values:SheetValues):AccountBody{
 switch(kind){
  case 'create':return {type:'account.create',email:values.email.trim(),password:values.password};
  case 'sign-in':return {type:'account.sign-in',email:values.email.trim(),password:values.password};
  case 'code':return {type:'account.confirm',code:values.code??''};
  case 'key-missing':return {type:'account.start-fresh',email:values.email.trim(),password:values.password,...(values.forNew?{forNew:true}:{})};
  case 'forgot-start':return {type:'account.forgot-start',email:values.email.trim()};
  case 'forgot-finish':return {type:'account.forgot-finish',email:values.email.trim(),code:values.code??'',password:values.password,...((values.recovery??'').trim()?{recovery:(values.recovery??'').trim()}:{}),...((values.second??'').trim()?{second:(values.second??'').trim()}:{}),...(values.forNew?{forNew:true}:{}),...(values.lose?{lose:true}:{})};
  case 'second-step':return {type:'account.second-step',code:values.code??''};
  case 'two-step-on':case 'two-step-add':return {type:'account.two-step-start',password:values.password};
  case 'two-step-scan':return {type:'account.two-step-confirm',code:values.code??''};
  case 'two-step-off':return {type:'account.two-step-off',password:values.password};
  case 'recovery-start':return {type:'account.recovery-make',password:values.password};
  case 'recovery-confirm':return {type:'account.recovery-confirm',password:values.password,answers:(values.answers??'').trim()};
  case 'recovery-remove':return {type:'account.recovery-remove',password:values.password};
  case 'change-password':return {type:'account.change-password',current:values.current??'',password:values.password};
  // 15.1: an account with no Acira password is asked for none, and none is sent (main refuses that for one that has a password).
  case 'delete':return {type:'account.delete',...(values.password?{password:values.password}:{})};
  case 'agent-use-mine':return {type:'account.agent-use-mine',...(values.password?{password:values.password}:{})};
  case 'agent-use-theirs':return {type:'account.agent-use-theirs'};
  default:return {type:'account.sign-out'};
 }
}

/** One calm sentence for each code (no code is ever shown). "wrong" reads differently when signing in, when changing the password and when deleting. There is no sentence that says an address is taken:
 *  the create answer is neutral, so a code like that (an old main) is only the plain failure. */
export function errorLine(kind:SheetKind,code:AccountError|Blocked|string|undefined):string{
 switch(code){
  case 'invalid_email':return t('account.error.invalid_email');
  case 'weak_password':return t('account.error.weak_password');
  case 'mismatch':return t('account.error.mismatch');
  case 'incomplete_code':return t('account.error.code_incomplete');
  case 'incomplete_words':return kind==='recovery-confirm'?t('account.error.wrong_words'):t('account.error.wrong_recovery');
  case 'wrong_second':return t('account.error.wrong_second');
  case 'second_step':return t('account.error.second_step');
  case 'wrong_recovery':return t('account.error.wrong_recovery');
  case 'wrong_words':return t('account.error.wrong_words');
  case 'expired_key':return t('account.error.expired_key');
  case 'wrong_code':return t('account.error.wrong_code');
  case 'expired_code':return kind==='second-step'||kind==='two-step-scan'?t('account.error.tookLong'):t('account.error.expired_code');
  case 'key_missing':return t('account.error.key_missing');
  case 'not_allowed':return t('account.error.not_allowed');
  case 'offline':return t('account.error.offline');
  case 'rate_limited':return t('account.error.rate_limited');
  case 'network_limit':return t('account.error.network_limit');
  case 'busy_hour':return t('account.error.busy_hour');
  case 'mail_busy':return t('account.error.mail_busy');
  case 'clock':return t('account.error.clock');
  case 'prepared':return t('account.error.prepared');
  case 'timeout':return t('profiles.signIn.ended.timeout');
  case 'storage':return t('account.error.storage');
  case 'other_account':return t('account.error.other_account');
  case 'has_password':return t('account.error.has_password');
  case 'wrong':return kind==='delete'||PASSWORD_ONLY.includes(kind)||kind==='recovery-confirm'?t('account.error.wrongDelete'):kind==='change-password'?t('account.error.wrongCurrent'):t('account.error.wrongSignIn');
  default:return t('account.error.failed');
 }
}

/** Beta 15: the question a sign-in gets while the agent of this profile is on ANOTHER account: it names that account and, when it has one, its paid plan. The next press goes on (agentSwitch). */
export function agentOtherLine(agent:{email:string;plan:string|null;planUnknown?:boolean}|undefined):string{
 const email=agent?.email??'';
 if(!agent?.plan&&agent?.planUnknown)return t('account.agentOther.askMaybe',{email});
 return agent?.plan?t('account.agentOther.askPlan',{email,plan:planName(agent.plan)}):t('account.agentOther.ask',{email});
}
/** A plan's name as people read it, from the one list the Plans page reads (planNames.ts): 'pro' is Pro. An id the list does not know is shown as it is, capitalised. */
/** Beta 15, two accounts on one profile: which "use for both" key is the main one. The account WITH a paid plan, so one quick press never leaves the person without it; this page's account when
 *  neither or both have one; none (both quiet) while a plan is not known yet. */
export function agentOtherMain(o:{plan:string|null;planUnknown?:boolean;minePlan?:string|null;minePlanUnknown?:boolean}):'mine'|'theirs'|null{
 if(o.planUnknown)return null;
 if(!o.plan)return 'mine';
 if(o.minePlanUnknown||o.minePlan===undefined)return null;
 return o.minePlan?'mine':'theirs';
}
export const planName=(plan:string)=>(PLAN_NAME as Record<string,string>)[plan]??`${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;

export type Outcome={blocked:Blocked}|{ok:true}|{ok:false;error:string};

/** Runs one sheet: checks first (a blocked sheet sends nothing), then makes the call, and ALWAYS clears the password and code fields when the call returns (or throws). */
export async function runSheet(kind:SheetKind,values:SheetValues,call:(request:AccountRequest)=>Promise<AccountResult>,clear:()=>void,profileId:string):Promise<Outcome>{
 if(kind==='recovery-words')return {ok:true};   // the words are only shown: nothing is sent
 const blocked=blockedBefore(kind,values);
 if(blocked)return {blocked};   // nothing was sent: the fields stay, so a typo is a one-line fix
 try{
  const result=await call(requestFor(kind,values,profileId));
  return result.ok?{ok:true}:{ok:false,error:result.error??'failed'};
 }catch{return {ok:false,error:'failed'};}
 finally{clear();}
}

/** The two sheets that wait for a code (after a create, and the authenticator's at sign-in) are over once someone is signed in: with two windows of a profile the code is typed in one, and the other must not keep asking for it. */
export const isOverElsewhere=(kind:SheetKind,signedIn:boolean,working:boolean):boolean=>signedIn&&!working&&(kind==='code'||kind==='second-step');

/** "Send a new code" on the code sheet: no values to check, the same clearing and the same plain outcomes. */
export async function runResend(call:(request:AccountRequest)=>Promise<AccountResult>,clear:()=>void,profileId:string):Promise<Outcome>{
 try{
  const result=await call({type:'account.resend-code',profileId});
  return result.ok?{ok:true}:{ok:false,error:result.error??'failed'};
 }catch{return {ok:false,error:'failed'};}
 finally{clear();}
}

/** The sheet that follows a finished one, if any: a create waits for its mailed code, a forgotten-password request for the code and the new password, and a sign-in that finds no synced copy asks
 *  whether to start one. `email` is the address the sheet used (not secret). `result` is main's answer to the call. */
export interface NextSheet{kind:SheetKind;email:string;data?:SheetData}
export function nextSheet(kind:SheetKind,outcome:Outcome,email:string,result?:AccountResult):NextSheet|null{
 if('blocked' in outcome)return null;
 if(outcome.ok){
  if(kind==='create'&&result?.step==='code')return {kind:'code',email};
  if(kind==='forgot-start')return {kind:'forgot-finish',email};
  // Round 4: a person with a second step is asked for its code right after the password; a scan follows the password-again sheet; the recovery key's words are shown once, then three are asked back.
  if((kind==='sign-in'||kind==='key-missing')&&result?.step==='second')return {kind:'second-step',email};
  if((kind==='two-step-on'||kind==='two-step-add')&&result?.step==='scan')return {kind:'two-step-scan',email,data:{secret:result.secret,qr:result.qr}};
  if(kind==='recovery-start'&&Array.isArray(result?.words)&&Array.isArray(result?.ask))return {kind:'recovery-words',email,data:{words:result.words,ask:result.ask}};
  return null;
 }
 if(kind==='sign-in'&&outcome.error==='key_missing')return {kind:'key-missing',email};
 return null;
}
/** The sheet after "I wrote them down" (no call is made: the words were only shown): three of them are asked back. */
export const afterWords=(data:SheetData|undefined,email=''):NextSheet|null=>data?.words&&data.ask?{kind:'recovery-confirm',email,data}:null;

/** The one plain line on the page after a sheet is done (null: none). After a forgotten-password reset it says whether the synced copy stayed (`kept` true) or a fresh one was started (`kept` false;
 *  nothing on this computer was deleted). */
export function noteAfter(kind:SheetKind,result?:AccountResult,/** 15.1: the account had no password before */added=false):string|null{
 if(kind==='sign-out')return result?.passKept?t('account.signOut.passKept'):null;
 if(kind==='change-password')return t('account.changed');
 if(kind==='two-step-scan')return t('account.twoStep.onNote');
 if(kind==='two-step-off')return t('account.twoStep.offNote');
 if(kind==='recovery-confirm')return t('account.recoveryKey.madeNote');
 if(kind==='recovery-remove')return t('account.recoveryKey.removedNote');
 if(kind==='forgot-finish')return result?.kept===false?t('account.forgot.fresh'):t(added?'account.password.addedNote':'account.forgot.kept');
 return null;
}

/** The code sheet is shown again when a create is waiting for its code and no sheet is open: when the page opens, and when the view turns to 'code'. It is not forced back on someone who just closed it
 *  (`dismissed`); the page keeps a row that opens it. */
export const shouldReopenCode=(view:AccountView,sheetOpen:boolean,dismissed:boolean):boolean=>view.available&&!view.signedIn&&view.pending==='code'&&!sheetOpen&&!dismissed;
/** The same for a sign-in that waits for its authenticator code (round 4): the second-step sheet opens again while one is pending and none is open. */
export const shouldReopenSecond=(view:AccountView,sheetOpen:boolean,dismissed:boolean):boolean=>view.available&&!view.signedIn&&view.pending==='second'&&!sheetOpen&&!dismissed;

/** The digits of a pasted or autofilled code spread over the boxes from box `from` on; anything that is not a digit is dropped. Returns the six box values. */
export function spreadDigits(boxes:readonly string[],from:number,typed:string):string[]{
 const next=Array.from({length:CODE_LENGTH},(_,index)=>boxes[index]??'');
 const digits=typed.replace(/\D/g,'');
 for(let index=0;index<digits.length&&from+index<CODE_LENGTH;index++)next[from+index]=digits[index];
 return next;
}
