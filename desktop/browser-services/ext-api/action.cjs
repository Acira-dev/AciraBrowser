'use strict';
// chrome.action (work package P8). Main side: the toolbar button's state (the engine's action map, so <browser-action-list>, the icon route
// and the popup keep working), imageData icons, enable/disable, per-tab values that reset when the tab navigates, the pin state, openPopup, and
// the button's right-click menu in Acira's design (the extension's own "action" menu items first). Renderer side: action-renderer.cjs.
const {parseColor,toCss}=require('./action/color.cjs');
const {normalizeIcon}=require('./action/icon.cjs');
const bridge=require('./surfaces/bridge.cjs');
const activeTab=require('./surfaces/active-tab.cjs');
const ownPage=require('./surfaces/own-page.cjs');

const DEFAULT_BACKGROUND=[0,0,0,0],DEFAULT_TEXT=[255,255,255,255];
const FIELDS=['title','text','color','colorValue','textColor','textColorValue','enabled'];   // what a tab's own entry may hold on top of the global value
const MAX_TAB_ENTRIES=5000;
const NO_POPUP='Failed to show popup either because there is an existing popup or another error occurred.';

const tabIdOf=value=>(Number.isInteger(value)&&value>=0?value:undefined);
const manifestAction=extension=>{const manifest=require('../extension-locale.cjs').localizedManifest(extension);return manifest?.action||manifest?.browser_action||{};};   // __MSG_ titles in the interface language

/** The toolbar button's title in the interface language (14.9). The engine gives an action its manifest's default_title, filled in with its own fixed English, as its global title; a title the extension
 *  set itself (chrome.action.setTitle, `setValue`: what Acira last saw it set for all tabs) is the extension's and stays. Only a title that IS the engine's default is replaced by the same
 *  default in the chosen language (browser-services/extension-locale.cjs); with the engine's own language (English) the two are one. */
function localizeTitle(title,setValue,extension){
 if(typeof title!=='string'||setValue===title||!extension)return title;
 try{
  const named=manifest=>{const action=manifest?.action||manifest?.browser_action;return (typeof action?.default_title==='string'&&action.default_title)||(typeof manifest?.name==='string'?manifest.name:undefined);};
  const engine=named(extension.manifest),local=named(require('../extension-locale.cjs').localizedManifest(extension));
  return engine===title&&typeof local==='string'&&local?local:title;
 }catch{return title;}
}

/** The state the toolbar needs, with a tab's own values laid over the global ones (the engine's component lets global values win). */
function reshapeState(state,tabIds=[]){
 if(!state||!Array.isArray(state.actions))return state;
 return {...state,actions:state.actions.map(action=>{
  const own=action.tabs||{},global={};
  for(const name of FIELDS)if(action[name]!==undefined)global[name]=action[name];
  let stamp=action.iconModified||0;
  for(const entry of Object.values(own))if(entry&&entry.iconModified>stamp)stamp=entry.iconModified;
  const tabs={};
  for(const id of new Set([...tabIds.map(String),...Object.keys(own)])){
   const entry={...global};
   for(const [name,value] of Object.entries(own[id]||{}))if(value!==undefined)entry[name]=value;
   tabs[id]=entry;
  }
  const rest={...action};
  for(const name of FIELDS)delete rest[name];
  return {...rest,...(stamp?{iconModified:stamp}:{}),tabs};
 })};
}

