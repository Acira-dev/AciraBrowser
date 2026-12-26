import {useEffect,useRef,useState} from 'react';
import {runtime} from '../runtime/client';
import type {ProfileCleanupGate} from '../runtime/types';
import '../styles/profile-cleanup-integration.css';

import { t } from '../i18n';
/** The profile's cleanup gate, read from main and kept current. */
function useGate(profileId:string,privateMode:boolean){
 const [gate,setGate]=useState<ProfileCleanupGate|null>(null),[error,setError]=useState('');
 const generation=useRef(0);
 useEffect(()=>{
  const version=++generation.current;let read=0;setGate(null);setError('');
  if(privateMode)return;
  const refresh=async()=>{const request=++read;try{const result=await runtime.service({type:'cleanup.gate'});if(!result.cleanupGate||result.cleanupGate.profileId!==profileId)throw Error('The native cleanup profile changed.');if(version===generation.current&&request===read){setGate(result.cleanupGate);setError('');}}catch(cause){if(version===generation.current&&request===read)setError(String(cause));}};
  void refresh();const unsubscribe=runtime.subscribeBrowser(event=>{if(event.type==='cleanup-state')void refresh();});
  return()=>{generation.current++;unsubscribe();};
 },[profileId,privateMode]);
 return {gate,setGate,error,setError,generation};
}
/** Beta 15: the cleanup could not finish and websites of this profile stay closed (not the short check at every start). First-run
 *  setup and the Insider onboarding wait while this is so: they cover the window and make it inert, and the panel that says what
 *  happened would be dead behind them (setup's sign-in needs the network the hold keeps closed anyway). */
export function useCleanupHeld(profileId:string,privateMode:boolean){const {gate}=useGate(profileId,privateMode);return Boolean(!privateMode&&gate&&!gate.ready&&!gate.closing&&gate.error);}
/** A trusted recovery surface remains usable while native website views are held. Beta 15 (founder, 11 Nov): it says in plain words
 *  why websites are closed, and a private window is the way to keep browsing meanwhile: it never reads this profile's data. The
 *  websites of the profile stay closed until the cleanup finishes, because opening them first would show sites what the person
 *  asked to have cleared. */
export function ProfileCleanupRecovery({profileId,privateMode,onSettings}:{profileId:string;privateMode:boolean;onSettings?:()=>void}){
 const {gate,setGate,error,setError,generation}=useGate(profileId,privateMode),[busy,setBusy]=useState(false);
 const saving=useRef(false);
 useEffect(()=>{setBusy(false);saving.current=false;},[profileId,privateMode]);
 if(privateMode||gate?.ready&&!error||!gate&&!error)return null;
 const retry=async()=>{if(saving.current)return;saving.current=true;setBusy(true);const version=generation.current;try{const result=await runtime.service({type:'cleanup.recover'});if(!result.cleanupGate||result.cleanupGate.profileId!==profileId)throw Error('The native cleanup profile changed.');if(version===generation.current){setGate(result.cleanupGate);setError('');}}catch(cause){if(version===generation.current)setError(String(cause));}finally{if(version===generation.current){saving.current=false;setBusy(false);}}};
 const detail=error||gate?.error;
 return <section className={'profile-cleanup-recovery'+(onSettings?' profile-cleanup-page':'')} aria-label={t("profilecleanuprecovery.profileCleanupRecovery")} aria-busy={busy}>
  <div className="profile-cleanup-recovery-copy"><h2>{gate?.closing?t("profilecleanuprecovery.finishingProfileCleanup"):t("profilecleanuprecovery.finishCleanupBeforeWebsitesOpen")}</h2><p>{gate?.pending?t("profilecleanuprecovery.reasonPending"):t("profilecleanuprecovery.reasonCheck")}</p><p>{t("profilecleanuprecovery.stillWorks")}</p>{/live|Close website tabs/i.test(detail||'')&&<p>{t("profilecleanuprecovery.closeWebsiteTabsAndPopup")}</p>}
  {detail&&<details><summary>{t("profilecleanuprecovery.cleanupDetails")}</summary><p>{detail}</p></details>}
  <div className="profile-cleanup-recovery-actions"><button className="btn btn-primary" disabled={gate?.closing} aria-disabled={busy||gate?.closing} onClick={()=>void retry()}>{busy?t("profilecleanuprecovery.checkingCleanup"):t("profilecleanuprecovery.retryCleanup")}</button>{!gate?.closing&&<button className="btn" onClick={()=>runtime.openWindow('private')}>{t("browsermenu.newPrivateWindow")}</button>}{onSettings&&<button className="btn" disabled={busy||gate?.closing} onClick={onSettings}>{t("paletteresults.openSettings")}</button>}</div></div>
 </section>;
}
