import { TEMPLATES, ownedThemes, templateNamed } from '../templates/catalog';
import { noThemePatch, ownThemeInUse, removeOwnTheme, ownThemePatch, type OwnTheme } from '../runtime/ownThemes';
import { editingTheme, ownThemeFill, useAppDark } from '../features/settings/colourEditor/ownThemeUi';
import { loadThemeReveal } from '../ui/lazyScreens';
import { systemReducedMotion } from '../ui/sharedMotion';
import {WorkspaceCoverPicker} from './WorkspaceCoverPicker';
import { isLinux } from '../ui/platform';
import {colorToCommit,completeHexColor,parseHexColor} from '../ui/hexColor';
import {toolbarLayout,toolbarLayoutPatch} from '../runtime/toolbarLayout';
import { useEffect,useId,useLayoutEffect,useState,type CSSProperties,type KeyboardEvent,type ReactNode,useRef} from 'react';
import { appearancePalettes,palettePreference } from '../runtime/appearancePalettes';
import type { Settings } from '../runtime/types';
import { useRangeDraft } from '../ui/useRangeDraft';
import { frameChromeOf } from '../ui/theme';
import './AppearanceControls.css';
import { ChevronRight,Contrast,Moon,Sun } from './AppIcons';
import { MenuToggle } from './MenuToggle';

import { t } from '../i18n';
import { paletteName } from '../features/onboarding/MakeItYours';
import { OWN_FINISH,isOwnFinish,ownFinishPatch } from '../runtime/ownColours';
import { auraColourName } from './AuraColourPicker';
import { AuraColourPopover } from './AuraColourPopover';
const modes=[{value:'light',label:t("appearancecontrols.light"),Icon:Sun},{value:'dark',label:t("appearancecontrols.dark"),Icon:Moon},{value:'system',label:t("appearancecontrols.auto"),Icon:Contrast}] as const;

/** An immediate, single-choice control. Arrow navigation stays inside its group. `label` and `optionLabel` name it for a screen reader when it is not Acira's own
 *  appearance (the colour editor's preview: it only changes what the preview shows). */
export function AppearanceModePicker({value,onChange,label:groupLabel=t("app.appearance"),optionLabel=(label:string)=>t("appearancecontrols.labelAppearance",{label})}:{value:Settings['appearance'];onChange:(value:Settings['appearance'])=>void;label?:string;optionLabel?:(label:string)=>string}){
 const index=Math.max(0,modes.findIndex(mode=>mode.value===value));
 function keyboard(event:KeyboardEvent<HTMLDivElement>){
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
  event.preventDefault();event.stopPropagation();
  const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')),focused=buttons.indexOf(document.activeElement as HTMLButtonElement),current=focused<0?index:focused;
  const next=event.key==='Home'?0:event.key==='End'?2:(current+(['ArrowLeft','ArrowUp'].includes(event.key)?2:1))%3;
  onChange(modes[next].value);buttons[next]?.focus();
 }
 return <div className="appearance-mode-picker" role="radiogroup" aria-label={groupLabel} onKeyDown={keyboard} style={{'--mode-index':index} as CSSProperties}>
  <span className="appearance-mode-indicator" aria-hidden="true"/>
  {modes.map(({value:mode,label,Icon})=><button type="button" role="radio" className="appearance-mode-option" aria-label={optionLabel(label)} aria-checked={value===mode} data-initial-focus={value===mode?'true':undefined} tabIndex={value===mode?0:-1} key={mode} onClick={()=>onChange(mode)}><Icon size={16}/><span className="appearance-mode-word">{label}</span></button>)}
 </div>;
}

export type AppearanceFinish=typeof appearancePalettes[number];

/** One finish, the one swatch style everywhere: a diagonal split of the finish's real chrome, its light-mode tone top
 * left and its dark-mode tone bottom right. Square, 4px radius, one hairline rim; selected = 2px accent ring offset 2px;
 * hover lifts with a shadow, never a scale. 24px in panels (appearance popup, "Make it yours"), 20px in Settings rows.
 * A finish applies only when chosen (click, Enter, Space) — never on hover or focus (founder, 24 Oct). onPreview and
 * onPreviewEnd are accepted for older callers and ignored. */
