/** All open tabs as pictures (15.1): the third way the panel shows its list, beside Comfortable and Compact. Every tab is a picture of its page with its icon and name under it, the tab you are on
 *  first and then the ones you used last. The pictures are the ones Acira already keeps in memory for the tab card and the Ctrl+Tab viewer (desktop/tab-card.cjs): nothing is captured for the panel
 *  but the page on screen, and a private or Tor tab never has one. A tab with no picture yet shows its icon on a soft tile. The foot holds what is one press away: Favorites, side panel sites and
 *  pinned extensions, then New tab. */
import { useEffect,useLayoutEffect,useMemo,useRef,useState,type MouseEvent,type ReactNode } from 'react';
import type { BrowserAction,BrowserSnapshot,TabSession } from '../runtime/types';
import { runtime } from '../runtime/client';
import { tabDisplayTitle } from '../runtime/tabTitle';
import { shownPrivacy } from '../ui/tabPrivacy';
import { useSiteIconColor } from '../ui/siteIconColor';
import { useListMotion } from '../ui/sharedMotion';
import { revealInViewport } from '../ui/scrollReveal';
import { useSidebarApps } from '../ui/sidebarApps';
import { sidePanelRequest,sitesOf } from '../ui/sidePanelSites';
import { useExtensionToolbar } from '../ui/useExtensionToolbar';
import { bridge,moreRows } from '../ui/extensionButtonList';
import { footPlaces,pictureLayout } from '../ui/tabPictures';
import { openApp } from './sidebar/AciraSidebar';
import { iconAddress } from './ExtensionMoreList';
import { Picture,lookOf,type TabPicture } from './sidebar/PictureSwitcher';
import { SiteIdentityIcon } from './SiteIdentityIcon';
import { Pin,Plus,X } from './AppIcons';
import { t } from '../i18n';
import '../styles/tab-pictures.css';

/** The small pictures main keeps, asked for once per tab in the order shown, and the page on screen's own, which main takes as the panel asks and sends when it lands. */
function usePictures(ids:readonly string[],activeTabId:string){
 const [pictures,setPictures]=useState<Record<string,TabPicture>>({}),asked=useRef(new Set<string>());
 const key=ids.join(' ');
 useEffect(()=>{
  const wanted=ids.filter(id=>!asked.current.has(id));
  for(let at=0;at<wanted.length;at+=16){
   const some=wanted.slice(at,at+16);some.forEach(id=>asked.current.add(id));
   void Promise.resolve(runtime.browserCommand({type:'tab-pictures',tabId:activeTabId,ids:some,small:true})).then(answer=>{
    const got=(answer as {pictures?:Record<string,TabPicture>}|undefined)?.pictures;
    if(got&&Object.keys(got).length)setPictures(prev=>({...prev,...got}));
   }).catch(()=>{some.forEach(id=>asked.current.delete(id));});
  }
 },[key]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const off=runtime.subscribeBrowser?.(raw=>{const event=raw as unknown as {type:string;tabId?:string;picture?:TabPicture};
  if(event.type==='tab-picture'&&event.tabId&&event.picture){const id=event.tabId,small=event.picture.small;setPictures(prev=>({...prev,[id]:{small}}));}});return()=>{off?.();};},[]);
 return pictures;
}

