'use strict';
const {t}=require('./tx.cjs');
const {randomUUID}=require('node:crypto'),path=require('node:path');
const {createDeviceAccess,parseDevice}=require('./device-access.cjs');
const origin=value=>{try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)?u.origin:null;}catch{return null;}};
const allowed=new Set(['media','geolocation','geolocation-approximate','notifications','clipboard-read','clipboard-sanitized-write','midi','midiSysex','pointerLock','keyboardLock','idle-detection','speaker-selection','local-network','local-network-access','loopback-network','storage-access','top-level-storage-access']);
// What a person may allow for just this visit; the rest stay lasting decisions (a notification, or an embedded site's storage, is an ongoing relationship).
// Granted without asking, as in Chrome: a site's Copy button just works (Chromium lets a page write only while it has focus). Reads still ask.
// A Block the person saved earlier still holds.
const SILENT=new Set(['clipboard-sanitized-write']);
/* 15.1: an extension's own page (its pop-up, a tab, its frame in a page) is no website: it has no row in the list of sites, so it was refused everything here, and the Copy buttons of extensions that use
   navigator.clipboard did nothing (Dashlane, a member, 29 Dec). As in Chromium: an extension that is loaded in this session writes to the clipboard as a page does (the engine lets it only while it
   has the focus), and reads it only when its manifest asks for "clipboardRead". True, false, or undefined when this is not about an extension and the clipboard. */
