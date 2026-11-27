export type PopupMaterialProvider='css'|'pending'|'live'|'opaque'|'native';

/** Old-context pixels may finish only an already-visible close. Live streams,
 * accessibility changes and a new/reopened context never inherit that cache. */
export function canRetainClosingMaterial({closing,enabled,previousEnabled,frames}:{closing:boolean;enabled:boolean;previousEnabled:boolean;frames:readonly{frame?:{width:number;height:number};stream?:{getTracks():readonly{readyState:string}[]}}[]}){
 return closing&&enabled&&previousEnabled&&frames.length>0&&frames.every(item=>item.frame&&item.frame.width>0&&item.frame.height>0&&(!item.stream||item.stream.getTracks().every(track=>track.readyState==='ended')));
}

// Baseline acquisition after formation took120–147ms, including the former
// idle scheduling. Keep a short, bounded priming budget; tune against cold
// native measurements rather than allowing the decoder's2500ms safety timeout.
export const popupCaptureBudgetMs=160;
export function createPopupMaterialDeadline(fallback:()=>void,budget=popupCaptureBudgetMs){
 let settled=false;
 const timer=setTimeout(()=>{if(settled)return;settled=true;fallback();},budget);
 return{
  accept(){if(settled)return false;settled=true;clearTimeout(timer);return true;},
  cancel(){settled=true;clearTimeout(timer);},
 };
}

/** D199 (Beta 14.6, reported: "whenever we click a pop-up ... they're actually glitching when opening, like a small flash"): a sheet's FIRST visible frame is its final material. Until 14.5 a sheet came on screen at once on
 * the dense tint plate and the captured frost crossfaded in over 180 ms when it had decoded (~40-160 ms later): measured on every popup kind, the first frames stood up to 52 levels from the settled popup (a near-black menu
 * turning grey in the dark). Now the sheet is not painted while its glass is being taken ('pending'), for at most `glassHoldMs`; the capture normally lands in a few tens of milliseconds. When it is later than that the
 * sheet opens on the plate (`late`) and KEEPS the plate for that whole open: glass arriving afterwards is never swapped in under the person's eyes. This replaces the earlier rule that a sheet never waits for its glass. */
export const glassHoldMs=popupCaptureBudgetMs;
export function popupMaterialProvider({native,reducedTransparency,status,opaque,late=false}:{native:boolean;reducedTransparency:boolean;status:'pending'|'live'|'native';opaque:boolean;visible?:boolean;late?:boolean}):PopupMaterialProvider{
 if(!native)return 'css';
 if(reducedTransparency||late)return 'opaque';
 if(status==='pending')return 'pending';
 if(status==='native')return 'native';
 return opaque?'opaque':'live';
}

/** What the backdrop hook publishes while a one-shot capture is being acquired (the legacy path, after the snapshot asks came back empty).
 *  Beta 14.5 (EDICT, "the page's menu changes colour when you right-click again at another spot"): a popup that already carries a published (frozen) frame keeps it and its 'live' status until the new frame
 *  replaces it. The state used to turn 'pending' here, which draws the dense grey plate for the length of the capture (about 100 ms): live glass, a grey plate, live glass again. With no frame yet it is 'pending'
 *  as before, and the videos that are not decoded yet are never advertised as glass. */
export function acquiringState<V,S extends {status:'pending'|'live'|'native';opaque:boolean;videos:V[]}>(previous:S,published:readonly unknown[],acquiring:V[]):S|{status:'pending';opaque:boolean;videos:V[]}{
 return published.length?previous:{status:'pending',opaque:previous.opaque,videos:acquiring};
}