export function FinishSwatch({finish,selected,onSelect,size=24,showName=false,tabIndex}:{finish:AppearanceFinish;selected:boolean;onSelect:()=>void;onPreview?:()=>void;onPreviewEnd?:()=>void;size?:number;showName?:boolean;tabIndex?:number}){
 const preference=palettePreference(finish);
 const swatch=<button type="button" role="radio" className="finish-swatch" aria-checked={selected} aria-label={paletteName(finish)} title={paletteName(finish)} tabIndex={tabIndex}
  style={{'--swatch-light':frameChromeOf(preference,false),'--swatch-dark':frameChromeOf(preference,true),'--swatch-size':`${size}px`} as CSSProperties}
  onClick={onSelect}/>;
 return showName?<span className="finish-swatch-item">{swatch}<span className="finish-swatch-name">{paletteName(finish)}</span></span>:swatch;
}

/** The finishes as one radio group of FinishSwatches, one row by default (12 × 24 + 11 × 8 = 376px). Arrow keys move
 * focus; a finish applies only on click, Enter or Space.
 * 14.1 Your colours: the colours the person added (settings.ownColours) follow the 12 as swatches of the same kind, one more row; the one in use
 * wears the ring; a remove mark shows on hover or focus. `onAddColour` adds the dashed + tile that opens Acira's own picker (Settings; the
 * Appearance popup sends it to Settings). */
export function GlassFinishPicker({settings,onChange,size=24,columns=appearancePalettes.length,onAddColour,onRemoveColour,onOpenThemes,themes=true}:{/** the themes' tiles under the colours (Settings shows them in a row of their own, above the colour editor) */themes?:boolean;onOpenThemes?:()=>void;settings:Settings;onChange:(patch:Partial<Settings>)=>void;size?:number;columns?:number;onAddColour?:(anchor:HTMLElement)=>void;onRemoveColour?:(hex:string)=>void}){
 const own=isOwnFinish(settings)?settings.browserTint.toLowerCase():null;
 const selected=own?undefined:appearancePalettes.find(palette=>palette.name===settings.colorPreset&&palette.tint.toLowerCase()===settings.browserTint.toLowerCase());
 const owned=settings.ownColours??[];
 const choose=(palette:AppearanceFinish)=>onChange(palettePreference(palette));
 function keyboard(event:KeyboardEvent<HTMLDivElement>){
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
  const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')),current=buttons.indexOf(document.activeElement as HTMLButtonElement);if(current<0)return;
  event.preventDefault();event.stopPropagation();
  const top=buttons[0].getBoundingClientRect().top;
  const visibleColumns=buttons.filter(button=>Math.abs(button.getBoundingClientRect().top-top)<1).length;
  let next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(current+(event.key==='ArrowLeft'?-1:1)+buttons.length)%buttons.length;
  if(visibleColumns<buttons.length&&(event.key==='ArrowUp'||event.key==='ArrowDown')){
   const rows=Math.ceil(buttons.length/visibleColumns),row=(Math.floor(current/visibleColumns)+(event.key==='ArrowUp'?-1:1)+rows)%rows;
   next=row*visibleColumns+Math.min(current%visibleColumns,buttons.length-row*visibleColumns-1);
  }
  buttons[next]?.focus();
 }
 const ownName=(hex:string)=>t('owncolours.yourColourNamed',{name:auraColourName(hex)});
 return <div className="glass-finish">
  <div className="glass-finish-grid" role="radiogroup" aria-label={t("appearancecontrols.finish")} onKeyDown={keyboard} style={{'--swatch-size':`${size}px`,'--swatch-columns':columns} as CSSProperties}>
   {appearancePalettes.map((palette,index)=>{const on=palette===selected;return <FinishSwatch key={palette.name} finish={palette} selected={on} size={size} tabIndex={on||!selected&&!own&&index===0?0:-1} onSelect={()=>choose(palette)}/>;})}
   {owned.map(hex=>{const on=own===hex.toLowerCase();return <span key={hex} className="own-swatch-item" data-own={hex}>
    <button type="button" role="radio" className="finish-swatch own-swatch" aria-checked={on} aria-label={ownName(hex)} title={ownName(hex)} tabIndex={on?0:-1}
     style={{'--swatch-light':frameChromeOf({colorPreset:OWN_FINISH,browserTint:hex},false),'--swatch-dark':frameChromeOf({colorPreset:OWN_FINISH,browserTint:hex},true),'--swatch-size':`${size}px`} as CSSProperties}
     onClick={()=>onChange(ownFinishPatch(hex))}/>
    {onRemoveColour&&<button type="button" className="own-swatch-remove" aria-label={t('owncolours.remove',{name:auraColourName(hex)})} title={t('owncolours.remove',{name:auraColourName(hex)})} onClick={event=>{event.stopPropagation();onRemoveColour(hex);}}><span aria-hidden="true">×</span></button>}
   </span>;})}
   {onAddColour&&<button type="button" className="finish-swatch own-swatch-add" aria-label={t('owncolours.addAColour')} title={t('owncolours.addAColour')} style={{'--swatch-size':`${size}px`} as CSSProperties} onClick={event=>onAddColour(event.currentTarget)}>
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>
   </button>}
  </div>
  <span className="glass-finish-name">{own?ownName(own):(selected&&paletteName(selected))||'Custom'}</span>
  {themes&&<ThemeSwatches settings={settings} onChange={onChange} size={size} columns={columns} onOpenThemes={onOpenThemes}/>}
 </div>;
}

