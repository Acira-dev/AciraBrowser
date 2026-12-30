import {motion,usePresence} from 'motion/react';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import type {PopupSurfaceProps} from './PopupSurface';
import {handoverPickedEvent,handoverWaitMs,keepsMenu,pickedWaitMs} from '../ui/popupHandover';
import {runtime} from '../runtime/client';
import {designTokens} from '../ui/designSystem';
import {popupMorphMilliseconds} from '../ui/popupTransition';
import {dialogVapor,easyFilesPlan,easyFilesProgress,easyFilesVapor,formationDialogMs,formationEase,formationFrames,formationLayerFrames,formationLayerPaint,formationOpenMs,restingFormation,type FormationPaint} from '../ui/sheetFormation';
import {tabViewerTokens} from '../ui/theme';
import {frequentScale,kick,motionScaleOf,motionScales,motionSpeed,springEasing,springFor,springNow,type MotionTokenId} from '../ui/sharedMotion';
import {homeward,homePlateFadeFrom,homeRowsGoneBy,homeTurn,type Homeward} from '../ui/homeward';
import {insetOf,insideCorner,onSheet,openingFrames,sidesOf,type Sides} from '../ui/apertureClip';
import {usePopupBackdrop,type BackdropVideo} from '../ui/usePopupBackdrop';
import {useToastFrost} from '../ui/useToastFrost';
import {keyboardInput} from '../ui/inputModality';
import {glassHoldMs,menuIsSolid,menuMaterialOf,popupMaterialProvider,type PopupMaterialProvider} from '../ui/popupMaterial';
import {awaitNativeAck} from '../ui/sheetReadyHandshake';
import {pickRowFor} from './popupPick';
import {centreOutDelays,centreOutPull,springCurve,tabViewerOrigin,tabViewerScale} from '../ui/tabViewerMotion';
import '../styles/popup-sheet.css';

function BackdropSources({videos}:{videos:BackdropVideo[]}) {
  const root=useRef<HTMLDivElement>(null);
  const mounted=useRef(new Set<HTMLVideoElement|HTMLCanvasElement>());
  useLayoutEffect(()=>{
    const node=root.current;if(!node)return;
    const wanted=new Set(videos.map(item=>item.frame??item.video).filter(Boolean));
    for(const video of mounted.current)if(!wanted.has(video)){video.remove();mounted.current.delete(video);}
    for(const item of videos){
      const {source}=item,video=item.frame??item.video;if(!video)continue;
      video.className='popup-backdrop-video';
      video.dataset.popupSource=JSON.stringify(source);video.dataset.popupSourceBounds=JSON.stringify(source.bounds);video.dataset.popupSourceFrame=item.frame?'frozen':'decoding';
      Object.assign(video.style,{left:`calc(${source.bounds.x}px - var(--popup-x) + 64px)`,top:`calc(${source.bounds.y}px - var(--popup-y) + 64px)`,width:`${source.bounds.width}px`,height:`${source.bounds.height}px`,borderRadius:`${source.sourceBounds?0:source.radius}px`});
      // Preserve the same frozen canvas while closing/reversing. A decoding
      // video stays connected until its local canvas replaces it.
      if(video.parentNode!==node)node.append(video);mounted.current.add(video);
    }
  },[videos]);
  useLayoutEffect(()=>()=>{for(const video of mounted.current)video.remove();mounted.current.clear();},[]);
  return <div className="popup-backdrop-sources" ref={root}/>;
}

// Frequent popups (right-click menus, palette, Ctrl+Tab, suggestions, find, zoom) and keyboard-opened ones skip the haze,
// never the motion (founder rule: quick but beautiful, never zero): the glass settles in 110ms from the input frame and the
// rows run the short cascade (below). Reduced motion (Animation speed None) is a cut, no fade; closes finish within the native retirement budget.
const quickOpenMs=110,reducedOpenMs=0,closeMs=130;
/** 14.12 (M01), for a closing menu WITHOUT a clip (the native material): the rows' own fade at the start of the close, never stretched past half of it; the plate's fade and clip then share one curve.
 *  A menu with a clip takes the way home instead (ui/homeward.ts, the founder 24 Dec); rowsFirstFade is the rows' dimming curve in both. */
