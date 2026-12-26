import type {MessageId} from '../../i18n';
import type {IdentitySide,SyncRequest,SyncResult,SyncView} from '../../runtime/sync';

/* The logic of the identity choice sheet ("Which points should your account keep?"), kept apart from the drawing so it can be run without a page: when the sheet is shown, what each card says, which one is
   suggested and preselected, and the one call the button makes. Nothing here talks to main except through the `call` it is handed. */

export type Keep='mine'|'account';

/** The sheet is the page's exactly while the engine says a choice is needed (both this computer and the account have their own set): with sync on or off, because the read right after a sign-in finds it too. Not while the first sync choice is still pending. */
export const isIdentityChoiceNeeded=(view:SyncView):boolean=>(view.available||view.needsPass===true)&&view.identityChoice.needed&&!(view.on&&view.firstChoice.needed);

export interface IdentityCard{keep:Keep;title:MessageId;icon:'Sparkles'|'ArrowDownToLine';side:IdentitySide;suggested:boolean}
/** The two cards, this computer's first. The suggested one is the engine's (a card first, then more points). */
export function identityCards(view:SyncView):IdentityCard[]{
 const choice=view.identityChoice;
 if(!choice.needed)return [];
 return [
  {keep:'mine',title:'sync.identity.mine',icon:'Sparkles',side:choice.mine,suggested:choice.suggest==='mine'},
  {keep:'account',title:'sync.identity.account',icon:'ArrowDownToLine',side:choice.account,suggested:choice.suggest==='account'},
 ];
}
/** The card that is chosen as the sheet opens: the suggested one. */
export const defaultKeep=(view:SyncView):Keep=>(view.identityChoice.needed&&view.identityChoice.suggest==='account'?'account':'mine');
/** The words of the one button, which follow the chosen card. */
export const keepLabel=(keep:Keep):MessageId=>(keep==='mine'?'sync.identity.keepMine':'sync.identity.keepAccount');

export type KeepOutcome={ok:true}|{ok:false;error:string};
/** The one button: ONE message with the chosen side and the profile id the sheet was opened for. There is no way out of the sheet without choosing (the plan: they choose once, now). */
export async function runKeep(keep:Keep,call:(request:SyncRequest)=>Promise<SyncResult>,profileId:string):Promise<KeepOutcome>{
 try{
  const result=await call({type:'sync.identity-choice',keep,profileId});
  return result.ok?{ok:true}:{ok:false,error:result.error??'failed'};
 }catch{return {ok:false,error:'failed'};}
}
