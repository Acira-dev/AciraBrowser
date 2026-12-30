import {t} from '../../i18n';
import type {AccountView,ProviderState} from '../../runtime/account';

/* The logic of the sign-in sheet, apart from its drawing: which step it shows, and what is said when a provider sign-in ended without an account. */
export type SignInStep='start'|'waiting'|'unlock'|'choose'|'ready'|'empty'|'elsewhere';

/** `here`: the answer to an e-mail and password sign-in that found the account on another profile. */
export function signInStep(attempt:ProviderState|undefined,here:{profileId:string}|null):SignInStep{
 if(here)return 'elsewhere';
 if(!attempt)return 'start';
 if(attempt.stage==='ended')return attempt.error==='elsewhere'&&attempt.elsewhere?'elsewhere':'start';
 return attempt.stage;
}
/** One plain line over the choices; nothing for a person who cancelled (they know). */
export function providerLine(error:ProviderState['error'],provider:string):string{
 switch(error){
  case 'no_account':return t('profiles.signIn.ended.noAccount');
  case 'timeout':return t('profiles.signIn.ended.timeout');
  case 'offline':return t('account.error.offline');
  case 'other_account':return t('account.error.other_account');
  case 'cancelled':case undefined:return '';
  default:return t('profiles.signIn.ended.failed',{provider});
 }
}
/** The sheet opens again by itself when the page is shown while main still has an attempt that asks for the person (they were in the provider's tab, or the page was left). An attempt that ended in a cancel does not. */
export const signInResumes=(view:AccountView):boolean=>Boolean(view.provider&&!(view.provider.stage==='ended'&&view.provider.error==='cancelled'));