export const rowsFirstMs=70,rowsFirstFadeShare=.7,rowsFirstFade=[.4,0,1,1] as const,rowsFirstClip=[.2,0,0,1] as const;
// Section O (Beta 14, rule 12): the address suggestions list's glass arrives out of the same blur-and-fade as what is on it, from its first frame, and leaves the same
// way backwards: the website's own vapor (blur 5px, 220ms). ONLY the list: every other quick popup keeps today's 110ms with dense glass (the vapor fade pass across
// menus is "still being designed" in the Beta 14 brief, so it is not started here).
// The list's numbers are design milliseconds at the default speed (Premium): the stretch that speed puts on a frequent popup is divided out here and applied again below,
// so Premium shows exactly 220ms in and 176ms out (build 36: leaving is the arrival played back at .8 of its time, on the arrival's own curve, as the ring's; it was 130ms on the curve
// mirrored in time, a quick fade), Fast shows them shorter, and Off is the reduced path.
const premiumStretch=frequentScale(motionScales.premium),suggestionsOpenMs=220/premiumStretch,suggestionsCloseMs=suggestionsOpenMs*.8,suggestionsBlurPx=5,vaporCurve:[number,number,number,number]=[.22,1,.36,1];   // None (Reduce motion) opens at once: 0 (it was a 90ms fade until 6 Nov)
// Easy Files (Beta 14 AB, approved look): the content's vapor. A copy of the content, blurred once (a static 12px filter, never animated), lies on it and
// crossfades with it: opening, the sharp content comes in as the copy goes (blur 12 to 0); leaving, the same animation runs backwards. `from` is how far the
// vapor had got (0 gone, 1 formed), so a turn-around continues from the painted frame instead of jumping to either end.
function contentVapor(plane:HTMLElement,opening:boolean,duration:number,from:number):()=>void{
  const sharp=plane.querySelector<HTMLElement>(':scope > .popup-contents:not([data-vapor-layer])');if(!sharp||!duration)return()=>{};
  const copy=sharp.cloneNode(true) as HTMLElement;copy.dataset.vaporLayer='';copy.setAttribute('aria-hidden','true');copy.inert=true;
  copy.style.cssText+=`;position:absolute;left:${sharp.offsetLeft}px;top:${sharp.offsetTop}px;width:${sharp.offsetWidth}px;height:${sharp.offsetHeight}px;filter:blur(${easyFilesVapor.blurPx}px);pointer-events:none;will-change:opacity`;
  for(const el of copy.querySelectorAll('[id],[autofocus],[tabindex],a,button,input')){el.removeAttribute('id');el.removeAttribute('autofocus');el.setAttribute('tabindex','-1');}
  sharp.after(copy);
  const ease=`cubic-bezier(${easyFilesVapor.fade.join(',')})`,options={duration,easing:ease,fill:'both' as const,direction:opening?'normal' as const:'reverse' as const};
  const animations=[sharp.animate([{opacity:0},{opacity:1}],options),copy.animate([{opacity:1},{opacity:0}],options)];
  for(const animation of animations)animation.currentTime=opening?from*duration:(1-from)*duration;
  let ended=false;const end=()=>{if(ended)return;ended=true;for(const animation of animations)animation.cancel();copy.remove();};
  if(opening)Promise.all(animations.map(animation=>animation.finished)).then(end,end);
  return end;
}
// R4-17: the tab viewer (Alt+T or its toolbar button) keeps a visible formation at every speed except Off (Premium ≈325 /
// 240 ms perceptual, Fast ≈0.6× of that); the glass is dense from the input frame. Founder, 27 Oct ("let it open from center
// outwards"; tabViewerMotion.ts): no aperture and no top-down cascade any more. The plane scales up from 96% around the
// sheet's centre on the `tabViewer.open` spring (with the launch kick), whatever opened it, while the rows form from the
// middle outwards; the close scales back into the centre on `tabViewer.close`. The plan lasts as long as the spring settles.
const tabViewerSpring=(opening:boolean)=>{const speed=motionSpeed(),spec=springFor(opening?'tabViewer.open':'tabViewer.close',speed);return spec?springCurve(spec,opening?kick[speed]*Math.PI*2/spec.duration:0):null;};
const instantPopupKinds=new Set(["switcher","palette","suggestions","find","zoom","tab-context","group-context","split-context","history-timeline","strip-context","noel-context","bookmark-context","favorite-context","toolbar-context","group-preview"]);
// A native glass sheet primes its decoded still before the first visible frame.
// Acquisition is independent of motion; cold acquisition latency is measured
// separately from the formation, never disguised as an opaque opening plate.
// A fresh sheet also waits (bounded) for its measured height to reach the layout, so it never opens at an estimate and
// resizes a frame later. Exact estimates make this wait zero; it only absorbs drift and content that loads its data.
/* D199: 200, not 120. The measure itself waits up to 150 ms while a popup's content is still loading its data (App.tsx, data-popup-pending): Page information then opened at its estimate and grew a frame later. An exact estimate, and a measure that arrives, make this wait nothing. */
const sizeWaitMs=200;
/** One reversible lifecycle restores the original blur-to-focus foreground. */
// A pointer pick on a menu row (founder videos, 25 Oct; the macOS pattern): the row blinks its highlight for 80ms, then
// its action runs and the menu fades out in 100ms ease-out. Rows that expand, toggle or open a submenu are not picks.
const pickHoldMs=80;
const replaying=new WeakSet<Element>();
// The signature open (round 2, founder: "things could load sequentially ... this vapor type thing ... fast enough for it
// not to be slow"; 26 Oct: "a bit slower maybe, smoother, not clippy"). On the input frame the glass condenses (the
// formation: veil from .7, scale from .985, the frost thickening out of the material's mist); the rows then form one
// after another away from the anchor, each resolving out of its own haze: a copy of the row with a fixed 4px blur fades
// out as the sharp row fades in and rises 3px into place, 120ms each, on a 14ms stagger whose whole cascade is capped at
// 90ms however long the list, so the first row reads by ~40ms and the menu is settled by ~220ms. Nothing is ever clipped:
// the sheet keeps its full silhouette from the first frame. Separators and section labels ride with the row below them.
// Frequent and keyboard-opened popups run the short cascade (8ms, capped at 60ms, 100ms rows) without the haze. GPU only:
// every row animates its own opacity and transform, and a haze row is a small layer whose blur is fixed, never animated
// (bible §3.9); the copy is removed when the cascade ends.
/** How long after its own natural end a cascade that has still not ended is ended by force (see the safety in cascade()): far longer than any hitch of a machine that does draw frames. */
export const cascadeSafetyMs=350;
const cascadeTiming={signature:{stagger:14,cap:90,row:120},quick:{stagger:8,cap:60,row:100}},hazeBlurPx=4,cascadeRise=3,cascadeEase='cubic-bezier(.16,1,.3,1)';
const rowLike='button,a,input,select,textarea,label,details,hr,h1,h2,h3,h4,p,[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=separator],.menu-row,.acira-menu-row,.tab-result-row,.tab-picture,.tab-foot,.palette-row';
const riders='hr,[role=separator],.acira-menu-sep,.menu-sep,.acira-sep,.palette-section,[class*=section-label],[class*=menu-label]';
/** A popup's rows in reading order: its header and search, then its body flattened through wrappers and groups. A
 * separator or section label joins the row after it (a trailing one joins the last row). */