function Tile({tab,picture,state,current,cursor,onCursor,onSelect,onClose}:{tab:TabSession;picture:TabPicture|undefined;state:BrowserSnapshot;current:boolean;cursor:boolean;onCursor:(id:string)=>void;onSelect:(id:string)=>void;onClose:(id:string)=>void}){
 const privacy=shownPrivacy(tab),icon=useSiteIconColor(tab.url,tab.favicon,!privacy&&!tab.error,!!tab.error),kept=lookOf(tab,picture),look=kept.state==='private'?kept:{...kept,color:tab.siteColor||icon||kept.color},title=tabDisplayTitle(tab);
 return <div className="tab-picture" data-cursor={cursor||undefined} data-current={current||undefined} onMouseDown={event=>{if(event.button===1)event.preventDefault();}} onAuxClick={event=>{if(event.button===1){event.preventDefault();onClose(tab.id);}}}>
  <button className="tab-picture-open" data-tab-id={tab.id} tabIndex={cursor?0:-1} aria-current={current?'page':undefined} aria-label={title} title={tab.url.startsWith('acira:')?title:`${title}\n${tab.url.slice(0,300)}`} onFocus={()=>onCursor(tab.id)} onClick={()=>onSelect(tab.id)}>
   <span className="tab-picture-page"><Picture tab={tab} look={look} size={28} state={state} src={look.small||look.large}/></span>
   <span className="tab-picture-name"><SiteIdentityIcon className="tab-picture-mark" tab={tab} url={tab.url} favicon={tab.favicon} size={16} privacy={privacy} error={!!tab.error}/><strong className="tab-picture-title">{title}</strong>{tab.pinned&&<Pin className="tab-picture-mark" size={12}/>}</span>
  </button>
  <button className="tab-picture-close" tabIndex={-1} aria-label={t('app.closeTitle',{title})} title={t('app.closeTitle',{title})} onClick={()=>onClose(tab.id)}><X size={14}/></button>
 </div>;
}

export function TabPictures({state,tabs,groups,total,currentId,cursorId,inputMode,reducedMotion,onCursor,onSelect,onClose,empty}:{
 state:BrowserSnapshot;tabs:TabSession[];/** While searching: the other workspaces' matching tabs, each under its workspace's name. */groups?:{id:string;name:string;tabs:TabSession[]}[];
 /** How many tabs the panel shows without a search: the panel keeps that size while a search narrows it. */total:number;
 currentId:string;cursorId:string;inputMode:'keyboard'|'pointer';reducedMotion:boolean;onCursor:(id:string)=>void;onSelect:(id:string)=>void;onClose:(id:string)=>void;/** What stands here when nothing matches. */empty?:ReactNode;
}){
 const root=useRef<HTMLDivElement>(null),grid=useRef<HTMLDivElement>(null),every=useMemo(()=>[...tabs,...(groups??[]).flatMap(group=>group.tabs)],[tabs,groups]);
 const pictures=usePictures(useMemo(()=>every.map(tab=>tab.id),[every]),state.activeTabId),layout=pictureLayout(total,{width:window.innerWidth,height:window.innerHeight});
 const selected=every.some(tab=>tab.id===cursorId)?cursorId:every[0]?.id;
 useListMotion(grid,tabs.map(tab=>tab.id).join(' '),{frequent:true});
 useLayoutEffect(()=>{
  const viewport=root.current?.closest<HTMLElement>('.popup-scroll'),node=root.current?.querySelector<HTMLElement>(`[data-tab-id="${selected}"]`)?.parentElement;
  if(!viewport||!node||inputMode!=='keyboard')return;
  const cancel=revealInViewport(viewport,node,reducedMotion?0:130);
  viewport.addEventListener('wheel',cancel,{passive:true});viewport.addEventListener('pointerdown',cancel);
  return()=>{cancel();viewport.removeEventListener('wheel',cancel);viewport.removeEventListener('pointerdown',cancel);};
 },[selected,inputMode,reducedMotion]);
 const tile=(tab:TabSession)=><Tile key={tab.id} tab={tab} picture={pictures[tab.id]} state={state} current={tab.id===currentId} cursor={tab.id===selected} onCursor={onCursor} onSelect={onSelect} onClose={onClose}/>;
 return <div ref={root} className="tab-pictures" style={{'--tp-columns':layout.columns,'--tp-row':`${layout.row}px`,'--tp-page':`${layout.picture.height}px`,minHeight:layout.list} as React.CSSProperties}>
  <div ref={grid} className="tab-pictures-grid">{tabs.map(tile)}</div>
  {groups?.map(group=><div className="tab-pictures-group" role="group" aria-label={t('workspaces.foundIn',{name:group.name})} key={group.id}>
   <div className="tab-result-group-head" aria-hidden="true">{t('workspaces.foundIn',{name:group.name})}</div><div className="tab-pictures-grid">{group.tabs.map(tile)}</div>
  </div>)}
  {empty}
 </div>;
}

