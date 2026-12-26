import type {Settings} from './types';
// The glass slider runs 40–100% (round 2); older profiles' 60–100% values restore unchanged.
const amount=(value:unknown,fallback:number,max=100)=>typeof value==='number'&&Number.isFinite(value)?Math.max(40,Math.min(max,value)):fallback;
// D202 (14.6, the founder: "users won't realise this"): Window opacity and Reduce transparency are two settings, each as the person sets it. 100% is the fully solid end of the same
// look as 99% (the veil at full strength over the window's glass: frost, gradient, one surface); it no longer switches Reduce transparency on, and Reduce transparency no longer moves the slider.
// Profiles saved before this (`materialSplit` unset) had the slider switch the other on at exactly 100%, and a profile saved so cannot be told from one the person turned on themselves:
// at exactly 100% it comes back with Reduce transparency off, once (the marker is saved with the profile; after it the person's own choice stands).
export function restoredMaterial(raw:Partial<Settings>){
 const opacity=amount(raw.glassOpacity,64),last=amount(raw.translucentOpacity,opacity<100?opacity:64,99),split=raw.materialSplit===true;
 const reduced=raw.reducedTransparency===true&&(split||opacity<100);
 return {glassOpacity:opacity,translucentOpacity:opacity<100?opacity:last,reducedTransparency:reduced,materialSplit:true as const};
}
export function materialSettingsPatch(current:Settings,patch:Partial<Settings>):Partial<Settings>{
 if(patch.glassOpacity!==undefined){const opacity=amount(patch.glassOpacity,current.glassOpacity);return {...patch,glassOpacity:opacity,translucentOpacity:opacity<100?opacity:current.glassOpacity<100?current.glassOpacity:current.translucentOpacity||64};}
 return patch;
}