export function cascadeRows(contents:HTMLElement,footer=false):HTMLElement[][]{
  const groups:HTMLElement[][]=[],pending:HTMLElement[]=[];
  const shown=(el:Element):el is HTMLElement=>el instanceof HTMLElement&&!el.hasAttribute('data-motion-skip')&&el.getClientRects().length>0;
  const add=(el:HTMLElement)=>{if(el.matches(riders)&&!el.querySelector(rowLike)){pending.push(el);return;}groups.push([...pending.splice(0),el]);};
  const walk=(el:HTMLElement,depth:number)=>{for(const child of el.children){if(groups.length>=40)return;if(!shown(child))continue;if(depth<5&&!child.matches(rowLike)&&child.querySelector(rowLike))walk(child,depth+1);else add(child);}};
  for(const fixed of contents.querySelectorAll<HTMLElement>('.popup-header,.popup-fixed-search'))if(shown(fixed))add(fixed);
  const body=contents.querySelector<HTMLElement>('.popup-body-content');if(body)walk(body,0);
  // The tab viewer's centre-out formation also brings in its fixed footer (New tab), on the edge's delay.
  if(footer)for(const fixed of contents.querySelectorAll<HTMLElement>('.popup-fixed-footer'))if(shown(fixed))add(fixed);
  if(pending.length){if(groups.length)groups[groups.length-1].push(...pending);else groups.push(pending.splice(0));}
  return groups;
}
// The first haze in a renderer pays for its blurred layers while the cold open is already busy (first layout, material
// decode): measured cold worst frame 53–120ms with it, 40–53ms without. So the cold open runs the cascade without the
// haze, and once it has settled a tiny invisible blurred layer warms that path while the menu is read; every later open
// has the full vapor at no extra frame cost.
let hazeWarm=false;
function warmHaze(plane:HTMLElement){if(hazeWarm||plane.closest('[data-popup-warmup]'))return;/* the overlay's idle dry run (App.tsx OverlayWarmup) is never painted, so it must not mark the blurred-layer path warm */hazeWarm=true;const dot=document.createElement('div');dot.setAttribute('aria-hidden','true');dot.style.cssText=`position:absolute;left:30px;top:30px;width:12px;height:12px;background:currentColor;filter:blur(${hazeBlurPx}px);opacity:.01;pointer-events:none`;plane.append(dot);dot.animate([{opacity:.01},{opacity:.02}],{duration:48}).finished.then(()=>dot.remove(),()=>dot.remove());}
// centreOut (the tab viewer, tabViewerMotion.ts): each row's delay grows with its distance from the sheet's centre and it
// starts a little nearer the centre, so the rows bloom outwards from the middle; never top to bottom.
export function cascade(plane:HTMLElement,{haze:wanted,quick,upward,scale=1,centreOut=false}:{haze:boolean;quick:boolean;upward:boolean;scale?:number;centreOut?:boolean}):()=>void{
  const haze=wanted&&hazeWarm;
  const sharp=plane.querySelector<HTMLElement>(':scope > .popup-contents:not([data-vapor-layer])');if(!sharp)return()=>{};
  const base=quick?cascadeTiming.quick:cascadeTiming.signature,timing={stagger:base.stagger*scale,cap:base.cap*scale,row:base.row*scale},order=(groups:HTMLElement[][])=>upward?groups.reverse():groups;
  const rows=centreOut?cascadeRows(sharp,true):order(cascadeRows(sharp));if(!rows.length)return()=>{};
  const step=rows.length>1?Math.min(timing.stagger,timing.cap/(rows.length-1)):0,lift=`translateY(${cascadeRise}px)`,animations:Animation[]=[];
  let delays=rows.map((_,i)=>Math.round(i*step)),lifts=rows.map(()=>lift);
  if(centreOut){
    const box=sharp.getBoundingClientRect(),middle=box.top+box.height/2;
    const offsets=rows.map(group=>{let top=Infinity,bottom=-Infinity;for(const el of group){const rect=el.getBoundingClientRect();top=Math.min(top,rect.top);bottom=Math.max(bottom,rect.bottom);}return Number.isFinite(top)?(top+bottom)/2-middle:0;});
    delays=centreOutDelays(offsets,box.height/2,timing.cap);lifts=offsets.map(offset=>`translateY(${centreOutPull(offset)}px)`);
  }
  // While the rows form, the plane says so: their rise (and the haze copy) briefly overflow the list, and the menu's
  // scroll cue must not read that as a list that scrolls (panels.css).
  plane.dataset.forming='';
  rows.forEach((group,i)=>{for(const el of group)animations.push(el.animate([{opacity:0,transform:lifts[i]},{opacity:1,transform:'none'}],{duration:timing.row,delay:delays[i],easing:cascadeEase,fill:'backwards'}));});
  // The input frame carries only the glass and the rows' start; the haze copy is built one frame later, its rows in step
  // with the sharp ones (negative delays), so the first frame presents as early as it can.
  let copy:HTMLElement|null=null,frame=0,ended=false,calm=false,safety:ReturnType<typeof setTimeout>|undefined;const startedAt=performance.now();
  const end=()=>{if(ended)return;ended=true;clearTimeout(safety);cancelAnimationFrame(frame);for(const animation of animations)animation.cancel();copy?.remove();delete plane.dataset.forming;if(wanted&&!calm&&plane.isConnected)warmHaze(plane);};
  // Safety (a Linux tester's 13.10 recording: every row blank, only a late-mounted row drawn): where the frame ticks for the popup are starved the rows' animations never advance, `finished` never settles, and the rows (which start from
  // opacity 0) stay invisible for good. A healthy open ends here by itself at the end of its last row (the timer below is then cleared and never runs); a stalled one is ended `safetyMs` after that natural end: ending cancels every
  // animation, so the rows are as styled (drawn), the haze copy is gone and the plane stops saying it is forming. Never earlier than the natural end, so the motion on a healthy machine is untouched; no haze warm-up on this path.
  safety=setTimeout(()=>{calm=true;end();},Math.ceil(Math.max(0,...delays)+timing.row)+cascadeSafetyMs);
  const settle=()=>{Promise.all(animations.map(animation=>animation.finished)).then(end,end);};
  const addHaze=()=>{
    if(ended||!sharp.isConnected)return;
    // The haze is a copy pinned to the sharp content's own box, so every haze row sits exactly on its row.
    copy=sharp.cloneNode(true) as HTMLElement;copy.dataset.vaporLayer='';copy.classList.add('popup-vapor');copy.setAttribute('aria-hidden','true');copy.inert=true;
    copy.style.cssText+=`;position:absolute;left:${sharp.offsetLeft}px;top:${sharp.offsetTop}px;width:${sharp.offsetWidth}px;height:${sharp.offsetHeight}px`;
    for(const el of copy.querySelectorAll('[id],[autofocus],[tabindex],a,button,input,textarea,select')){el.removeAttribute('id');el.removeAttribute('autofocus');el.setAttribute('tabindex','-1');}
    sharp.after(copy);
    const elapsed=performance.now()-startedAt;
    (centreOut?cascadeRows(copy,true):order(cascadeRows(copy))).forEach((group,i)=>{if(i>=delays.length)return;for(const el of group){el.style.filter=`blur(${hazeBlurPx}px)`;animations.push(el.animate([{opacity:.7,transform:lifts[i]},{opacity:0,transform:'none'}],{duration:timing.row,delay:Math.round(delays[i]-elapsed),easing:cascadeEase,fill:'both'}));}});
    settle();
  };
  if(haze)frame=requestAnimationFrame(addHaze);else settle();
  return end;
}
// The aperture (R3-26, research §5.4): a pointer-opened panel grows out of the corner nearest its trigger as a rounded clip
// that widens on the `menu.grow` / `popover.grow` spring (Premium ×1.7, with the launch kick), and closes back into it on
// `menu.shrink`. The material and the text stay at their final size, never scaled; the glass condense and the row vapor run
// as before inside it. The clip is relative to the plane (the panel plus 24px on every side) and ends 80px beyond it, so the
// panel's own shadow, which reaches further than the plane, is let out once the panel stands whole and is never cut (15.1:
// until then every side waits at the panel's edge, with the panel's own rounding: ui/apertureClip.ts). Opening continues from a running close (and the other way round) from the clip as it is drawn.
// `pad` is how far the clipped element's box reaches around the panel: 24px for the plane, 0 for a local sheet's glass, text and
// mist, which clip themselves (the plane of a local sheet must stay unclipped, see the formation effect).
const apertureSeed=28,apertureRadius=8,apertureReach=104;
function apertureAnimation(node:HTMLElement,{width,height,origin,opening,centered,previous,tabViewer=false,pad=24,timing,home,carry}:{width:number;height:number;origin:{x:number;y:number};opening:boolean;centered:boolean;previous:Animation|null;tabViewer?:boolean;pad?:number;timing?:{duration:number;delay:number;easing:string};home?:Homeward;carry?:string|null}):Animation|null{
  const speed=motionSpeed(),token:MotionTokenId=tabViewer?(opening?'tabViewer.open':'tabViewer.close'):opening?(centered?'popover.grow':'menu.grow'):'menu.shrink',spec=springFor(token,speed);
  if(!spec)return null;
  // Four round corners in every frame (ui/apertureClip.ts): a side of the clip waits at the sheet's edge, with the sheet's own rounding, until all four are there; then the shadow is let out.
  const W=width+2*pad,H=height+2*pad,cx=pad+origin.x*width,cy=pad+origin.y*height,half=apertureSeed/2,radius=parseFloat(getComputedStyle(node).borderTopLeftRadius)||apertureRadius;
  const seedSides=insideCorner(onSheet([cy-half,W-cx-half,H-cy-half,cx-half],pad),pad,width,height,radius),seed=insetOf(seedSides,radius),opened=(from:Sides)=>openingFrames(from,pad,apertureReach,radius);
  // Where the clip stood when the movement before this one was cut short: that movement read it in its own cleanup, before it cancelled its animations (by the time this runs, nothing of it is
  // running any more, so reading it here found nothing and the next movement started from an end: a pop-up pressed again in its opening snapped to full size for a frame, filmed on C4).
  const running=carry&&carry!=='none'?carry:previous&&previous.playState==='running'?getComputedStyle(node).clipPath:'none';
  const stands=running&&running!=='none'?sidesOf(running):null,homewards=(from:Sides):Keyframe[]=>[{clipPath:insetOf(onSheet(from,pad),radius)},{clipPath:seed}],frames=opening?opened(stands??seedSides):homewards(stands??[pad,pad,pad,pad]);
  // The way home (the founder, 24 Dec: leaving is the opening played back; ui/homeward.ts): the opening's own keyframes and curve, reversed, from where the opening had just uncovered the plate, so the clip
  // moves on the plate from the first frame after the press. A close that begins while the pop-up is still opening goes on from where the clip stands.
  if(home)return stands?node.animate(homewards(stands),{duration:home.ms,easing:`cubic-bezier(${homeTurn.join(',')})`,fill:'both'}):node.animate(opened(seedSides),{duration:home.duration,easing:home.easing,direction:'reverse',delay:-home.skip,fill:'both'});
  if(timing)return node.animate(frames,{...timing,fill:'both'});
  const velocity=opening?kick[speed]*Math.PI*2/spec.duration:0,{duration,easing}=springEasing(spec,1,velocity);
  return node.animate(frames,{duration,easing,fill:'both'});
}
/** A passive surface's scene (sceneKey ends in its kind): never a panel to morph from or into. */
const passiveScene=(key:string)=>/:(?:toast|zoom|group-preview)$/.test(key);
/**
 * The popup sheet, with the one thing it cannot do by itself: take over from a menu for a form whose box is not known yet (ui/popupHandover.ts). Until the form has its measured box the sheet below is handed the menu's own props,
 * unchanged, so nothing on screen moves: the same box, rows and glass. The form is mounted beside the menu, unseen and at its coming width, which is how it gets measured. Then the sheet is handed the form, and its ordinary
 * popup-to-popup morph runs from the menu's box to the form's. Each scene lives in its own slot, so the form that was measured is the form that is shown (its field keeps the keyboard), and a menu's rows are never mounted again.
 */