/** The row at the panel's foot. What is there is what the person has chosen already (Favorites, side panel sites, pinned extensions); a kind with nothing in it takes no room, and as many stand as fit whole. */
export function TabPanelFoot({state,tab,total,dispatch,close,newTab,shortcut}:{state:BrowserSnapshot;tab:TabSession;total:number;dispatch:(action:BrowserAction)=>void;close:()=>void;newTab:()=>void;shortcut?:string|null}){
 const profileId=tab.browserProfileId,privateMode=!!state.browserProfiles.find(item=>item.id===profileId)?.private,{apps,hidden}=useSidebarApps(profileId,privateMode),target=useExtensionToolbar(tab);
 const sites=sitesOf(state),engine=target?.partition&&target.webContentsId!=null?{partition:target.partition,page:target.webContentsId}:null,extensions=engine?moreRows(target!.pinnedIds,engine.page):[],favorites=hidden?[]:apps;
 const room=footPlaces(pictureLayout(total,{width:window.innerWidth,height:window.innerHeight}).width,favorites.length,sites.length,extensions.length);
 const run=(event:MouseEvent<HTMLButtonElement>,id:string,eventType:'click'|'contextmenu')=>{
  event.preventDefault();if(!engine)return;
  // the extension's own pop-up opens where its button stands in this row, as it does from the toolbar
  const box=event.currentTarget.getBoundingClientRect();
  void bridge()?.activate(engine.partition,{eventType,extensionId:id,tabId:engine.page,alignment:'bottom right',anchorRect:{x:Math.round(box.left),y:Math.round(box.top),width:Math.round(box.width),height:Math.round(box.height)}});close();
 };
 const kinds=[
  room.favorites>0&&<div key="f" className="tab-foot-kind" role="group" aria-label={t('acirasidebar.favorites')}>{favorites.slice(0,room.favorites).map(app=><button key={app.id} type="button" className="tab-foot-icon" title={app.title} aria-label={app.title}
   onClick={event=>{openApp(event,app,state,dispatch,profileId);close();}} onAuxClick={event=>{if(event.button===1)openApp(event,app,state,dispatch,profileId);}}><SiteIdentityIcon url={app.url} favicon={app.icon||''} own={app.own} name={app.title} size={18}/></button>)}</div>,
  room.sites>0&&<div key="s" className="tab-foot-kind" role="group" aria-label={t('sidepanel.group')}>{sites.slice(0,room.sites).map(site=><button key={site.id} type="button" className="tab-foot-icon" title={site.title} aria-label={site.title}
   onClick={()=>{void sidePanelRequest({type:'sidepanel.toggle',id:site.id});close();}}><SiteIdentityIcon url={site.url} favicon={site.icon||''} size={18}/></button>)}</div>,
  room.extensions>0&&engine&&<div key="e" className="tab-foot-kind" role="group" aria-label={t('browserextensionactions.pinnedExtensions')}>{extensions.slice(0,room.extensions).map(row=><button key={row.id} type="button" className="tab-foot-icon" title={row.title} aria-label={row.title} aria-disabled={row.enabled?undefined:true}
   onClick={event=>run(event,row.id,'click')} onContextMenu={event=>run(event,row.id,'contextmenu')}><img src={iconAddress(row.id,engine.partition,engine.page)} alt="" width={18} height={18} draggable={false}/></button>)}</div>,
 ].filter(Boolean);
 return <div className="tab-foot">{kinds}<button type="button" className="menu-row tab-foot-new" onClick={newTab}><Plus size={16}/><span>{t('browsermenu.newTab')}</span>{shortcut&&<kbd>{shortcut}</kbd>}</button></div>;
}
