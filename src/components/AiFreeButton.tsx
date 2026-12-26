import { useEffect,useRef,useState } from 'react';
import { runtime } from '../runtime/client';
import { Sparkles,SparklesOff } from './AppIcons';
import { PreviewIcon } from './PreviewIcon';

import { t } from '../i18n';
/** Optional toolbar button for AI-free mode (the profile's aiContent filter). As in the menu, the glyph says the state: the sparkles (the AI mark)
 * while AI is shown, the sparkle crossed out, pressed, while AI-free mode hides it (beta.7 drew Ads and trackers' own shield with a check when on).
 * The tooltip says what a click does. */
export function AiFreeButton({controlTitle,ask=true,profileId}:{controlTitle:(label:string)=>string;/** False in a private or Tor window (entryPoints profileFiltersBlocked): the button draws disabled and main is never asked. */ask?:boolean;
 /** 14.10: the window's active profile. The filter is the profile's, and the button stays mounted when the profile changes (a switch in place, a tab of another
  * profile with profiles as spaces): it reads again then, and a click before that answer is ignored (it would send the previous profile's opposite). */profileId?:string}){
 const [on,setOn]=useState<boolean|null>(null),[busy,setBusy]=useState(false),[readFor,setReadFor]=useState<string|undefined>(undefined);
 useEffect(()=>{if(!ask)return;let alive=true;let asked=0;const read=()=>{const ticket=++asked;return runtime.service({type:'filters.profile-status'}).then(result=>{if(alive&&ticket===asked){setOn(!!result.filters?.aiContent);setReadFor(profileId);}}).catch(()=>{});};void read();const unsubscribe=runtime.subscribeBrowser?.(event=>{if(event.type==='filters-changed')void read();});return()=>{alive=false;unsubscribe?.();};},[ask,profileId]);
 const latest=useRef(profileId);latest.current=profileId;
 const toggle=()=>{if(on===null||busy||readFor!==profileId)return;const sent=profileId;setBusy(true);void runtime.service({type:'filters.profile-set',patch:{aiContent:!on}}).then(result=>{if(latest.current===sent)setOn(!!result.filters?.aiContent);}).catch(()=>{}).finally(()=>setBusy(false));};
 const label=on?'AI-free mode is on. AI answers and AI buttons on websites are hidden. Click to turn it off.':'AI-free mode is off. Click to hide AI answers and AI buttons on websites.';
 return <button type="button" className={`icon-button toolbar-aifree ${on?'active':''}`} aria-pressed={!!on} aria-label={on?t("main.aiFreeModeOn"):t("main.aiFreeModeOff")} title={controlTitle(label)} disabled={on===null||busy} onClick={toggle}>
  <PreviewIcon icon={on?SparklesOff:Sparkles} className="toolbar-icon" size={18}/>
 </button>;
}