/** THE THEMES (b149): None first, the shop's themes you have, your own themes, then the tile that opens the shop (acira://themes). One choice, as one row: a shop
 *  theme goes on with its picture and light; one of yours puts its look on (runtime/ownThemes.ts); None takes a shop theme off. Your own are drawn from their
 *  colours (their frame corner to corner, Glossy's shine), with no picture; each has its remove mark. In the Appearance popup they follow the colours; in
 *  Settings they are a row of their own above the colour editor. Arrow keys move along them. */
export function ThemeSwatches({settings,onChange,size=24,columns=appearancePalettes.length,onOpenThemes,reveal=false,strip=false}:{settings:Settings;onChange:(patch:Partial<Settings>)=>void;size?:number;columns?:number;onOpenThemes?:()=>void;/** the theme's reveal from the pressed tile (the shop's own, loaded by ui/lazyScreens.tsx): Settings' row; the Appearance pop-up draws in its own view and keeps the plain change */reveal?:boolean;/** Settings' row (try 33): one line that scrolls inside its card, never past it; a soft fade at an end with more behind it, ‹ once it has been scrolled, the shop's › outside the scroll so it is always there, and it opens at its first picture (or with the chosen one whole in view) */strip?:boolean}){
 function keyboard(event:KeyboardEvent<HTMLDivElement>){
  if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
  const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button.finish-swatch')),current=buttons.indexOf(document.activeElement as HTMLButtonElement);if(current<0)return;
  event.preventDefault();event.stopPropagation();
  const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(current+(event.key==='ArrowLeft'||event.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length;
  buttons[next]?.focus();
 }
 const yours=settings.ownThemes??[],yourOn=ownThemeInUse(settings),dark=useAppDark();
 const shopOn=templateNamed(settings.template)?.name??'';
 // THE REVEAL (the art lead's MORPH, an earlier pass's revealTheme): a theme comes in from the pressed tile, None closes into the None tile. A shop theme's patch says what it
 // waits for by itself; one of yours is told by `done` when its look is on the window (the settings back from main: `latest`, kept current before each paint).
 const latest=useRef(settings);useLayoutEffect(()=>{latest.current=settings;});
 const go=(tile:HTMLElement,patch:Partial<Settings>,probe:{template?:string},done?:()=>boolean,direction?:'in'|'out')=>{
  const apply=()=>onChange(patch);
  if(!reveal){apply();return;}
  const r=tile.getBoundingClientRect(),origin={x:r.left+r.width/2,y:r.top+r.height/2};
  void loadThemeReveal().then(m=>m.revealTheme(origin,probe,apply,done,direction),()=>apply());
 };
 const choose=(tile:HTMLElement,name:string|undefined)=>{
  editingTheme.set(null);
  if(name){if(name!==shopOn)go(tile,{template:name},{template:name});return;}
  const patch=noThemePatch(settings);
  if(shopOn)go(tile,patch,{template:''});   // a shop theme closes into None by itself
  else if(yourOn)go(tile,patch,{},()=>!ownThemeInUse(latest.current),'out');
  else onChange(patch);
 };
 const pickYours=(tile:HTMLElement,theme:OwnTheme)=>{ if(yourOn?.id===theme.id)return; go(tile,ownThemePatch(settings,theme),{},()=>ownThemeInUse(latest.current)?.id===theme.id,'in'); };
 // Settings' strip: which ends have more behind them (the fades and ‹), measured on scroll and when the card's width changes; opened at its start, or with the chosen tile whole
 const rowRef=useRef<HTMLDivElement>(null),stripRef=useRef<HTMLDivElement>(null);
 const [ends,setEnds]=useState({before:false,after:false});
 const measure=()=>{const el=stripRef.current;if(!el)return;const max=el.scrollWidth-el.clientWidth,at=Math.abs(el.scrollLeft),long=max>4/* a line over by its own padding only (a few px) fits */,before=long&&at>1,after=long&&at<max-1;setEnds(was=>was.before===before&&was.after===after?was:{before,after});};
 // placed again whenever its width changes (the page is still laying out when it first mounts) until the person moves it: wheel, press, keys or ‹
 const touched=useRef(false);
 const place=()=>{const el=stripRef.current;if(!el||touched.current||el.clientWidth<1)return;
  const chosen=el.querySelector<HTMLElement>('[aria-checked=true]'),max=el.scrollWidth-el.clientWidth,room=24;el.scrollLeft=0;
  if(chosen){const a=chosen.getBoundingClientRect(),b=el.getBoundingClientRect();   // right to left, the line starts at the right and scrolls to negative values
   if(getComputedStyle(el).direction==='rtl'){if(a.left<b.left+room)el.scrollLeft=-Math.min(max,b.left+room-a.left);}else if(a.right>b.right-room)el.scrollLeft=Math.min(max,a.right-b.right+room);}};
 useLayoutEffect(()=>{const el=stripRef.current;if(!strip||!el)return;
  const mine=()=>{touched.current=true;};place();measure();const watch=new ResizeObserver(()=>{place();measure();});watch.observe(el);
  el.addEventListener('wheel',mine,{passive:true});el.addEventListener('pointerdown',mine);el.addEventListener('keydown',mine);
  return()=>{watch.disconnect();el.removeEventListener('wheel',mine);el.removeEventListener('pointerdown',mine);el.removeEventListener('keydown',mine);};
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[strip]);
 useLayoutEffect(()=>{if(strip)measure();});
 const back=()=>{const el=stripRef.current;if(!el)return;touched.current=true;const rtl=getComputedStyle(el).direction==='rtl',at=Math.abs(el.scrollLeft),left=at-Math.max(80,el.clientWidth*.8),to=left<40?0:left;   /* a step that would leave a sliver goes all the way to the start */
 el.scrollTo({left:rtl?-to:to,behavior:systemReducedMotion()||el.closest('.app[data-reduced-motion=true]')?'instant':'smooth'});};
 const shop=onOpenThemes&&<button type="button" className="finish-swatch template-swatch template-shop" aria-label={t("appearancecontrols.moreThemes")} title={t("appearancecontrols.moreThemes")} tabIndex={0} onClick={onOpenThemes}><svg className="sx-strip-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.5 2.5l3.5 3.5-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></button>;
 return <div className="template-swatches-row" ref={rowRef} data-strip={strip?'':undefined} data-more-before={strip&&ends.before?'':undefined} data-more-after={strip&&ends.after?'':undefined}>
  {strip&&<button type="button" className="sx-strip-back" aria-label={t('appearancecontrols.earlierThemes')} title={t('appearancecontrols.earlierThemes')} tabIndex={ends.before?0:-1} aria-hidden={ends.before?undefined:true} onClick={back}><svg className="sx-strip-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5L4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg></button>}
  <div className="glass-finish-grid template-swatches" ref={stripRef} onScroll={strip?measure:undefined} role="radiogroup" aria-label={t("appearancecontrols.templates")} onKeyDown={keyboard} style={{'--swatch-size':`${size}px`,'--swatch-columns':columns} as CSSProperties}>
  {[null,...TEMPLATES.filter(entry=>ownedThemes(settings.themesOwned).includes(entry.name))].map(entry=>{const on=entry?entry.name===shopOn:!shopOn&&!yourOn,label=entry?entry.title:t("appearancecontrols.noTemplate");return <button key={entry?.name??'none'} type="button" role="radio" className="finish-swatch template-swatch" data-template-swatch={entry?.name??'none'} aria-checked={on} aria-label={label} title={label} tabIndex={on?0:-1}
   style={entry?{backgroundImage:`url(${entry.thumb})`}:undefined} onClick={event=>choose(event.currentTarget,entry?.name)}>{!entry&&<svg className="template-none-mark" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 9.5l7-7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>}</button>;})}
  {yours.map(theme=>{const on=yourOn?.id===theme.id,label=t('ownthemes.tile',{name:theme.name});return <span key={theme.id} className="own-swatch-item own-theme-item" data-own-theme={theme.id}>
   <button type="button" role="radio" className="finish-swatch template-swatch own-theme-swatch" data-material={theme.look.frameMaterial??'glass'} aria-checked={on} aria-label={label} title={theme.name} tabIndex={on?0:-1}
    style={{backgroundImage:ownThemeFill(theme,dark)} as CSSProperties} onClick={event=>pickYours(event.currentTarget,theme)}/>
   <button type="button" className="own-swatch-remove" aria-label={t('ownthemes.remove',{name:theme.name})} title={t('ownthemes.remove',{name:theme.name})} onClick={event=>{event.stopPropagation();onChange({ownThemes:removeOwnTheme(yours,theme.id)});}}><span aria-hidden="true">×</span></button>
  </span>;})}
  {/* the last tile opens the shop (acira://themes), where a theme is got; in Settings' strip it stands after the scroll, so it is there however far the line is scrolled */}
  {!strip&&shop}
 </div>{strip&&shop}</div>;
}

/** A colour well (Settings > Appearance > Colors): the colour and its hex. 14.1: the well opens ACIRA'S OWN picker (components/AuraColourPicker.tsx),
 *  never the system one. "ff0000" and " #ff0000 " are taken as #ff0000; text that is still not a colour stays in the field with a short message
 *  (Escape puts the colour back), never a silent revert. */
export function AppearanceColorWell({label,value,onChange,piece}:{label:string;value:string;onChange:(value:string)=>void;/** the colour shown on a piece of Acira inside the picker (the colour editor) */piece?:(hex:string)=>ReactNode}){
 const [input,setInput]=useState(value),[invalid,setInvalid]=useState(false),[anchor,setAnchor]=useState<HTMLElement|null>(null),messageId=useId();useEffect(()=>{setInput(value);setInvalid(false);},[value]);
 function commit(){
  if(!parseHexColor(input)){if(input.trim())setInvalid(true);else setInput(value);return;}
  const next=colorToCommit(input,value);if(next)onChange(next);setInput(next||value);setInvalid(false);
 }
 return <div className="appearance-color-field" role="group" aria-label={label}>
  <span className="appearance-color-well" style={{'--well-color':value} as CSSProperties}><button type="button" className="appearance-color-pick" aria-label={t("appearancecontrols.labelPicker", { label: label })} aria-haspopup="dialog" aria-expanded={!!anchor} onClick={event=>setAnchor(anchor?null:event.currentTarget)}/><span aria-hidden="true"/></span>
  <input className="appearance-hex ab-input" aria-label={t("appearancecontrols.labelHexCode", { label: label })} aria-invalid={invalid||undefined} aria-describedby={invalid?messageId:undefined} value={input} maxLength={16} autoComplete="off" spellCheck={false} onChange={event=>{const text=event.target.value,next=completeHexColor(text);setInput(text);setInvalid(false);if(next)onChange(next);}} onBlur={commit} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();event.stopPropagation();commit();}else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setInput(value);setInvalid(false);}}}/>
  {invalid&&<p id={messageId} className="appearance-hex-message" role="alert">{t("appearancecontrols.hexInvalid")}</p>}
  {anchor&&<AuraColourPopover anchor={anchor} initial={value} title={label} addLabel={t('owncolours.useColour')} piece={piece} onAdd={hex=>onChange(hex)} onClose={()=>setAnchor(null)}/>}
 </div>;
}