module.exports={
 namespaces:['action'],
 reshapeState,
 localizeTitle,
 install(api){
  const engine=()=>api.runtime?.api?.browserAction||null;
  const actionOf=id=>{const e=engine();if(!e)throw new Error('The extension toolbar is not available.');return e.getAction(id);};
  let stamp=0;
  const setForAll=new Map();   // extension id -> the title it set for all tabs itself (the rest are the engine's default)
  const refresh=()=>engine()?.onUpdate?.();
  /** Writes values for one tab (tabId) or for the extension (no tabId). */
  function put(id,tabId,patch){
   const action=actionOf(id);
   if(tabId===undefined)Object.assign(action,patch);
   else{
    if(!action.tabs[tabId]&&Object.keys(action.tabs).length>=MAX_TAB_ENTRIES)delete action.tabs[Object.keys(action.tabs)[0]];
    action.tabs[tabId]=Object.assign(action.tabs[tabId]||{},patch);
   }
   refresh();
  }
  /** A value as the tab sees it: its own, else the global one. */
  const read=(id,tabId,name)=>{const action=actionOf(id),own=tabId===undefined?undefined:action.tabs[tabId]?.[name];return own!==undefined?own:action[name];};
  const detailsOf=value=>(value&&typeof value==='object'?value:{});
  /** The tab an extension names is the id chrome.tabs gave it, which stays the same for the tab's life; the toolbar and the engine know the tab by its page's id, and
   *  that is another number once the tab was asleep (it has a number of its own, 2000000002) or has moved to a new page. A badge set for the extension's id never
   *  showed (Bitwarden's per-tab count and unlocked icon fell back to the lock). The tab's values are kept under its page's id; ids the tabs package does not know stay as given. */
  const tabKey=(event,value)=>{
   const id=tabIdOf(value);
   if(id===undefined)return undefined;
   try{
    const ask=api.handler('acira.tabs.pageId'),page=ask?ask({type:'service-worker',sender:null,extension:event.extension},id):null;
    if(Number.isInteger(page)&&page>=0)return page;
   }catch{/* the tabs package is not there: the id as given */}
   return id;
  };
  const colorOf=value=>{const color=parseColor(value);if(!color)throw new Error('The color specification could not be parsed.');return color;};

  const members={
   setTitle:(event,details)=>{const title=String(detailsOf(details).title??''),tab=tabKey(event,detailsOf(details).tabId);put(event.extension.id,tab,{title});if(tab===undefined)setForAll.set(event.extension.id,title);},
   getTitle:(event,details)=>{const id=event.extension.id,tab=tabKey(event,detailsOf(details).tabId),own=tab===undefined?undefined:actionOf(id).tabs[tab]?.title;return String(own!==undefined?own:localizeTitle(read(id,undefined,'title'),setForAll.get(id),event.extension)??manifestAction(event.extension).default_title??'');},
   setPopup:(event,details)=>{put(event.extension.id,tabKey(event,detailsOf(details).tabId),{popup:String(detailsOf(details).popup??'')});},
   getPopup:(event,details)=>{const url=engine()?.getPopupUrl?.(event.extension.id,tabKey(event,detailsOf(details).tabId));return url||'';},
   setBadgeText:(event,details)=>{put(event.extension.id,tabKey(event,detailsOf(details).tabId),{text:String(detailsOf(details).text??'')});},
   getBadgeText:(event,details)=>String(read(event.extension.id,tabKey(event,detailsOf(details).tabId),'text')??''),
   setBadgeBackgroundColor:(event,details)=>{const color=colorOf(detailsOf(details).color);put(event.extension.id,tabKey(event,detailsOf(details).tabId),{color:toCss(color),colorValue:color});},
   getBadgeBackgroundColor:(event,details)=>[...(read(event.extension.id,tabKey(event,detailsOf(details).tabId),'colorValue')||DEFAULT_BACKGROUND)],
   setBadgeTextColor:(event,details)=>{const color=colorOf(detailsOf(details).color);put(event.extension.id,tabKey(event,detailsOf(details).tabId),{textColor:toCss(color),textColorValue:color});},
   getBadgeTextColor:(event,details)=>[...(read(event.extension.id,tabKey(event,detailsOf(details).tabId),'textColorValue')||DEFAULT_TEXT)],
   setIcon:(event,details)=>{
    const icon=normalizeIcon(detailsOf(details),{extension:event.extension});
    put(event.extension.id,tabKey(event,detailsOf(details).tabId),{icon,iconModified:++stamp+Date.now()*1000});
   },
   enable:(event,tabId)=>{put(event.extension.id,tabKey(event,tabId),{enabled:true});},
   disable:(event,tabId)=>{put(event.extension.id,tabKey(event,tabId),{enabled:false});},
   isEnabled:(event,tabId)=>read(event.extension.id,tabKey(event,tabId),'enabled')!==false,
   getUserSettings:event=>({isOnToolbar:bridge.pinned(api.storeKey,event.extension.id)??true}),
   openPopup:(event,options)=>openPopup(event.extension,options)
  };
  for(const [name,impl] of Object.entries(members)){
   api.handle(`action.${name}`,impl);
   // Manifest V2 extensions (chrome.browserAction) share the same state; their calls reach the same code.
   if(name!=='isEnabled'&&name!=='setBadgeTextColor'&&name!=='getBadgeTextColor')api.wrap(`browserAction.${name}`,()=>impl);
  }

  /** The tabs the engine tracks (Acira's web pages), for per-tab entries in the toolbar's state. */
  const knownTabIds=()=>{try{return [...(api.store()?.tabs||[])].filter(wc=>!wc.isDestroyed?.()).map(wc=>wc.id);}catch{return [];}};
  /** The state the toolbar draws from: each action's global title in the interface language unless the extension set it (see localizeTitle). */
  const titled=state=>{
   if(!state||!Array.isArray(state.actions))return state;
   return {...state,actions:state.actions.map(action=>{
    try{const title=localizeTitle(action.title,setForAll.get(action.id),api.getExtension(action.id));return title===action.title?action:{...action,title};}catch{return action;}
   })};
  };
  api.wrap('browserAction.getState',original=>(event,...args)=>reshapeState(titled(original?original(event,...args):{actions:[]}),knownTabIds()));

  const enabledFor=(id,tabId)=>{try{return read(id,tabIdOf(tabId),'enabled')!==false;}catch{return true;}};

  // The toolbar button was clicked or right-clicked.
  api.wrap('browserAction.activate',original=>(event,details)=>{
   if(details&&typeof details==='object'&&typeof details.extensionId==='string'){
    if(details.eventType==='click'&&!enabledFor(details.extensionId,details.tabId))return undefined;
    // The click is the person using the extension on this tab: activeTab (Chrome grants it the same way).
    if(details.eventType==='click'){
     try{
      const wc=api.store()?.getTabById?.(details.tabId),extension=api.getExtension(details.extensionId);
      if(wc&&!wc.isDestroyed?.()){
       if(ownPage.pageInFront(api,extension,wc)===false){
        // Another tab is in front: one of Acira's own pages (Settings, New tab), reached through this website tab behind it. As in Chrome on a chrome:// page, the popup opens and
        // anything else is told about that page; the website behind gets no grant and no onClicked.
        const front=ownPage.frontTab(api,extension);
        if(front&&!engine()?.getPopupUrl?.(details.extensionId,wc.id)){api.emit(details.extensionId,'browserAction.onClicked',front);return undefined;}
       }else activeTab.grant(api.session,details.extensionId,wc.id,wc.getURL());
      }else if(extension){
       // No website tab for the button to name: the interface sends -1 when only Acira's own pages (the New Tab page, Settings) are open, as the extensions menu's "Open" row does with the New Tab
       // page in front, and a tab that has closed since is the same. The engine then looks for the active tab, finds none and throws, so the button of an extension without a popup was dead
       // (a popup opens from installPopupFrames). Chrome tells the extension about its own New Tab page like any tab: onClicked with that page.
       const front=ownPage.frontOwnPage(api,extension);
       if(front&&!engine()?.getPopupUrl?.(details.extensionId,-1)){api.emit(details.extensionId,'browserAction.onClicked',front);return undefined;}
      }
     }catch{/* no tab */}
    }
    if(details.eventType==='contextmenu'&&showMenu(event,details))return undefined;
   }
   return original?original(event,details):undefined;
  });

  /** The right-click menu: the extension's own "action" items, then Options and Unpin, in Acira's menu (the browser UI shows it). */
  function showMenu(event,details){
   const extension=api.getExtension(details.extensionId);
   if(!extension||!details.anchorRect||typeof details.anchorRect!=='object')return false;
   const wc=(()=>{try{return api.store()?.getTabById?.(details.tabId)||null;}catch{return null;}})();
   const contextMenus=bridge.controller(api.session,'context-menus');
   const templates=contextMenus?.actionTemplates?.(extension.id,wc)||[];
   const manifest=extension.manifest||{},options=manifest.options_page||manifest.options_ui?.page;
   const rows=[...templates];
   if(rows.length)rows.push({type:'separator'});
   const profile=api.storeKey;
   rows.push({id:'ext-action:options',label:api.t('ext.menu.options'),enabled:typeof options==='string'&&options!=='',click:()=>{
    try{void Promise.resolve(api.store().createTab({url:new URL(String(options).replace(/^\/+/,''),`chrome-extension://${extension.id}/`).href,windowId:-2/* the current browser window: left out, the engine uses the last focused window, which may be an extension window (13.7, runtime.cjs) */})).catch(()=>{});}catch{/* no window */}
   }});
   rows.push({id:'ext-action:unpin',label:api.t('ext.menu.unpin'),enabled:true,click:()=>{bridge.hub.emit('unpin',{session:api.session,profileId:profile,extensionId:extension.id,handled:false});}});
   const request={session:api.session,sender:event?.sender||null,anchor:details.anchorRect,extension:{id:extension.id,name:extension.name},templates:rows,handled:false};
   bridge.hub.emit('menu',request);
   return request.handled;
  }

  /** action.openPopup: the browser UI opens the popup at the extension's own button; the engine's popup is the fallback. */
  function openPopup(extension,options){
   const store=api.store();
   if(!store)return Promise.reject(new Error(NO_POPUP));
   const popup=engine()?.getPopupUrl?.(extension.id,tabIdOf(store.getActiveTabOfCurrentWindow?.()?.id));
   if(!popup)return Promise.reject(new Error(NO_POPUP));
   return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{api.runtime.removeListener?.('browser-action-popup-created',created);reject(new Error(NO_POPUP));},2500);
    timer.unref?.();
    const created=popup=>{if(popup?.extensionId&&popup.extensionId!==extension.id)return;clearTimeout(timer);api.runtime.removeListener?.('browser-action-popup-created',created);resolve(undefined);};
    api.runtime.on?.('browser-action-popup-created',created);
    const request={session:api.session,extensionId:extension.id,windowId:options&&Number.isInteger(options.windowId)?options.windowId:undefined,handled:false};
    bridge.hub.emit('open-popup',request);
    if(!request.handled){
     try{engine().openPopup({extension},options||{});}catch(error){clearTimeout(timer);api.runtime.removeListener?.('browser-action-popup-created',created);reject(error);}
    }
   });
  }

  /** The shortcut of a command named _execute_action: the same as a click on the button (popup, or onClicked with the tab). */
  function invoke(extensionId,webContents){
   const tabId=webContents&&!webContents.isDestroyed?.()?webContents.id:tabIdOf(api.store()?.getActiveTabOfCurrentWindow?.()?.id);
   if(tabId===undefined||!api.getExtension(extensionId)||!enabledFor(extensionId,tabId))return false;
   const request={session:api.session,extensionId,tabId,handled:false};
   if(engine()?.getPopupUrl?.(extensionId,tabId))bridge.hub.emit('open-popup',request);
   if(request.handled)return true;
   const activate=api.handler('browserAction.activate');
   if(!activate)return false;
   try{activate({type:'frame',sender:null,extension:api.getExtension(extensionId)},{eventType:'click',extensionId,tabId,anchorRect:{x:900,y:0,width:64,height:64}});}catch{return false;}
   return true;
  }

  // A tab's own values end when it navigates to another page (Chromium: ExtensionActionAPI::ClearAllValuesForTab).
  const watched=new WeakSet();
  const watch=wc=>{
   if(!wc||watched.has(wc)||typeof wc.on!=='function')return;
   watched.add(wc);
   wc.on('did-navigate',()=>{
    const e=engine();if(!e)return;
    let changed=false;
    for(const action of e.actionMap?.values?.()||[])if(action.tabs&&action.tabs[wc.id]){delete action.tabs[wc.id];changed=true;}
    if(changed)refresh();
   });
  };
  const store=api.store();
  store?.on?.('tab-added',watch);
  for(const wc of store?.tabs||[])watch(wc);

  // The pin state changed in Acira (Settings, the extensions panel, the button's menu): action.onUserSettingsChanged.
  const onPinned=({profileId,extensionId,isOnToolbar})=>{if(profileId===api.storeKey)api.emit(extensionId,'action.onUserSettingsChanged',{isOnToolbar});};
  bridge.hub.on('pinned',onPinned);
  const release=bridge.register(api.session,'action',{reshapeState:state=>reshapeState(titled(state),knownTabIds()),enabledFor,invoke});

  return {
   forget(id){setForAll.delete(id);try{engine()?.removeActions?.(id);}catch{/* gone already */}},
   dispose(){bridge.hub.off('pinned',onPinned);release();}
  };
 }
};