function extensionClipboard(session,permission,from){
 if(permission!=='clipboard-sanitized-write'&&permission!=='clipboard-read')return undefined;
 let id;try{const u=new URL(from);if(u.protocol!=='chrome-extension:')return undefined;id=u.hostname;}catch{return undefined;}
 try{const extension=session.extensions.getExtension(id);if(!extension)return false;return permission==='clipboard-sanitized-write'||(extension.manifest?.permissions||[]).includes('clipboardRead');}catch{return false;}
}
const ONCE=new Set(['media-audio','media-video','geolocation','geolocation-approximate','clipboard-read','midi','midiSysex','pointerLock','keyboardLock','idle-detection','speaker-selection','local-network','local-network-access','loopback-network']);
function descriptors(permission,details){if(permission!=='media')return [permission];const types=details?.mediaTypes||[details?.mediaType];return [...new Set(types.filter(t=>['audio','video'].includes(t)))].map(t=>'media-'+t);}
const host=value=>{try{return new URL(value).host;}catch{return String(value);}};
// The rest read as full sentences too (R3-73): never "wants to use midiSysex".
const SENTENCES=[['midiSysex','permission.wants.midiSysex'],['midi','permission.wants.midi'],['pointerLock','permission.wants.pointerLock'],['keyboardLock','permission.wants.keyboardLock'],['idle-detection','permission.wants.idleDetection'],['speaker-selection','permission.wants.speakerSelection'],['local-network-access','permission.wants.localNetwork'],['local-network','permission.wants.localNetwork'],['loopback-network','permission.wants.loopback'],['storage-access','permission.wants.storageAccess'],['top-level-storage-access','permission.wants.topLevelStorage']];
// "example.com wants your location": what the site asks for, in plain words.
/* Beta 14 AK: the glyph on the site's icon in the prompt: what it asks for */
/* what else a site can ask for gets the same anatomy (its icon with a badge): the sample's glyph where it has one, a line icon drawn in its hand where it has none, and "info" for anything unnamed */
const BADGES=[['media-video','camera'],['media-audio','mic'],['geolocation','pin'],['geolocation-approximate','pin'],['notifications','bell'],['clipboard-read','clipboard'],['clipboard-sanitized-write','clipboard'],['midi','music'],['midiSysex','music'],['local-network-access','network'],['local-network','network'],['loopback-network','network'],['multiple-downloads','download'],['storage-access','cookie'],['top-level-storage-access','cookie']];
const badgeOf=names=>{const set=new Set(names);for(const [name,glyph] of BADGES)if(set.has(name))return glyph;return 'info';};
const wants=(names,host)=>{const set=new Set(names),cam=set.has('media-video'),mic=set.has('media-audio');if(cam||mic)return t(cam&&mic?'permission.wants.cameraMicrophone':cam?'permission.wants.camera':'permission.wants.microphone',{host});if(set.has('geolocation')||set.has('geolocation-approximate'))return t('permission.wants.location',{host});if(set.has('notifications'))return t('permission.wants.notifications',{host});if(set.has('clipboard-read'))return t('permission.wants.clipboardRead',{host});if(set.has('clipboard-sanitized-write'))return t('permission.wants.clipboardWrite',{host});for(const [name,id] of SENTENCES)if(set.has(name))return t(id,{host});const things=names.map(label).reduce((a,b)=>a===null?b:t('permission.and',{a,b}),null);return t('permission.wants.generic',{host,things});};
const LABELS={'multiple-downloads':'permission.label.multipleDownloads','media-audio':'permission.label.microphone','media-video':'permission.label.camera','clipboard-read':'permission.label.clipboardRead','clipboard-sanitized-write':'permission.label.clipboardWrite','local-network-access':'permission.label.localNetworkAccess','local-network':'permission.label.localNetwork','loopback-network':'permission.label.loopback','storage-access':'permission.label.storageAccess','top-level-storage-access':'permission.label.topLevelStorage'};
const label=permission=>LABELS[permission]?t(LABELS[permission]):parseDevice(permission)?t('permission.label.device',{name:parseDevice(permission).name}):/^external-app:/.test(permission)?t('permission.label.externalApp',{scheme:permission.slice(13)}):permission;
function createPermissions({database,dialog,getWindow,quiet=()=>false,isPrivate=()=>false,ownsContents=()=>true,allowFullscreen=()=>false,pickDisplay,onCapture=()=>{},onDisplayAllowed=()=>{},takeArmed=()=>null,isArmed=()=>false,setTimer=setTimeout,getFrameOwner=frame=>require('electron').webContents.fromFrame(frame),thirdPartyCookies=()=>'block',devicePrompt,deviceParts={}}){
 const temporary=new Map(),pending=new Map(),sessions=new WeakMap(),onceGrants=new Map(),onceByContents=new WeakMap();
 const key=(p,r,e,n)=>[p,r,e,n].join('|');
 function context(wc,details,requesting){if(!wc||wc.isDestroyed()||!ownsContents(wc))return null;const embedder=origin(wc.getURL()),requester=origin(requesting||details?.requestingUrl||details?.securityOrigin||(details?.isMainFrame!==false?wc.getURL():null));if(!embedder||!requester)return null;let frames=[];if(details?.isMainFrame===false){frames=(wc.mainFrame?.framesInSubtree||[]).filter(frame=>frame!==wc.mainFrame&&!frame.isDestroyed()&&origin(frame.url)===requester);if(!frames.length)return null;}return {embedder,requester,url:wc.getURL(),frames};}

 /* 14.9: document.requestStorageAccess() (permission 'storage-access'). Chromium grants it without a prompt for a frame on the page's own site and while third-party cookies are allowed
    (chrome/browser/storage_access_api/storage_access_grant_permission_context.cc); Electron has neither rule, so Acira asked every time. Worse, while third-party cookies are blocked the engine gives an
    embedded frame nothing when Acira answers yes (the page's promise resolves, document.hasStorageAccess() stays false, no cookies arrive: tests/storage-access-real.test.cjs), so the question was one whose
    Allow did nothing. Now, after a saved answer (which always wins): third-party cookies allowed in Settings -> granted; the frame is on the same site as the page -> granted; anything else -> refused with no
    prompt. Nothing is saved in these cases. Whoever needs an embedded sign-in has the place: Settings > Privacy > Third-party cookies > Allow. */
 const siteKey=value=>{try{const {siteOfUrl}=require('./script-rules.cjs'),u=new URL(String(value)),site=siteOfUrl(value);return site?u.protocol+'//'+site:null;}catch{return null;}};
 function storageAccessVerdict(c){
  try{
   if(thirdPartyCookies()==='allow')return 'allow';
   const embedderSite=siteKey(c.embedder);
   if(embedderSite&&embedderSite===siteKey(c.requester))return 'allow';
  }catch{/* an unreadable answer is a no */}
  return 'deny';
 }
 const decision=(p,c,n)=>onceGrants.get(key(p,c.requester,c.embedder,n))||temporary.get(key(p,c.requester,c.embedder,n))||(!isPrivate(p)&&database.permission(p,c.requester,c.embedder,n));
 const fresh=(wc,c)=>!wc.isDestroyed()&&ownsContents(wc)&&wc.getURL()===c.url&&(!c.frames.length||c.frames.some(frame=>!frame.isDestroyed()&&origin(frame.url)===c.requester));
  /** Persist (or, in a private window, keep for the session) an answer for one site and permission. */
  function remember(profile,c,name,value){const token=key(profile,c.requester,c.embedder,name);if(isPrivate(profile))temporary.set(token,value);else database.setPermission(profile,c.requester,c.embedder,name,value);}
  /** "Allow this time": a yes that lives only as long as this page does (it ends when the page goes to another site, reloads or closes) and is never written anywhere. */
  function grantOnce(wc,profile,c,name){
   const token=key(profile,c.requester,c.embedder,name);onceGrants.set(token,'allow');
   let held=onceByContents.get(wc);
   if(!held){
    held=new Set();onceByContents.set(wc,held);
    const drop=()=>{for(const item of held)onceGrants.delete(item);held.clear();};
    try{wc.once?.('destroyed',drop);}catch{/* A page that can't be watched keeps the grant until the app closes. */}
    try{wc.on?.('did-start-navigation',(event,_url,inPlace,isMainFrame)=>{const main=event?.isMainFrame??isMainFrame,same=event?.isSameDocument??inPlace;if(main&&!same)drop();});}catch{/* Same. */}
   }
   held.add(token);
  }
  /* 15.1, web HID: who may ask for a device, the card, the grant and taking it back (browser-services/device-access.cjs). Its grants are rows of this same list. */
  const devices=createDeviceAccess({t,origin,host,context,fresh,getFrameOwner,quiet,isPrivate,rows:profile=>list(profile),prompt:devicePrompt,
   put:(profile,c,name,lasting)=>{if(lasting)remember(profile,c,name,'allow');else temporary.set(key(profile,c.requester,c.embedder,name),'allow');},
   drop:(profile,row)=>{temporary.delete(key(profile,row.requester,row.embedder,row.permission));if(!isPrivate(profile))database.setPermission(profile,row.requester,row.embedder,row.permission,'ask');},...deviceParts});
  const asking=new Map();
  /** Ask once per site about something that is not a browser API (for example several downloads at a time). Concurrent callers share one prompt. */
  async function ask(profile,wc,name,{message,detail}){const c=context(wc,null);if(!c)return false;const saved=decision(profile,c,name);if(saved==='block')return false;if(saved==='allow')return true;const fingerprint=key(profile,c.requester,c.embedder,name);if(asking.has(fingerprint))return asking.get(fingerprint);const run=(async()=>{try{const result=await dialog.showMessageBox(getWindow(wc),{type:'question',popover:true,title:t('permission.title'),message:`${host(c.requester)} ${message}`,detail:detail||t('permission.remembered'),buttons:[t('permission.block'),t('permission.allow')],defaultId:0,cancelId:0,site:{host:host(c.requester),contents:wc,manage:true,badge:badgeOf([name]),quiet:isPrivate(profile)?t('sitePrompt.privateNote'):detail?'':t('permission.note'),private:isPrivate(profile),detail:detail||'',stale:()=>!fresh(wc,c)}});if(!fresh(wc,c))return false;const yes=result.response===1;if(!result.dismissed)remember(profile,c,name,yes?'allow':'block');return yes;}catch{return false;}finally{asking.delete(fingerprint);}})();asking.set(fingerprint,run);return run;}
  // What a page is told when it merely looks ("may I?") without asking: granted, denied, or prompt (nobody has answered). The yes/no check below makes Chromium report an unanswered question as "denied", so sites that look first would never ask; browser-services/permission-state-preload.cjs corrects the page's view with this.
  const queryable={notifications:['notifications'],geolocation:['geolocation'],camera:['media-video'],microphone:['media-audio'],midi:['midi'],'clipboard-read':['clipboard-read'],'idle-detection':['idle-detection']};
  function stateFor(wc,frame,name){try{const profile=sessions.get(wc?.session),names=queryable[name];if(!profile||!names||!frame)return 'denied';const c=context(wc,{isMainFrame:frame===wc.mainFrame,requestingUrl:frame.url});if(!c)return 'denied';const saved=names.map(n=>decision(profile,c,n));if(saved.includes('block'))return 'denied';return saved.every(v=>v==='allow')?'granted':'prompt';}catch{return 'denied';}}
  /* 14.3: a SERVICE WORKER's notification (site-notification-worker-preload.cjs) has no frame: its site is the worker's own origin, asking for itself (the same
     decision a top-level page of that origin gets). */
  function originState(session,url,name){try{const profile=sessions.get(session),names=queryable[name],o=origin(url);if(!profile||!names||!o)return 'denied';const c={requester:o,embedder:o};const saved=names.map(n=>decision(profile,c,n));if(saved.includes('block'))return 'denied';return saved.every(v=>v==='allow')?'granted':'prompt';}catch{return 'denied';}}
  function attach(session,profile){if(sessions.has(session)){if(sessions.get(session)!==profile)throw new Error('Permission session belongs to another profile.');return;}sessions.set(session,profile);if(typeof session.registerPreloadScript==='function')try{session.registerPreloadScript({type:'frame',filePath:path.join(__dirname,'permission-state-preload.cjs')});}catch{/* Pages then see the engine's plain answers. */}if(typeof session.registerPreloadScript==='function')try{session.registerPreloadScript({type:'frame',filePath:path.join(__dirname,'js-dialog-preload.cjs')});}catch{/* Pages then use the system's dialogs. */}
  /* 13.8: the capture tracker (capture-tracker-preload.cjs) reports a frame's live camera, microphone and screen captures, so the pill clears the moment a page stops them (desktop/capture-indicator.cjs). */if(typeof session.registerPreloadScript==='function')try{session.registerPreloadScript({type:'frame',filePath:path.join(__dirname,'capture-tracker-preload.cjs')});}catch{/* The grant and the outside check then drive the pill, as before. */}
  /* R3-38: a secured workspace's page never gets Chromium's own notification (its title and body would reach Windows); secured-notification-preload.cjs shows a neutral one through main instead. */const quietNotifications=String(profile).startsWith('private-secured-');
  session.setPermissionCheckHandler((wc,permission,requestingOrigin,details)=>{if(quietNotifications&&permission==='notifications')return false;/* WP-A: a tab an agent run owns is granted nothing while a quarantine trial holds it (agent/quarantine-trial.cjs `gate.permission`; asking is recorded in the request handler below) */try{if(globalThis[Symbol.for('acira.agent-egress-gate-v1')]?.permission?.(wc,permission,details,{check:true})?.deny)return false;}catch{}if(permission==='fullscreen')return Boolean(wc&&ownsContents(wc)&&allowFullscreen(wc));const own=extensionClipboard(session,permission,requestingOrigin||details?.requestingUrl);if(own!==undefined)return own;const c=context(wc,details,requestingOrigin),names=descriptors(permission,details);/* not a grant: only whether the page may open the device card */if(permission==='hid')return devices.mayAsk(session,wc,c);return Boolean(c&&allowed.has(permission)&&names.length&&names.every(n=>{const saved=decision(profile,c,n);return saved==='allow'||SILENT.has(n)&&saved!=='block';}));});
  session.setPermissionRequestHandler(async(wc,permission,callback,details)=>{
   let called=false;const reply=value=>{if(!called){called=true;callback(value);if(value===true&&permission==='media')onCapture(wc,descriptors(permission,details));}};
   /* WP-A: denied and recorded while a quarantine trial holds an agent tab (no prompt, no grant; agent/quarantine-trial.cjs `gate.permission`) */try{if(globalThis[Symbol.for('acira.agent-egress-gate-v1')]?.permission?.(wc,permission,details)?.deny){reply(false);return;}}catch{}
   if(permission==='fullscreen'){reply(Boolean(wc&&ownsContents(wc)&&allowFullscreen(wc)));return;}
   // Beta 14 U: a page loaded ahead, which nobody has looked at, never asks: it is told no (nothing is saved, so it can ask again once the person is there).
   if(wc&&quiet(wc)){reply(false);return;}
   const own=extensionClipboard(session,permission,details?.requestingUrl||details?.securityOrigin);if(own!==undefined){reply(own);return;}
   const c=context(wc,details),names=descriptors(permission,details);
   // getDisplayMedia arrives as a media request with no camera or microphone; the native picker the person answers is the consent.
   if(permission==='display-capture'||permission==='media'&&Array.isArray(details?.mediaTypes)&&details.mediaTypes.length===0&&!details.mediaType){reply(Boolean(c)||Boolean(wc&&!wc.isDestroyed()&&isArmed(wc)));/* 13.8: a website's share request goes on to a picker; on macOS 15+ that is the system's own (useSystemPicker), which never calls Acira's handler below, so this is the browser's only word that the page may share a screen: the capture indicator then shows the share once the page has its stream. */if(c)try{onDisplayAllowed(wc);}catch{/* the indicator's own problem */}return;}
   // (An extension page armed with a capture stream id, media-capture.cjs, asks the same way: its toolbar click or share-picker answer was the consent.)
   if(!c||!allowed.has(permission)||!names.length){reply(false);return;}
   const saved=names.map(n=>decision(profile,c,n));if(saved.includes('block')){reply(false);return;}if(saved.every((v,i)=>v==='allow'||SILENT.has(names[i]))){reply(true);return;}
   if(names.length===1&&names[0]==='storage-access'){reply(storageAccessVerdict(c)==='allow');return;}
   const fingerprint=key(profile,c.requester,c.embedder,names.join(',')),id=randomUUID();if([...pending.values()].includes(fingerprint)){reply(false);return;}pending.set(id,fingerprint);
   try{const requested=names.filter((_,i)=>saved[i]!=='allow');const buttons=[t('permission.block'),t('permission.allow')];if(requested.every(name=>ONCE.has(name)))buttons.push(t('permission.allowOnce'));const result=await dialog.showMessageBox(getWindow(wc),{type:'question',popover:true,title:t('permission.title'),message:wants(requested,host(c.requester)),detail:(c.requester===c.embedder?'':t('permission.embedded',{host:host(c.embedder)})+'\n')+t('permission.remembered'),buttons,defaultId:0,cancelId:0,site:{host:host(c.requester),contents:wc,manage:true,badge:badgeOf(requested),quiet:isPrivate(profile)?t('sitePrompt.privateNote'):c.requester===c.embedder?t('permission.note'):'',private:isPrivate(profile),detail:c.requester===c.embedder?'':t('permission.embedded',{host:host(c.embedder)}),stale:()=>!fresh(wc,c)}});if(!fresh(wc,c)){reply(false);return;}const yes=result.response===1||result.response===2,onlyNow=result.response===2&&!result.dismissed;
    for(const name of requested){if(onlyNow)grantOnce(wc,profile,c,name);else if(result.dismissed){if(yes)continue;}else remember(profile,c,name,yes?'allow':'block');}
    reply(yes);
   }catch{reply(false);}finally{pending.delete(id);}
  });
  /* Web HID only: one device the person picked. WebUSB and Web Serial stay refused. */
  session.setDevicePermissionHandler(details=>{try{return devices.allows(session,profile,details);}catch{return false;}});devices.attach(session,profile);
  session.setDisplayMediaRequestHandler(async(request,callback)=>{let called=false;const reply=value=>{if(!called){called=true;callback(value);}};try{const frame=request.frame,wc=frame&&getFrameOwner(frame);/* R101 W-GAPS-A: a tab an agent run holds never opens the screen-share picker (the person might answer it thinking it is Acira's question); recorded by the gate */try{if(wc&&globalThis[Symbol.for('acira.agent-egress-gate-v1')]?.permission?.(wc,'display-capture',{requestingUrl:frame&&frame.url})?.deny){reply({});return;}}catch{}if(wc&&!wc.isDestroyed()&&frame&&!frame.isDestroyed()&&frame.frameTreeNodeId===wc.mainFrame?.frameTreeNodeId&&isArmed(wc)){reply(takeArmed(wc,request)||{});return;}if(!pickDisplay||!frame||frame.isDestroyed()||!origin(frame.url)||!wc||!ownsContents(wc)){reply({});return;}const url=frame.url,selected=await pickDisplay(request);if(frame.isDestroyed()||frame.url!==url||!ownsContents(wc)){reply({});return;}if(selected&&Object.keys(selected).length)onCapture(wc,['display']);reply(selected||{});}catch{reply({});}},{useSystemPicker:true});
 }
 function reset(profile,requester,embedder,permission,{closing=false}={}){if(!origin(requester)||!origin(embedder)||typeof permission!=='string')throw new Error('Invalid permission scope.');if(parseDevice(permission)){void devices.takenBack(profile,[{requester,embedder,permission}],closing);return {reset:true,reloadRequired:false};}for(const name of permission==='media'?['media','media-audio','media-video']:[permission]){temporary.delete(key(profile,requester,embedder,name));onceGrants.delete(key(profile,requester,embedder,name));if(!isPrivate(profile))database.setPermission(profile,requester,embedder,name,'ask');}return {reset:true,reloadRequired:true};}
 function list(profile,site){const persisted=isPrivate(profile)?[]:database.permissions(profile),temp=[];for(const [token,decision]of temporary){const [profileId,requester,embedder,permission]=token.split('|');if(profileId===profile)temp.push({requester,embedder,permission,decision,temporary:true});}return [...persisted,...temp].filter(row=>!site||row.requester===site||row.embedder===site).map(row=>({...row,label:label(row.permission)}));}
 function clear(profile,site){void devices.takeBack(profile,site);clearRows(profile,site);}
 function clearRows(profile,site){for(const map of [temporary,onceGrants])for(const token of [...map.keys()]){const [id,requester,embedder]=token.split('|');if(id===profile&&(!site||requester===site||embedder===site))map.delete(token);}if(!isPrivate(profile))database.clearPermissions(profile,site);}
  /** Beta 14 AK: "Always for this site" on the Open an app? prompt: one saved yes per site and link type, kept with every other permission (listed and reset in Settings > Privacy > Site permissions). */
 const externalName=scheme=>'external-app:'+String(scheme).slice(0,40);
 function externalAppAllowed(wc,scheme){try{const profile=sessions.get(wc?.session),c=context(wc,null);return Boolean(profile&&c&&decision(profile,c,externalName(scheme))==='allow');}catch{return false;}}
 function rememberExternalApp(wc,scheme){try{const profile=sessions.get(wc?.session),c=context(wc,null);if(profile&&c)remember(profile,c,externalName(scheme),'allow');}catch{/* nothing to remember for a page that is gone */}}
 return {attach,ask,reset,list,clear,stateFor,storageAccessVerdict,originState,externalAppAllowed,rememberExternalApp,clearDevices:(profile,site)=>devices.takeBack(profile,site),agentTookDevices:wc=>devices.agentTook(wc),clearPrivate:profile=>{devices.closed(profile);clearRows(profile);}};
}
module.exports={createPermissions,descriptors};