export function SheetPopupSurface(props:PopupSurfaceProps){
  const kept=useRef<{props:PopupSurfaceProps;slot:number;waitingFor?:string}>({props,slot:0});
  const [lateFor,setLateFor]=useState<string>();
  // The scene whose row has asked for such a form (ui/popupHandover.ts announceHandover), until the next popup is here or the wait is over.
  const picked=useRef<string>(undefined),busy=useRef(false),[,redraw]=useState(0);
  useEffect(()=>{let timer:ReturnType<typeof setTimeout>|undefined;const mark=()=>{if(kept.current.props.closing)return;picked.current=kept.current.props.sceneKey;redraw(n=>n+1);clearTimeout(timer);timer=setTimeout(()=>{picked.current=undefined;redraw(n=>n+1);},pickedWaitMs);};window.addEventListener(handoverPickedEvent,mark);return()=>{clearTimeout(timer);window.removeEventListener(handoverPickedEvent,mark);};},[]);
  const last=kept.current,waiting=last.waitingFor===props.sceneKey;
  if(picked.current!==props.sceneKey)picked.current=undefined;
  const asPicked=picked.current!==undefined&&last.props.sceneKey===props.sceneKey&&!last.props.closing;
  // A menu that is itself leaving is never kept. A popup that closes while the menu is kept closes as the menu, for good: neither a late measure nor the bound hands a closing sheet to the form.
  const guess=keepsMenu(last.props.sceneKey,props.sceneKey,!!props.sizePending);
  const holding=!last.props.closing&&(props.closing?waiting||guess:guess&&lateFor!==props.sceneKey);
  if(holding)kept.current={...last,waitingFor:props.sceneKey};
  else if(!asPicked)kept.current={props,slot:waiting&&props.sceneKey!==last.props.sceneKey?last.slot+1:last.slot};
  busy.current=holding||asPicked;
  useEffect(()=>{if(!holding)return;const timer=setTimeout(()=>setLateFor(props.sceneKey),handoverWaitMs);return()=>clearTimeout(timer);},[holding,props.sceneKey]);
  const shown=holding||asPicked?{...last.props,closing:props.closing}:props,slot=kept.current.slot;
  // A menu on its way to a form takes no second pick. Nothing about its look changes, so the row under the pointer stays lit.
  const onePick=(event:{preventDefault():void;stopPropagation():void})=>{if(busy.current||picked.current!==undefined){event.preventDefault();event.stopPropagation();}};
  return <PopupSheet {...shown}>{[<div key={slot} className="popup-slot" onClickCapture={onePick}>{shown.children}</div>,
    holding?<div key={slot+1} className="popup-slot" data-next="" aria-hidden="true" style={{width:props.geometry.bounds.width,height:props.geometry.bounds.height}}>{props.children}</div>:null]}</PopupSheet>;
}
function PopupSheet({geometry,state,sceneKey,native=false,closing=false,overlayId,appearance,sizePending=false,keyboard=false,vaporOrigin,from,children}:PopupSurfaceProps) {
  // Selection can publish a new page context before the host close arrives.
  // Record departure before the callback so this frozen glass can finish exiting.
  const [departingScene,setDepartingScene]=useState<string>();
  const [sharpOnly,setSharpOnly]=useState(()=>matchMedia('(forced-colors: active), (prefers-contrast: more)').matches);
  useEffect(()=>{const media=matchMedia('(forced-colors: active), (prefers-contrast: more)'),update=()=>setSharpOnly(media.matches);media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
  const [present,safeToRemove]=usePresence(),inactive=closing||!present||departingScene===sceneKey,reduced=state.settings.reducedMotion||sharpOnly;
  const clipAt=useRef<string|null>(null);/* where the clip stood when a movement was cut short, for the one that follows at once */
  const root=useRef<HTMLDivElement>(null),plane=useRef<HTMLDivElement>(null),material=useRef<HTMLDivElement>(null),mist=useRef<HTMLDivElement>(null),formed=useRef(false),lastScene=useRef(sceneKey),phase=useRef<'hidden'|'opening'|'open'|'closing'>('hidden'),finish=useRef(()=>{}),vapor=useRef(()=>{}),painted=useRef<FormationPaint>({}),apertureRef=useRef<Animation|null>(null),/* Easy Files: where its vapor stands (0 gone, 1 formed), so a close during the open (or the reverse) turns round on the painted frame */efAt=useRef(0);
  const pendingPick=useRef<{row:HTMLElement;timer:ReturnType<typeof setTimeout>}|null>(null),pickContext=useRef({inactive,sceneKey});
  pickContext.current={inactive,sceneKey};
  const cancelPick=useCallback(()=>{const pending=pendingPick.current;if(!pending)return;clearTimeout(pending.timer);delete pending.row.dataset.picked;pendingPick.current=null;if(root.current)delete root.current.dataset.pick;},[]);
  useLayoutEffect(()=>{if(inactive)cancelPick();return cancelPick;},[inactive,sceneKey,cancelPick]);
  // The welcome and the member card hide the surface they leave (features/welcome). The layer keeps ONE surface while the last scene is going away, so whatever opens within that second takes the hiding off: a menu, the ranks or a report came up unseen.
  useLayoutEffect(()=>{const el=root.current;if(!el||el.dataset.wpHid===undefined)return;delete el.dataset.wpHid;for(const name of ['visibility','transition','animation'])el.style.removeProperty(name);},[sceneKey]);
  useEffect(()=>{if(!present&&reduced)safeToRemove?.();},[present,reduced,safeToRemove]);
  useEffect(()=>()=>vapor.current(),[]);
  const [ready,setReady]=useState(false),[interactive,setInteractive]=useState(false),[settled,setSettled]=useState(false);
  const context=[state.activeBrowserProfileId,state.activeTabId,state.windowUi.split?.tabIds.join(','),state.settings.interfaceScale].join(':');
  const primedContext=useRef(context),contextPrimed=primedContext.current===context,visibleReady=ready&&(contextPrimed||inactive);
  /* Beta 14 AL: the welcome has no glass of its own (the whole window frosts behind it, desktop/welcome-frost.cjs) */const welcome=sceneKey.endsWith(':welcome'),menuMaterial=menuMaterialOf(state.settings),solidFor=useRef<number>(undefined);
  /* Matte and Glossy: a solid menu (ui/popupMaterial.ts). Glass chosen, or a theme taken off, in an open pop-up that is solid: it keeps its plate until it closes (its page was never taken; the wait for one
     ended on a near-black plate), and the next one opens as glass. */
  if(menuMaterial)solidFor.current=overlayId;
  const keepsPlate=!menuMaterial&&solidFor.current!==undefined&&solidFor.current===overlayId,solidMenu=keepsPlate||menuIsSolid(state.settings);
  const backdrop=usePopupBackdrop({id:overlayId,enabled:native&&!solidMenu&&!welcome,closing:inactive,context,geometryKey:`${geometry.bounds.x},${geometry.bounds.y},${geometry.bounds.width},${geometry.bounds.height}`});
  // D199: the sheet waits, unpainted, for its captured glass, at most glassHoldMs; past that it opens on the plate and keeps it for this open (popupMaterial.ts).
  const [plateKept,setPlateKept]=useState<string>(),glassKey=`${overlayId}:${context}`,late=plateKept===glassKey,waiting=native&&!inactive&&!welcome&&!solidMenu&&backdrop.status==='pending'&&!late;
  useEffect(()=>{if(!waiting)return;const timer=setTimeout(()=>setPlateKept(glassKey),glassHoldMs);return()=>clearTimeout(timer);},[waiting,glassKey]);
  const baseProvider=welcome?'opaque':popupMaterialProvider({native,reducedTransparency:solidMenu,status:backdrop.status,opaque:backdrop.opaque,visible:visibleReady,late});
  // D193 / Beta 14.5: the native material layer's hand-shake with main is bounded (sheetReadyHandshake.ts). The sheet that is already on screen on its dense plate keeps drawing it until main has put the native glass
  // under it (it used to lose the plate the moment the provider turned native and showed the page through it for the length of the two IPC answers: the flicker of a popup whose capture came late), and a
  // hand-shake that is still unanswered after the bound shows the content on the dense plate for good ('late'): never a popup that stays hidden.
  const [handshake,setHandshake]=useState<{key:string;late:boolean;acked:boolean}>({key:'',late:false,acked:false});
  const handshakeKey=`${overlayId}:${sceneKey}`,shake=handshake.key===handshakeKey?handshake:{key:handshakeKey,late:false,acked:false};
  const nativeLayer=baseProvider==='native'&&!shake.late;
  const provider:PopupMaterialProvider=baseProvider==='native'&&(shake.late||visibleReady&&!shake.acked)?'opaque':baseProvider;
  useLayoutEffect(()=>{
    if(contextPrimed||inactive)return;
    // 14.12 (hunt round 2, M03): a toast already on screen stays through a tab change; its glass keeps the last picture until the new one lands (useToastFrost). It hid for ~40 ms, then came back.
    if(sceneKey.endsWith(':toast')&&formed.current){primedContext.current=context;return;}
    // A new context cannot display the old frozen pixels or an opaque warming
    // plate. Re-prime before its first visible frame; an old close may finish.
    primedContext.current=context;vapor.current();formed.current=false;painted.current={};phase.current='hidden';setReady(false);setInteractive(false);setSettled(false);
  },[context,contextPrimed,inactive,sceneKey]);
  // A toast, the zoom figure and a group's preview are passive surfaces, not a panel (main's host says the same, desktop/composition.cjs placeFloating):
  // a popup taking over from one, or one taking over from a popup, opens fresh in its own place. It morphed from the other's box instead, so
  // Profiles opened from its chip flew in from the toast's corner (founder, Beta 14 on 13.10: "glitches and then shows"). Popup to popup still morphs.
  const shownScene=useRef(sceneKey),passiveSwitch=shownScene.current!==sceneKey&&passiveScene(shownScene.current)!==passiveScene(sceneKey);
  useLayoutEffect(()=>{
    const was=shownScene.current;shownScene.current=sceneKey;
    if(inactive||was===sceneKey||passiveScene(was)===passiveScene(sceneKey))return;
    vapor.current();formed.current=false;painted.current={};phase.current='hidden';setReady(false);setInteractive(false);setSettled(false);
  },[sceneKey,inactive]);
  const [sizeLate,setSizeLate]=useState(false);
  useEffect(()=>{setSizeLate(false);if(!sizePending||inactive)return;const timer=setTimeout(()=>setSizeLate(true),sizeWaitMs);return()=>clearTimeout(timer);},[sizePending,inactive,overlayId]);
  const materialReady=(contextPrimed||inactive)&&provider!=='pending'&&(ready||!sizePending||sizeLate);
  useLayoutEffect(()=>{
    if(inactive||!materialReady)return;
    let cancelled=false,frame=0;
    const waitForBox=()=>new Promise<void>(resolve=>{let frames=0;const check=()=>{const node=root.current;if(cancelled||!node||frames++>=3||Math.abs(node.offsetHeight-geometry.bounds.height)<1&&Math.abs(node.offsetWidth-geometry.bounds.width)<1)resolve();else frame=requestAnimationFrame(check);};check();});
    const prepare=async()=>{
      const layer=nativeLayer?'native':'renderer';
      // Captured renderer material has already decoded and frozen. Native
      // fallback still primes its material/content handshake before reveal.
      // Every sheet also waits for Motion to commit its measured box (D199: the one over a page too): Motion applies a new box a frame after the layout
      // arrives, and a sheet revealed between the two showed one frame at the old estimate (page information 363, then 459).
      if(layer==='renderer'){if(!ready)await waitForBox();if(cancelled)return;setReady(true);if(native&&overlayId!==undefined)void(async()=>{if(await runtime.overlayReady?.(overlayId,'material',layer))await runtime.overlayReady?.(overlayId,'content',layer);})();return;}
      // The native hand-shake waits at most nativeAckWaitMs (a false answer is asked again): 'late' hands the sheet its dense plate, which runs this effect again on the renderer layer and shows the content.
      const answer=native&&overlayId!==undefined?await awaitNativeAck(async stage=>runtime.overlayReady?.(overlayId,stage,layer),{cancelled:()=>cancelled}):'acked';
      if(cancelled||answer==='cancelled')return;
      if(answer==='late'){setHandshake({key:handshakeKey,late:true,acked:false});return;}
      // motion applies a new box a frame after the layout arrives: reveal once the sheet is drawn at that size (a few frames at most).
      if(!ready)await waitForBox();
      if(!cancelled){setHandshake({key:handshakeKey,late:false,acked:true});setReady(true);}
    };
    void prepare();
    return()=>{cancelled=true;cancelAnimationFrame(frame);};
  },[native,overlayId,inactive,materialReady,nativeLayer,handshakeKey,geometry.bounds.x,geometry.bounds.y,geometry.bounds.width,geometry.bounds.height]);
  useLayoutEffect(()=>{
    const node=plane.current;if(!node)return;
    // Rows resolve away from the anchor: downward menus top-first, upward ones bottom-first.
    const found=[...node.querySelectorAll<HTMLElement>('.popup-header,.popup-fixed-search,.popup-body-content>*')].slice(0,48),items=geometry.origin.y===1?found.reverse():found;
    items.forEach(item=>{item.dataset.sheetItem='';});
    return()=>items.forEach(item=>{delete item.dataset.sheetItem;});
  },[sceneKey,geometry.origin.y]);
  useLayoutEffect(()=>{
    const node=plane.current,surface=material.current,haze=mist.current;if(!node||!surface||!haze||!visibleReady)return;
    const switching=lastScene.current!==sceneKey&&formed.current&&!inactive,reversing=phase.current==='closing'&&!inactive;lastScene.current=sceneKey;
    const start:FormationPaint={...restingFormation,...painted.current};
    // Design bible §3.9: keyboard-paced and 100x/day surfaces (right-click menus, tab search, palette, suggestions,
    // find, zoom) get the short open; toolbar popups condense from their anchor. Keyboard-dismissed popups leave at once;
    // a picked row's menu fades on the close curve.
    const kind=sceneKey.split(":").pop()||"",tabViewer=kind==='tabs'&&!reduced,instant=instantPopupKinds.has(kind),pick=root.current?.dataset.pick,keyed=!tabViewer&&(inactive?keyboardInput()&&pick!=='pointer'&&pick!=='selection':keyboard),quiet=reduced||instant||keyed||!tabViewer&&inactive&&pick==='pointer';
    if(!inactive&&root.current)delete root.current.dataset.pick;
    // A local sheet's glass is dense and frosted from the input frame, so its rows must read at once too: an empty frosted plate
    // growing from the trigger for the length of the signature cascade (stretched by the animation speed) read as a glitch.
    const centered=geometry.origin.x===.5&&geometry.origin.y===.5,quick=!inactive&&!reduced&&(instant||keyed||provider==='css');
    // The animation-speed setting (R3-17) stretches every duration here: Premium 1.7x, Fast 1x (the timings from before the
    // setting), Off is the reduced path. Frequent and keyboard-opened popups take only part of the stretch: they must never feel slow.
    const speed=reduced?1:motionScaleOf(state.settings),stretch=instant||keyed?frequentScale(speed):speed;
    // A toast host leaves at once: its cards have already left on their own spring, and the bare host holds no material to fade.
    const viewerSpring=tabViewer?tabViewerSpring(!inactive):null;
    // The plane (glass, mist and everything drawn on it) carries opacity, focus and rise on ONE curve, so the glass is never denser than its content, in either
    // direction. Only where the glass is Acira's own (a native-material fallback or a page-drawn popup keeps today's look) and never for the tab viewer or a toast.
    const suggestionsKind=kind==='suggestions',glassVapor=suggestionsKind&&!tabViewer&&!reduced&&provider!=='css'&&!sceneKey.endsWith(':toast')&&(inactive?instant:quick),vaporBlur=suggestionsBlurPx;
    // Beta 14 AK: a dialog or a prompt forms and leaves as the co-founder's sample does (dialogVapor): one flat plane, no cascade, no reveal clip, the exit is the entrance backwards.
    const dialogKind=kind in dialogVapor.kinds,dialogVaporOn=dialogKind&&!tabViewer&&!reduced&&provider!=='css'&&!sceneKey.endsWith(':toast'),dialogEase=(x:number)=>formationEase(x,dialogVapor.curve),dialogRise=dialogKind?dialogVapor.kinds[kind].rise:0;
    // Easy Files (approved look): the vapor, in and out on one clock, 150ms x the motion speed setting (the sample's own `stretch`: the house shortens it for a key press, as for every popup). Esc and a click away leave the same way: never a cut.
    const ef=kind==='easy-files'&&!reduced;
    const duration=ef?easyFilesVapor.ms*stretch:tabViewer?viewerSpring?.duration??reducedOpenMs:dialogVaporOn?dialogVapor.ms*speed:(inactive?((keyed&&!(glassVapor&&suggestionsKind))||sceneKey.endsWith(':toast')?0:glassVapor&&suggestionsKind?suggestionsCloseMs:closeMs):reduced?reducedOpenMs:quick?(glassVapor&&suggestionsKind?suggestionsOpenMs:quickOpenMs):centered?formationDialogMs:formationOpenMs)*(reduced?1:stretch);
    // The signature open (cascade, above): the glass is on screen from the input frame (.7, scale .985, its frost
    // thickening out of the mist) and the rows form on their own clock; reduced motion is a cut (a zero-length plan paints its last frame at once).
    // Keyboard, 100x/day and centred panels (Alt+T) open dense: dark from their first frame in dark, never a grey plate.
    const glassFloor=glassVapor?0:quick||centered&&!inactive?1:0;
    const signature=!inactive&&!switching&&!reversing&&!reduced&&!sceneKey.endsWith(':toast')&&!dialogVaporOn;
    const lift=quick||glassVapor?3:4,rise=centered?0:geometry.origin.y>.5?lift:-lift,vaporScale=suggestionsKind?1:.985,vaporEase=(x:number)=>formationEase(x,vaporCurve);
    // Where the vapor stands now (0 gone, 1 formed): a turn-around plays from there, forwards to open and backwards to leave, never from either end.
    // 14.12 (hunt round 2 M01, the team's word 23 Dec): a menu's rows leave first, a quick fade over the plate while it is still dense, so a page's words never cross them; then the plate
    // fades and clips back to its trigger on ONE clock that ends inside the close time (the shrink spring settled after the fade and left a stub); the fade is done at 70 % of the clip, so no piece of it lingers at the trigger. It follows the look's mark, which every window wears since Beta 15 (ui/AgentGroupColors.tsx): everyone's close.
    const rowsFirst=inactive&&!ef&&!dialogVaporOn&&!glassVapor&&!tabViewer&&!reduced&&!quiet&&!sceneKey.endsWith(':toast')&&duration>0&&document.documentElement.dataset.agentLook==='soft';
    // THE FOUNDER, 24 Dec, the day after M01: LEAVING IS THE OPENING PLAYED BACK (the films of C3: the rows dimmed for 60 ms, then the empty plate went at full size; nobody saw the way back into the button). Wherever
    // the pop-up has a clip, it takes the way home (ui/homeward.ts) from the first frame, as long as the opening took to uncover the plate. M01 stays mended: the plate stays dense until the clip is nearly
    // home (rowsLead is the wait before its fade) and its fade ends with the clip, so no stub stands at the button; the rows go with the clip and dim over it, gone before the plate thins.
    const homeSpec=rowsFirst&&!switching&&provider!=='native'?springFor(geometry.origin.x===.5&&geometry.origin.y===.5?'popover.grow':'menu.grow',motionSpeed()):null,home=homeSpec?homeward(homeSpec,kick[motionSpeed()]*Math.PI*2/homeSpec.duration,geometry.bounds.width,geometry.bounds.height,from??geometry.origin,apertureSeed,apertureReach):null;
    const rowsLead=home?Math.round(home.ms*homePlateFadeFrom):rowsFirst?Math.round(Math.min(rowsFirstMs,duration*.5)):0,plateMs=(home?home.ms:duration)-rowsLead;
    const efD=duration,efF=ef?(phase.current==='opening'||phase.current==='closing'?efAt.current:inactive?1:0):0;
    const plan=ef?easyFilesPlan(duration,inactive,efF):formationFrames({start,closing:inactive,switching,reversing,continuing:phase.current==='opening'||phase.current==='open',reduced:inactive?quiet:reduced,duration:rowsLead?(home?plateMs:Math.round(plateMs*rowsFirstFadeShare)):duration,firstDelay:0,enterOpacity:reduced?0:glassFloor?.9:quick?.8:.7,rowStart:1,stagger:0,count:0,blur:0,enterScale:tabViewer?tabViewerScale:.985,exitScale:tabViewer?tabViewerScale:.98,exitBlur:0,...(viewerSpring?{curve:viewerSpring.at}:{}),rise:centered?0:geometry.origin.y>.5?lift:-lift,exitRise:centered?0:geometry.origin.y>.5?2:-2,
     // the vapor (above): one curve for opacity, focus and rise, in and out
     ...(glassVapor?{unified:true,reduced:false,enterOpacity:0,blur:vaporBlur,enterScale:vaporScale,exitScale:vaporScale,exitBlur:vaporBlur,exitRise:rise,curve:(time:number)=>vaporEase(time/duration)}:{}),
     // a dialog or a prompt (the sample's own vapor, src/ui/sheetFormation.ts dialogVapor)
     ...(dialogVaporOn?{unified:true,reduced:false,enterOpacity:0,blur:dialogVapor.blurPx,enterScale:dialogVapor.scale,exitScale:dialogVapor.scale,exitBlur:dialogVapor.blurPx,rise:dialogRise,exitRise:dialogRise,curve:inactive?(time:number)=>1-dialogEase(1-time/duration):(time:number)=>dialogEase(time/duration)}:{})});
    phase.current=inactive?'closing':'opening';setInteractive(!inactive);setSettled(false);
    // A local backdrop-filter must sample outside its parent: for the CSS provider the plate itself carries the glass
    // progress, never its wrapper. Captured and native material ride the wrapper with the frozen frost inside it.
    const glass=provider==='css'?surface.querySelector<HTMLElement>('.popup-material')??surface:surface;
    // That backdrop-filter sees nothing through an ancestor that is partly transparent or clipped (a backdrop root), so while a local
    // sheet forms its plane only moves: the plane's opacity and the aperture ride on the text and the mist beside the glass, and the
    // glass itself is dense from the input frame (it fades only with the sheet, on close or in reduced motion).
    const contents=provider==='css'?node.querySelector<HTMLElement>('.popup-contents'):null,frost=!!contents&&!inactive&&!reduced;
    const layered=(layers:ReturnType<typeof formationLayerPaint>)=>!contents?layers:{plane:{opacity:1,transform:'none'},material:{...layers.material,opacity:frost?1:layers.material.opacity*layers.plane.opacity,transform:`${layers.plane.transform} ${layers.material.transform}`},mist:{...layers.mist,opacity:layers.mist.opacity*layers.plane.opacity}};
    const paint=(value:FormationPaint,rest=false)=>{painted.current=value;const base=formationLayerPaint(value,glassFloor,glassVapor||dialogVaporOn,dialogVaporOn),layers=layered(base);Object.assign(node.style,layers.plane);if(contents){contents.style.opacity=String(base.plane.opacity);contents.style.transform=rest?'none':base.plane.transform;}Object.assign(glass.style,layers.material);Object.assign(haze.style,layers.mist);if(rest){node.style.transform='none';glass.style.transform='none';}};
    // The plane's own motion (the rise and the 1.5% condense) rides on the glass and the text instead, about the same corner: a running transform on an
    // ancestor of the glass keeps its backdrop-filter from sampling the page until it ends (the sharp page showed through for ~300ms, then the frost came).
    if(contents)contents.style.transformOrigin=glass.style.transformOrigin=`${(from??geometry.origin).x*100}% ${(from??geometry.origin).y*100}%`;
    const startedAt=performance.now();
    let cancelled=false,done=false,timer:ReturnType<typeof setTimeout>|undefined;
    const complete=()=>{if(done||cancelled)return;done=true;if(ef)efAt.current=inactive?0:1;clearTimeout(timer);paint(plan.final,!inactive);formed.current=!inactive;phase.current=inactive?'hidden':'open';setSettled(!inactive);if(inactive){vapor.current();if(!present)safeToRemove?.();}else root.current?.dispatchEvent(new Event('acira-popup-ready',{bubbles:true}));};
    paint(plan.at(0));
    if(ef){vapor.current();vapor.current=contentVapor(node,!inactive,efD,efF);}else if(signature&&!welcome){/* Beta 14 AL: the welcome reveals itself (its own rise after the frost starts); the rows cascade of the other pop-ups would show its subtitle, coin hint and progress dots over the still-sharp window for 100-400 ms first (found in the sample, which has it) */vapor.current();vapor.current=cascade(node,{haze:!quick,quick,upward:geometry.origin.y===1,scale:stretch,centreOut:tabViewer});}else if(reduced||inactive)vapor.current();
    if(!plan.duration){complete();return()=>{cancelled=true;};}
    const layers=formationLayerFrames(plan,glassFloor,glassVapor||dialogVaporOn,dialogVaporOn),options={duration:plan.duration,easing:'linear',fill:rowsLead?'both' as const:'forwards' as const,...(rowsLead?{delay:rowsLead}:{})};
    const origin=from??geometry.origin,opening=!inactive;
    const carried=clipAt.current;clipAt.current=null;
    const previousAperture=apertureRef.current,apertureFor=(el:HTMLElement,pad:number)=>apertureAnimation(el,{width:geometry.bounds.width,height:geometry.bounds.height,origin,opening,centered:geometry.origin.x===.5&&geometry.origin.y===.5,previous:previousAperture,carry:carried,tabViewer,pad,...(home?{home}:rowsLead?{timing:{duration:plateMs,delay:rowsLead,easing:`cubic-bezier(${rowsFirstClip.join(',')})`}}:{})});
    const aperture=!ef&&!quiet&&!switching&&!tabViewer&&provider!=='native'&&!sceneKey.endsWith(':toast')&&!dialogVaporOn?(contents?apertureFor(glass,0):apertureFor(node,24)):null;
    apertureRef.current=aperture;
    const followers=aperture&&contents?[contents,haze].flatMap(el=>{const follow=apertureFor(el,0);return follow?[follow]:[];}):[];
    const planeFrames=layers.plane,materialFrames=contents?layers.material.map((frame,i)=>({...frame,opacity:frost?1:frame.opacity*layers.plane[i].opacity,transform:`${layers.plane[i].transform} ${frame.transform}`})):layers.material,mistFrames=contents?layers.mist.map((frame,i)=>({...frame,opacity:frame.opacity*layers.plane[i].opacity})):layers.mist;
    const animations=[...(contents?[]:[node.animate(planeFrames,options)]),glass.animate(materialFrames,options),haze.animate(mistFrames,options),...(contents?[contents.animate(layers.plane.map(({offset,opacity,transform})=>({offset,opacity,transform})),options)]:[]),...(aperture?[aperture]:[]),...followers,...(rowsLead?[...node.querySelectorAll<HTMLElement>('.popup-slot:not([data-next]) > *')/* a slot is display:contents (its own opacity never paints): its children fade */].map(rows=>rows.animate([{opacity:1},{opacity:0}],{duration:home?Math.round(home.ms*homeRowsGoneBy):rowsLead,easing:`cubic-bezier(${rowsFirstFade.join(',')})`,fill:'forwards'})):[])];
    const hold=Math.max(rowsLead+plan.duration,Number(aperture?.effect?.getComputedTiming().endTime)||0);
    finish.current=()=>{complete();animations.forEach(animation=>animation.cancel());vapor.current();};timer=setTimeout(()=>{complete();animations.forEach(animation=>animation.cancel());},hold+16);
    return()=>{if(!done){const elapsed=Math.max(0,Math.min(plan.duration,performance.now()-startedAt-rowsLead));paint(plan.at(elapsed));if(ef&&efD)efAt.current=easyFilesProgress(efD,inactive,efF,elapsed);clipAt.current=aperture&&aperture.playState==='running'?getComputedStyle(contents?glass:node).clipPath:null;}cancelled=true;clearTimeout(timer);animations.forEach(animation=>animation.cancel());finish.current=()=>{};};
  },[visibleReady,inactive,reduced,sceneKey]);
  const centered=geometry.origin.x===.5&&geometry.origin.y===.5,formationOrigin=sceneKey.endsWith(':tabs')?tabViewerOrigin:from??geometry.origin;
  const x=geometry.bounds.x,y=geometry.bounds.y,morphSpeed=motionScaleOf(state.settings),morph=formed.current&&!passiveSwitch?popupMorphMilliseconds(reduced,morphSpeed>0?1/morphSpeed:1)/1000:0;
  // R3-70: preserve upstream popover spring while retaining the existing identity material.
  const plateSpring=springNow('popover.grow');
  const identity=/(?:^|:)(?:profile|extensions)$/.test(sceneKey);
  const popupSettings=identity?{...state.settings,glassOpacity:Math.max(state.settings.glassOpacity??64,designTokens.material.identityTint*100)}:state.settings;
  const popupDark=appearance?appearance==='dark':state.settings.appearance==='dark'||state.settings.appearance==='system'&&matchMedia('(prefers-color-scheme: dark)').matches;
  const appearanceTokens=appearance||identity?tabViewerTokens(popupSettings,popupDark):{};
  useToastFrost({root,enabled:sceneKey.endsWith(':toast'),videos:backdrop.videos,status:backdrop.status,dark:popupDark,glass:popupSettings.glassOpacity??64});   // Beta 14 AK: the toast's frosted glass (ui/toastFrost.ts)
  return <motion.div ref={root} className={`popup-surface acira-popup-surface sheet-popup ${centered?'centered-tab-surface ':''}${native?'native-popup-surface':'local-popup'}`}
    data-panel-vapor={(sceneKey.split(':').pop()==='suggestions'&&!reduced&&provider!=='css')||undefined} data-identity-material={identity||undefined} data-material-warming={backdrop.status==='pending'||undefined} data-material-priming={!formed.current||undefined} data-formation-ready={settled||undefined} data-bare={sceneKey.endsWith(':toast')||undefined} data-round={!['suggestions','switcher','toast','welcome'].includes(sceneKey.split(':').pop()!)||undefined} data-size-pending={!visibleReady&&sizePending||undefined} data-popup-appearance={appearance} data-menu-kept={keepsPlate||undefined} data-material-provider={provider} data-material-frame={provider==='live'?'frozen':undefined} data-sheet-origin={centered?'center':`${geometry.origin.y>.5?'bottom':'top'}-${geometry.origin.x>.5?'right':'left'}`} data-preparing={!visibleReady||undefined}
    inert={inactive||!visibleReady||!interactive||undefined} style={{...appearanceTokens,position:'absolute',visibility:!visibleReady?'hidden':undefined,pointerEvents:inactive||!interactive?'none':undefined,'--popup-x':`${x}px`,'--popup-y':`${y}px`} as CSSProperties}
    initial={false} animate={{left:x,top:y,width:geometry.bounds.width,height:geometry.bounds.height}} transition={morph>0&&plateSpring?{type:'spring',duration:plateSpring.duration,bounce:0}:{duration:0}}
    onUpdate={value=>{if(typeof value.left==='number')root.current?.style.setProperty('--popup-x',`${value.left}px`);if(typeof value.top==='number')root.current?.style.setProperty('--popup-y',`${value.top}px`);}}
    onClickCapture={event=>{
      if(pendingPick.current){event.preventDefault();event.stopPropagation();return;}
      const selection=(event.target as Element).closest?.('.tab-result[data-tab-id]');
      if(native&&sceneKey.endsWith(':tabs')&&selection&&root.current?.contains(selection)){
        // Enter's synthesized click uses this path too; the tab-close button does
        // not. Preserve the existing selection, close IPC and focus order.
        root.current.dataset.pick='selection';setDepartingScene(sceneKey);
      }
      // A control inside the row (a switch, a button, a link) owns its own click: only a click on the row itself blinks and replays (popupPick.ts).
      const row=pickRowFor(event.target as Element,root.current) as HTMLElement|null;
      if(row&&root.current&&event.detail>0&&!reduced&&!replaying.has(row)){
        event.preventDefault();event.stopPropagation();finish.current();
        row.dataset.picked='';root.current.dataset.pick='pointer';
        const timer=setTimeout(()=>{const pending=pendingPick.current;if(pending?.timer!==timer)return;pendingPick.current=null;delete row.dataset.picked;if(pickContext.current.inactive||pickContext.current.sceneKey!==sceneKey||!row.isConnected||!root.current?.contains(row)||row.matches(':disabled,[aria-disabled="true"]'))return;replaying.add(row);try{row.click();}finally{replaying.delete(row);}},pickHoldMs);
        pendingPick.current={row,timer};
        return;
      }
      finish.current();
    }} onKeyDownCapture={event=>{cancelPick();if(event.key!=='Escape')finish.current();}}
    onMouseDown={event=>event.stopPropagation()}>
    <div ref={plane} className="popup-sheet-plane" style={{'--formation-origin':`calc(24px + (100% - 48px) * ${formationOrigin.x}) calc(24px + (100% - 48px) * ${formationOrigin.y})`,...(dialogVapor.kinds[sceneKey.split(':').pop()||'']?.origin?{'--formation-origin':vaporOrigin||dialogVapor.kinds[sceneKey.split(':').pop()||''].origin}:{})} as CSSProperties}>
      <div ref={mist} className="popup-sheet-mist" aria-hidden="true"/>
      <div ref={material} className="popup-sheet-material" aria-hidden="true">{(provider==='live'||provider==='opaque'||provider==='pending')&&<div className="popup-backdrop-clip" aria-hidden="true"><div className="popup-backdrop-base"/><div className="popup-captured-material" data-shown={provider==='live'||undefined}><BackdropSources videos={backdrop.videos}/><div className="popup-backdrop-tint"/></div></div>}
      <div className="popup-material" aria-hidden="true" style={{inset:24}}/></div>
      <div className="popup-contents" style={{position:'absolute',inset:24,height:'auto'}}><div data-popup-scene={sceneKey} style={{position:'absolute',inset:0,width:geometry.bounds.width,height:geometry.bounds.height}}>{children}</div></div>
    </div>
  </motion.div>;
}