/** Glass opacity 40–100 (round 2). 100 is the opaque endpoint and turns Reduce transparency on; the store restores the last
 * translucent value when it is turned off again, so Settings and this popup always show one value. */
export function GlassOpacitySlider({value,onChange}:{value:number;onChange:(value:number)=>void}){
 const {value:draft,bind}=useRangeDraft(value,onChange);   // D145: the same algorithm as the Settings row's slider (ui/useRangeDraft.ts)
 const solid=isLinux();   // Linux has no see-through window (desktop/platform.cjs windowMaterial): the slider is off there and says so
 return <label className="appearance-opacity"><span>{t("appearancecontrols.windowOpacity")}</span><input type="range" min={40} max={100} step={1} className="appearance-opacity-range" value={draft} aria-label={t("appearancecontrols.windowOpacity")} aria-valuetext={draft===100?t('appearancecontrols.opaqueValue'):`${draft}%`} style={{'--opacity-progress':`${(draft-40)/60*100}%`} as CSSProperties} {...bind} disabled={solid}/><output>{draft}%</output>{solid&&<small className="appearance-opacity-note">{t('settings.opacityLinux')}</small>}</label>;
}

/** Beta 14.4: "Open settings" lands where the person was: on Appearance › Transparency after the opacity slider or Reduce transparency was touched here, else on Appearance. */
export function AppearancePanel({settings,onChange,onMore,onOpenThemes,profileId,privateMode}:{settings:Settings;onOpenThemes?:()=>void;profileId?:string;privateMode?:boolean;onChange:(patch:Partial<Settings>)=>void;onMore:(target?:{section?:string;setting?:string})=>void}){
 const transparency=useRef(false),haveThemes=ownedThemes(settings.themesOwned).length>0||(settings.ownThemes?.length??0)>0;
 return <div className="appearance-panel study-appearance">
  <section className="appearance-section" aria-label={t("app.appearance")}><AppearanceModePicker value={settings.appearance} onChange={appearance=>onChange({appearance})}/></section>
  <section className="appearance-section"><div className="appearance-section-heading"><h3>{t("appearancecontrols.finish")}</h3></div><p>{t("appearancecontrols.colorsTheWindowFrameTabs")}</p><GlassFinishPicker settings={settings} onChange={onChange} columns={7} onAddColour={()=>onMore()} themes={haveThemes}/></section>
  {/* the way to the themes shop, in words (27 Dec): the picker's own last tile is a bare arrow, which said nothing here */}
  {onOpenThemes&&<button type="button" className="appearance-more appearance-themes" onClick={onOpenThemes}><span>{t(haveThemes?"appearancecontrols.moreThemes":"themes.title")}</span><ChevronRight size={15}/></button>}
  {profileId&&<section className="appearance-section"><div className="appearance-section-heading"><h3>{t('local.workspaceCover')}</h3></div><WorkspaceCoverPicker profileId={profileId} privateMode={privateMode} compact/></section>}
  <div className="appearance-preferences">
   <GlassOpacitySlider value={settings.glassOpacity} onChange={glassOpacity=>{transparency.current=true;onChange({glassOpacity});}}/>
   {/* The house switch (MenuToggle), like every other popup (R3-B03). */}
   <MenuToggle label={t("appearancecontrols.compactAutomatically")} on={toolbarLayout(settings)==='automatic'} onToggle={()=>onChange(toolbarLayoutPatch(settings,toolbarLayout(settings)==='automatic'?'expanded':'automatic'))}/>
   <MenuToggle label={t("appearancecontrols.reducedTransparency")} on={settings.reducedTransparency} onToggle={()=>{transparency.current=true;onChange({reducedTransparency:!settings.reducedTransparency});}}/>
   <MenuToggle label={t("appearancecontrols.reducedMotion")} on={settings.reducedMotion} onToggle={()=>onChange({reducedMotion:!settings.reducedMotion})}/>
  </div>
  <button type="button" className="appearance-more" onClick={()=>onMore(transparency.current?{setting:'glass-opacity'}:{section:'Appearance'})}><span>{t("appearancecontrols.openSettings")}</span><ChevronRight size={15}/></button>
 </div>;
}
