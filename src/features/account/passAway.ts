import {useEffect} from 'react';
import {t} from '../../i18n';
import {accountCall,type AccountView} from '../../runtime/account';

/** What a page says when a pass was put away here without the person's doing: its account was deleted, or the service ended the session (it does not always say why). */
export const passAwayLine=(why:NonNullable<AccountView['passAway']>):string=>t(why==='deleted'?'account.passAway.deleted':'account.passAway.ended');

/** Says it once, in the page's own line (`say`), and tells main that it was said: the next page does not say it again. */
export function usePassAway(view:AccountView,profileId:string|undefined,say:(line:string)=>void):void{
 useEffect(()=>{
  if(!view.passAway||!profileId)return;
  say(passAwayLine(view.passAway));
  void accountCall({type:'account.pass-away-seen',profileId}).catch(()=>{});
 },[view.passAway,profileId]);
}
