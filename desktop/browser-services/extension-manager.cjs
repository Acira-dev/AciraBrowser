'use strict';
const {t}=require('./tx.cjs');
/** "Allow access to file URLs" (Chromium's file-access pref, extension-file-access.cjs). */
const fileAccess=require('./extension-file-access.cjs');
/** REVIEW H43 (extensions follow Chromium): every permission Acira's engine knows that Chrome warns about, in Chrome's own words (its permissions list,
 *  developer.chrome.com/docs/extensions/reference/permissions-list); several share one of Chrome's lines. */
const PERMISSION_IDS={tabs:'ext.perm.tabs',webNavigation:'ext.perm.tabs',declarativeNetRequestFeedback:'ext.perm.tabs',history:'ext.perm.history',bookmarks:'ext.perm.bookmarks',
 downloads:'ext.perm.downloads','downloads.open':'ext.perm.downloads','downloads.shelf':'ext.perm.downloads','downloads.ui':'ext.perm.downloads',notifications:'ext.perm.notifications',
 clipboardWrite:'ext.perm.clipboardWrite',clipboardRead:'ext.perm.clipboardRead','<all_urls>':'ext.perm.allUrls',proxy:'ext.perm.allUrls',tabCapture:'ext.perm.allUrls',pageCapture:'ext.perm.allUrls',
 webAuthenticationProxy:'ext.perm.allUrls',debugger:'ext.perm.debugger',declarativeNetRequest:'ext.perm.declarativeNetRequest',privacy:'ext.perm.privacy',management:'ext.perm.management',
 'accessibilityFeatures.read':'ext.perm.accessibilityRead','accessibilityFeatures.modify':'ext.perm.accessibilityModify',contentSettings:'ext.perm.contentSettings',desktopCapture:'ext.perm.desktopCapture',
 favicon:'ext.perm.favicon',geolocation:'ext.perm.geolocation','identity.email':'ext.perm.identityEmail',nativeMessaging:'ext.perm.nativeMessaging',plugin:'ext.perm.plugin',readingList:'ext.perm.readingList',
 'system.storage':'ext.perm.system',tabGroups:'ext.perm.tabGroups',topSites:'ext.perm.topSites',ttsEngine:'ext.perm.ttsEngine'};
/** The permissions Chrome shows no warning for (its permissions list): nothing a person would notice. `sessions` speaks only with tabs or history (accessText). */
const SILENT_PERMISSIONS=new Set(['runtime','activeTab','storage','cookies','scripting','webRequest','webRequestBlocking','webRequestAuthProvider','contextMenus','alarms','identity','sidePanel','idle','offscreen',
 'background','browsingData','declarativeContent','declarativeNetRequestWithHostAccess','devtools','fontSettings','gcm','power','printerProvider','search','sessions','system.cpu','system.display','system.memory',
 'tts','unlimitedStorage','userScripts']);
/** Every profile's session has one `extensions` emitter, and each extension package (the engine's own, runtime, commands, context menus,
 * notifications, web request, declarativeNetRequest, settings, offscreen / side panel ...) listens to it once, at start: 15 listeners
 * for `extension-unloaded` today, the same after any number of installs, removals, reloads, turn-offs, windows and profiles (counted in
 * the running app). Node warns from 11 on ("possible EventEmitter memory leak", printed at every launch), so the limit is raised here,
 * once, to twice the steady count: a real leak, a listener added per extension or per window, still warns. */
const EXTENSION_EVENT_LISTENERS=30;
/** What an extension asks for, as lines a person reads (the install review, the permissions.request prompt, "What it can access"): the websites first, in one
 * line ("every website", one site, or the sites named), then each permission in words. File addresses are left out: extensions get no file access here,
 * and the review says so. Permissions the engine doesn't know share one line. */
const ALL_SITES=new Set(['<all_urls>','*://*/*','http://*/*','https://*/*']),SHOWN_SITES=5;
function accessText(t,{permissions:asked=[],origins=[]}={}){
 const lines=[],seen=new Set(),add=line=>{if(!seen.has(line)){seen.add(line);lines.push(line);}},sites=new Set();let everySite=false;
 for(const origin of strings(origins)){
  if(ALL_SITES.has(origin)){everySite=true;continue;}
  const m=/^([^:]+):\/\/(\*\.)?([^/]*)/.exec(origin);if(m&&m[1].toLowerCase()==='file')continue;
  const host=m&&m[3]&&m[3]!=='*'?m[3].toLowerCase():'';if(host)sites.add(host);else everySite=true;
 }
 // Chrome's order and rules: the websites first (every website, one, two, three by name, else "a number of websites"); a permission that reaches every website says so in that line;
 // "Read your browsing history" goes when every website is already in it; sessions with tabs reads history on every signed-in device
 const names=new Set(strings(asked)),allData=everySite||[...names].some(name=>PERMISSION_IDS[name]==='ext.perm.allUrls'||name==='debugger'),named=[...sites];
 if(allData)add(t('ext.perm.allUrls'));
 else if(named.length===1)add(t('ext.perm.site',{site:named[0]}));
 else if(named.length===2)add(t('ext.perm.sites2',{a:named[0],b:named[1]}));
 else if(named.length===3)add(t('ext.perm.sites3',{a:named[0],b:named[1],c:named[2]}));
 else if(named.length)add(t('ext.perm.sites'));
 let other=false;
 for(const name of names){
  if(SILENT_PERMISSIONS.has(name))continue;
  const id=PERMISSION_IDS[name];if(!id){other=true;continue;}
  if(id==='ext.perm.allUrls')continue;
  if(id==='ext.perm.tabs'){if(allData)continue;if(names.has('sessions')&&!names.has('history')){add(t('ext.perm.sessionsTabs'));continue;}}
  add(t(id));
 }
 if(other)add(t('ext.perm.other'));
 return lines;
}
const accessLines=(t,request)=>accessText(t,request).map(line=>'• '+line);
/** REVIEW H43: the review's words, as Chrome's install prompt: its list under "It can:", and no list at all when nothing warns. The catalog's own sentence keeps its other lines
 *  (the profile, the files line); the header line before the list is Chrome's "It can:", and goes with the list. */
function reviewDetail(t,{profile,access,notes}){
 const MARK='\u0000',lines=t('ext.reviewDetail',{profile,access:MARK,notes:''}).split('\n'),at=lines.findIndex(line=>line.includes(MARK));
 if(at<1)return t('ext.reviewDetail',{profile,access,notes});
 if(access)lines.splice(at-1,2,t('ext.reviewCan'),lines[at].replace(MARK,access+notes));
 else{lines.splice(at-1,2,...(notes?[notes.replace(/^\n+/,'')]:[]));}
 return lines.join('\n').replace(/\n{3,}/g,'\n\n');
}
/** The same, from a manifest's merged list (permissions(), registry entries): host patterns and permission names apart. */
const isOrigin=item=>item==='<all_urls>'||item.includes('://');
const accessFor=list=>accessText(t,{permissions:strings(list).filter(item=>!isOrigin(item)),origins:strings(list).filter(isOrigin)});
const fs=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto'),{downloadStorePackage}=require('./extension-packages.cjs');
const {correctCurrentTab,currentTabCorrected}=require('./extension-tab-context.cjs');
const {observeOnce,releaseWindows}=require('./extension-store-events.cjs');
const {installedExtensionOrigins}=require('./extension-storage-origins.cjs'),compatibility=require('./extension-compat.cjs');
const registries=new Map(),runtimes=new WeakMap(),extraApis=new WeakMap();
/* session -> {profile, sourceProfileId}, until detachPrivate. One for the whole app (like the registries): every window has its own manager, and turning "Allow in private tabs" off in one window must reach the private sessions that other windows have open. */
const privateSessions=new Map();
/** The engine's router (electron-chrome-extensions 4.9.0) listens to the app's 'web-contents-created' for its session and has no way to stop:
 * what its constructor added is noted per session, so a removed profile's runtime can let go of it. */
const engineListeners=new WeakMap(),disposedRuntimes=new WeakSet();
const appCreatedListeners=()=>{try{return require('electron').app?.listeners?.('web-contents-created')||[];}catch{return [];}};
/** A removed profile (profile-lifecycle.cjs onRemoved): its extensions are unloaded (background pages and workers stop), and its runtime stops
 * its timers, its app-wide listeners (web-contents-created, power lock/unlock, display changes) and its engine's listeners on the windows the
 * profiles share. Created and removed profiles used to add one of each for good (MaxListenersExceededWarning from about ten). The runtime stays registered for the session so nothing builds another. */
function disposeProfileRuntime(session){
 if(!session||!runtimes.has(session)||disposedRuntimes.has(session))return false;disposedRuntimes.add(session);
 try{const api=session.extensions;for(const extension of api.getAllExtensions())try{api.removeExtension(extension.id);}catch{}}catch{}
 try{extraApis.get(session)?.dispose?.();}catch{}
 try{releaseWindows(runtimes.get(session));}catch{}
 try{const app=require('electron').app;for(const listener of engineListeners.get(session)||[])app.removeListener('web-contents-created',listener);}catch{}
 engineListeners.delete(session);return true;
}
const supportNote='Supported local and verified Chrome Web Store extensions. Chrome APIs remain a subset; compatibility errors are shown. Extensions run in private tabs and windows only if you allow them. Store extensions update by themselves (a new permission is never applied silently). No Chrome Sync.';
const strings=value=>Array.isArray(value)?value.filter(v=>typeof v==='string').slice(0,100).map(v=>v.slice(0,1024)):[];
const permissions=manifest=>[...new Set([...strings(manifest.permissions),...strings(manifest.host_permissions),...strings(manifest.content_scripts?.flatMap(script=>script.matches||[]))])].sort();
function describe(extension){const manifest=extension.manifest||{},access=permissions(manifest);return {id:String(extension.id),name:String(require('./extension-locale.cjs').nameNow(extension,extension.name||manifest.name||'Extension')||'Extension').slice(0,256),version:String(extension.version||manifest.version||'').slice(0,64),description:String(require('./extension-locale.cjs').nameNow(extension,manifest.description||'','description')||'').slice(0,2048),manifestVersion:manifest.manifest_version,permissions:access,optionalPermissions:strings(manifest.optional_permissions),access:accessFor(access),supportWarnings:access.includes('nativeMessaging')?[t('ext.note.nativeMessaging')]:[],hasAction:!!(manifest.action||manifest.browser_action),wantsUserScripts:strings(manifest.permissions).includes('userScripts'),wantsFileAccess:fileAccess.wantsFileAccess(manifest),overridesNewTab:typeof manifest.chrome_url_overrides?.newtab==='string',status:'loaded'};}
function validateExtensionRequest(input,profiles){if(!input||typeof input!=='object'||Array.isArray(input)||!['list','load','install','remove','enable','disable','reload','update','pin','userScripts','newTab','private','fileAccess'].includes(input.type))throw new Error('Invalid extension request');const allowed=['type','profileId',...(!['list','load'].includes(input.type)?['extensionId']:[]),...(input.type==='pin'?['pinned']:[]),...(input.type==='userScripts'||input.type==='newTab'||input.type==='private'||input.type==='fileAccess'?['allowed']:[])];if((input.type==='userScripts'||input.type==='newTab'||input.type==='private'||input.type==='fileAccess')&&typeof input.allowed!=='boolean')throw new Error(input.type==='newTab'?'Invalid New Tab choice':input.type==='private'?'Invalid private browsing choice':input.type==='fileAccess'?'Invalid file access choice':'Invalid user scripts choice');if(Object.keys(input).some(key=>!allowed.includes(key)))throw new Error('Unexpected extension request field');if(typeof input.profileId!=='string'||!profiles.some(p=>p.id===input.profileId))throw new Error('Unknown browsing profile');if(!['list','load'].includes(input.type)&&(typeof input.extensionId!=='string'||!/^[a-p]{32}$/.test(input.extensionId)))throw new Error('Invalid extension identity');if(input.type==='pin'&&typeof input.pinned!=='boolean')throw new Error('Invalid toolbar pin choice');return {...input};}
/** Notepad, Visual Studio and some scripts save UTF-8 with a byte-order mark; Chrome loads such a manifest.json and so must Acira. */
const withoutBom=text=>text.charCodeAt(0)===0xFEFF?text.slice(1):text;
function readManifest(folder){if(!path.isAbsolute(folder)||folder.startsWith('\\\\')||!fs.statSync(folder).isDirectory())throw new Error('Choose a local extension folder.');const filename=path.join(folder,'manifest.json');if(fs.statSync(filename).size>1024*1024)throw new Error('Extension manifest is too large.');const manifest=JSON.parse(withoutBom(fs.readFileSync(filename,'utf8')));if(!manifest||![2,3].includes(manifest.manifest_version)||typeof manifest.name!=='string'||typeof manifest.version!=='string')throw new Error('This folder does not contain a supported extension manifest.');return localize(folder,manifest);}
/** Store packages name themselves with __MSG_key__ placeholders; resolve them from the default locale for review text. */
function localize(folder,manifest){const messages=(()=>{try{const file=path.join(folder,'_locales',String(manifest.default_locale||'en').replace(/[^A-Za-z0-9_-]/g,''),'messages.json');return fs.statSync(file).size<2*1024*1024?JSON.parse(withoutBom(fs.readFileSync(file,'utf8'))):{};}catch{return {};}})(),resolve=value=>typeof value==='string'?value.replace(/^__MSG_([A-Za-z0-9_@]+)__$/,(whole,key)=>{const found=Object.entries(messages).find(([name])=>name.toLowerCase()===key.toLowerCase());return typeof found?.[1]?.message==='string'?found[1].message:whole;}):value;return {...manifest,name:resolve(manifest.name),description:resolve(manifest.description)};}

function loadRegistry(key){let registry=registries.get(key);if(!registry){registry={saved:[],errors:new Map(),busy:false,pendingData:[]};try{if(fs.statSync(key).size<2*1024*1024){const parsed=JSON.parse(fs.readFileSync(key,'utf8'));if(Array.isArray(parsed.entries))registry.saved=parsed.entries.filter(e=>e&&/^[a-p]{32}$/.test(e.id)&&typeof e.profileId==='string'&&typeof e.path==='string'&&path.isAbsolute(e.path)&&!e.path.startsWith('\\\\')).slice(0,100);if(Array.isArray(parsed.pendingData))registry.pendingData=parsed.pendingData.filter(e=>e&&/^[a-p]{32}$/.test(e.id)&&typeof e.profileId==='string').slice(0,100).map(e=>({id:e.id,profileId:e.profileId}));}}catch{}registries.set(key,registry);}return registry;}
/** True when a new private window or tab of this profile should get a session that can run extensions (some enabled extension of it is allowed in private). Reads the saved list only. */
function privateWantedFor(registryPath,profileId){try{return typeof profileId==='string'&&loadRegistry(path.resolve(registryPath)).saved.some(e=>e.profileId===profileId&&e.allowPrivate===true&&e.enabled!==false);}catch{return false;}}
/** 13.8: the automatic updater is one for the app; every window's manager asks, one owns it (see startAutoUpdate in the manager). */
const updaterShare={owner:null,applicants:new Set(),quitAt:0};
/** How long after a quit began, with windows still open, the updater takes it as called off and goes on. */
const QUIT_RESUME_MS=60000;
/** The app's quit events (Electron): before-quit (every quit), will-quit, and the app updater's own quit-and-install. null outside Electron (a unit test). */
function appLifecycle(){
  try{
    const electron=require('electron'),app=electron&&electron.app;
    if(!app||typeof app.on!=='function')return null;
    return {
      now:()=>Date.now(),
      windowsOpen:()=>{try{return electron.BrowserWindow.getAllWindows().some(window=>!window.isDestroyed());}catch{return false;}},
      onQuit(fn){const events=[[app,'before-quit'],[app,'will-quit']];try{if(electron.autoUpdater&&typeof electron.autoUpdater.on==='function')events.push([electron.autoUpdater,'before-quit-for-update']);}catch{/* no app updater */}for(const [emitter,name] of events)emitter.on(name,fn);return()=>{for(const [emitter,name] of events)try{emitter.removeListener(name,fn);}catch{/* gone */}};}
    };
  }catch{return null;}
}
const QUESTION_LIMIT_MS=5*60*1000;
/** 14.10 (G4): a profile's runtime is made once, by the manager of the first window that loads an extension into the session, and outlives that window. What it
 * shows on a window (a permission prompt's parent, the window a native host is told of, the extension APIs' window) is the window in front among the managers
 * still open, else its own window while it lives, else the newest one open: a prompt after the first window closed had no parent. */
const managerWindows=new Set();
const liveWindow=window=>{try{return window&&!(typeof window.isDestroyed==='function'&&window.isDestroyed())?window:null;}catch{return null;}};
function windowNow(own){
 const windows=[...managerWindows].map(get=>{try{return liveWindow(get());}catch{return null;}}).filter(Boolean),mine=(()=>{try{return liveWindow(own());}catch{return null;}})();
 return windows.find(window=>{try{return typeof window.isFocused==='function'&&window.isFocused();}catch{return false;}})||mine||windows.at(-1)||null;
}
function createExtensionManager({getSession,getProfiles,getWindow,dialog,registryPath,browser={},createRuntime,downloadPackage=downloadStorePackage,extensionData=require('./extension-data.cjs'),autoUpdate={},isBusy=null}){
 const key=path.resolve(registryPath);let registry=loadRegistry(key);managerWindows.add(getWindow);const frontWindow=()=>windowNow(getWindow);
 const profileFor=id=>getProfiles().find(p=>p.id===id&&!p.private&&p.partition?.startsWith('persist:'));
 const sessionFor=id=>{const profile=profileFor(id);return profile?getSession(profile.partition):null;};
 const errorKey=(profile,id)=>profile+'|'+id;
 function runtimeFor(session,options={}){if(!session)return null;if(!runtimes.has(session)){try{session.extensions?.setMaxListeners?.(EXTENSION_EVENT_LISTENERS);}catch{}const profile=options.profile||getProfiles().find(p=>getSession(p.partition)===session),implementation=options.implementation||(typeof browser==='function'?browser(profile):browser);const created=appCreatedListeners(),runtime=createRuntime?createRuntime(session):new (require('electron-chrome-extensions').ElectronChromeExtensions)({license:'GPL-3.0',session,...implementation,requestPermissions:async(extension,request)=>{const access=accessLines(t,{permissions:strings(request.permissions),origins:strings(request.origins)});const answer=await dialog.showMessageBox(frontWindow(),{type:'question',title:t('ext.accessTitle'),message:t('ext.accessMessage',{name:extension.name}),detail:access.join('\n'),buttons:[t('dialog.cancel'),t('permission.allow')],defaultId:0,cancelId:0});return answer.response===1;}});engineListeners.set(session,appCreatedListeners().filter(listener=>!created.includes(listener)));correctCurrentTab(runtime);observeOnce(runtime);try{require('./extension-popup-diagnostics.cjs').watchWorkerErrors(session);}catch{}/* the first errors of an extension's worker go to the local extension trace (a blank popup waiting for its worker says nothing else) */if(!createRuntime)try{const userData=options.runtimeDir||require('electron').app.getPath('userData');if(!options.private)require('./native-messaging.cjs').installNativeMessaging(runtime,{userData,getWindowHandle:()=>{try{return frontWindow()?.getNativeWindowHandle().readBigUInt64LE(0).toString();}catch{return 0;}}});
   /* offscreen, sidePanel, identity, userScripts, runtime.getContexts (extension-apis.cjs); user scripts only for extensions whose switch is on */
   const apis=require('./extension-apis.cjs').installExtensionApis(runtime,{session,userData,storeKey:profile?.id||'default',sourceProfileId:options.private?String(options.sourceProfileId||''):'',getWindow:frontWindow,t,sidePanelHost:implementation?.sidePanel||null,stores:implementation?.stores||null,userScriptsAllowed:id=>userScriptIds(profile?.id).includes(id),fileAccessAllowed:id=>fileAccess.fileAccessIds(registry.saved,options.private?String(options.sourceProfileId||''):profile?.id).includes(id),dialog,refreshPreload:()=>require('./extension-runtime-patch.cjs').installPatchedPreload(session,userData,preloadOptions(session,profile?.id))});if(apis){extraApis.set(session,apis);apis.syncUserScriptPreload(userScriptIds(profile?.id).length>0);}if(!options.private)try{require('./ext-api/management/bridge.cjs').attach(session,managementHooks(profile?.id));}catch{}
   const patch=require('./extension-runtime-patch.cjs');patch.installOnFirstExtension(session,()=>patch.installPatchedPreload(session,userData,preloadOptions(session,profile?.id)));/* 14.7: made at the first extension loaded into this session; the options are read then */}catch{}runtimes.set(session,runtime);}return runtimes.get(session);}
 /** What the engine preload's text depends on: the extensions allowed to run user scripts, and the optional permissions each was granted. */
 function preloadOptions(session,profileId){let grants={};try{grants=extraApis.get(session)?.permissions?.snapshot?.()||{};}catch{grants={};}return {userScriptsAllowed:userScriptIds(profileId),fileAccess:fileAccess.fileAccessIds(registry.saved,profileId),grants,incognito:privateSessions.has(session)};}
 /** What chrome.management (ext-api/management.cjs) may ask of this manager for one profile: the installed list, including disabled ones, and enable / disable / remove. */
 function managementHooks(profileId){return {profileId,entries:()=>registry.saved.filter(e=>e.profileId===profileId).map(e=>({id:e.id,path:e.path,name:e.name,version:e.version,source:e.source,enabled:e.enabled!==false})),/* management.uninstall asked already (or the extension removes itself, which Chrome allows without asking) */command:request=>command({...request,profileId},{confirmed:true})};}
 /** Extensions of this profile whose "Allow user scripts" switch is on (Settings › Extensions; off by default, as in Chrome). */
 function userScriptIds(profileId){return registry.saved.filter(e=>e.profileId===profileId&&e.userScripts===true&&e.enabled!==false).map(e=>e.id);}
 const apiFor=id=>{const session=sessionFor(id),api=session?.extensions;if(!api||!['getAllExtensions','loadExtension','removeExtension'].every(name=>typeof api[name]==='function'))return null;runtimeFor(session);return api;};
 function persist(){fs.mkdirSync(path.dirname(key),{recursive:true});/* Windows: a scanner can refuse the rename for a moment; writeFileAtomic tries again (atomic-file.cjs) */require('../atomic-file.cjs').writeFileAtomic(key,JSON.stringify({version:2,entries:registry.saved,...(registry.pendingData.length?{pendingData:registry.pendingData}:{})},null,2));}
 /** A removed extension's data that could not all be deleted (extension-data.cjs) is deleted at the next start, unless it was added again meanwhile. */
 function notePending(profileId,id,done){registry.pendingData=registry.pendingData.filter(e=>!(e.profileId===profileId&&e.id===id));if(!done)registry.pendingData.push({profileId,id});}
 async function retryPendingData(){let changed=false;for(const entry of [...registry.pendingData]){const session=sessionFor(entry.profileId),back=registry.saved.some(e=>e.id===entry.id&&e.profileId===entry.profileId);if(back||!profileFor(entry.profileId)){notePending(entry.profileId,entry.id,true);changed=true;continue;}if(!session)continue;let failed=['unknown'];try{failed=await extensionData.deleteExtensionData(session,entry.id);}catch{}if(!failed.length){notePending(entry.profileId,entry.id,true);changed=true;}}if(changed)try{persist();}catch{}}
 function prunePackages(profileId,id,keep=[]){const base=path.resolve(path.dirname(key),'extension-packages'),profileKey=createHash('sha256').update(profileId).digest('hex').slice(0,8),root=path.resolve(base,profileKey,id);if(!/^[a-p]{32}$/.test(id)||!root.startsWith(base+path.sep)||!fs.existsSync(root)||fs.lstatSync(root).isSymbolicLink())return;const kept=new Set(keep.filter(Boolean).map(p=>path.resolve(p)));for(const entry of fs.readdirSync(root,{withFileTypes:true})){const target=path.resolve(root,entry.name);if(entry.isDirectory()&&!entry.isSymbolicLink()&&target.startsWith(root+path.sep)&&!kept.has(target))fs.rmSync(target,{recursive:true,force:true});}}
 /* The folder an install or update unpacks into (extension-packages/<profile>/<id>/<8 hex>) is made before the unpack and removed again if the install fails; an app
  * killed in the middle of the unpack, or a delete that failed because a file was open, leaves it behind, and only the next successful install of the SAME extension
  * pruned it. At the first restore of a run this removes the folders no saved extension uses, and nothing else:
  *  - only the shape an install makes (8 hex / 32 letters a-p / 8 hex), real directories only (never a link), and only below the extension-packages folder;
  *  - never a folder a saved extension names (path or previousPath): read from the saved list on disk, whatever the shape of each entry, and from memory;
  *  - never the folder an install or update is working in;
  *  - nothing at all when the saved list cannot be read or has no entries array, while a command is running, or for a folder changed in the last two minutes. */
 let unpackingFolder=null,sweeping=false,swept=false;
 const sameFolder=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
 async function sweepUnregisteredPackages({minAgeMs=120000}={}){
  const result={removed:[],kept:0};
  if(swept||sweeping)return {...result,skipped:'already done or running'};
  if(registry.busy)return {...result,skipped:'a command is running'};
  const base=path.resolve(path.dirname(key),'extension-packages');let referenced;
  try{
   if(fs.statSync(key).size>2*1024*1024)return {...result,skipped:'saved list too large'};
   const parsed=JSON.parse(fs.readFileSync(key,'utf8'));
   if(!parsed||!Array.isArray(parsed.entries))return {...result,skipped:'saved list unreadable'};
   referenced=new Set();
   for(const entry of [...parsed.entries,...registry.saved])for(const field of ['path','previousPath'])if(entry&&typeof entry[field]==='string'&&entry[field])referenced.add(path.resolve(entry[field]).toLowerCase());
  }catch{return {...result,skipped:'saved list unreadable'};}
  sweeping=true;
  try{
   const dirs=async(dir,pattern)=>{try{return (await fs.promises.readdir(dir,{withFileTypes:true})).filter(d=>d.isDirectory()&&!d.isSymbolicLink()&&pattern.test(d.name)).map(d=>path.join(dir,d.name));}catch{return [];}};
   const inUse=target=>registry.busy||referenced.has(target.toLowerCase())||(unpackingFolder&&sameFolder(unpackingFolder,target))||registry.saved.some(e=>[e.path,e.previousPath].some(x=>typeof x==='string'&&x&&sameFolder(x,target)));   /* the list in memory is looked at live: an install may register its folder after the file was read */
   for(const profileDir of await dirs(base,/^[0-9a-f]{8}$/)){
    for(const idDir of await dirs(profileDir,/^[a-p]{32}$/)){
     for(const leaf of await dirs(idDir,/^[0-9a-f]{8}$/)){
      const target=path.resolve(leaf);
      if(!target.startsWith(base+path.sep))continue;
      if(inUse(target)){result.kept++;continue;}
      try{const stat=await fs.promises.lstat(target);if(!stat.isDirectory()||stat.isSymbolicLink()||Date.now()-stat.mtimeMs<minAgeMs){result.kept++;continue;}}catch{continue;}
      if(inUse(target)){result.kept++;continue;}   /* looked at again at the moment of deleting: an install may have started meanwhile */
      try{await fs.promises.rm(target,{recursive:true,force:true});result.removed.push(target);}catch{result.kept++;}
     }
     try{await fs.promises.rmdir(idDir);}catch{}   /* an empty folder only */
    }
    try{await fs.promises.rmdir(profileDir);}catch{}
   }
   swept=true;
  }finally{sweeping=false;}
  return result;
 }
 function list(profileId){const api=apiFor(profileId),loaded=api?api.getAllExtensions().map(describe):[],ids=new Set(loaded.map(e=>e.id));/* In the order they were added (Electron lists them by id: which ones the toolbar shows first was an accident of the ids) */{const place=id=>{const at=registry.saved.findIndex(e=>e.id===id&&e.profileId===profileId);return at<0?Infinity:at;};loaded.sort((a,b)=>(place(a.id)-place(b.id))||0);}for(const entry of loaded){const saved=registry.saved.find(e=>e.id===entry.id&&e.profileId===profileId);Object.assign(entry,{enabled:true,pinned:saved?.pinned??false,source:saved?.source||'Local folder',sourceURL:saved?.sourceURL,packageVerified:!!saved?.publisherVerified,userScriptsAllowed:saved?.userScripts===true,fileAccessAllowed:fileAccess.fileAccessOf(saved),newTabChosen:saved?.newTab===true,privateAllowed:saved?.allowPrivate===true,compat:compatibility.lookup(entry.id)});}
  const unloaded=registry.saved.filter(e=>e.profileId===profileId&&!ids.has(e.id)).map(e=>({id:e.id,name:e.name,version:e.version,permissions:e.permissions||[],access:accessFor(e.permissions||[]),status:e.enabled===false?'disabled':'unavailable',enabled:false,pinned:e.pinned??false,privateAllowed:e.allowPrivate===true,wantsFileAccess:fileAccess.wantsFileAccess({permissions:e.permissions}),fileAccessAllowed:fileAccess.fileAccessOf(e),source:e.source||'Local folder',sourceURL:e.sourceURL,packageVerified:!!e.publisherVerified,compat:compatibility.lookup(e.id),error:e.enabled===false?undefined:registry.errors.get(errorKey(profileId,e.id))||'The extension is not loaded. Review its source or reload it.'}));return {profileId,supported:!!api,supportNote,nativeCurrentTab:currentTabCorrected(runtimes.get(sessionFor(profileId))),extensions:[...loaded,...unloaded]};}
 /** Beta 14.5 (a member on Windows 14.4: "Another extension change is being reviewed." for good, so no extension could be added, removed or turned off until Acira restarted): a change that waits on a question
  *  held `registry.busy` for as long as the question was open, and a question that never showed (the sheet that draws it stayed hidden) or never got an answer held it for ever. The question is now bounded and can be
  *  taken back: it ends (as "no") when it is answered, when it has been open QUESTION_LIMIT_MS, or when another change is started (command() takes the old question back first), and the sheet it was drawn on is closed. */
 async function question(show){
  let raw;try{raw=show();}catch{raw=Promise.resolve(null);}
  let timer,settle;const gone=new Promise(resolve=>{settle=resolve;timer=setTimeout(()=>resolve(null),QUESTION_LIMIT_MS);timer.unref?.();});
  const asking={cancel:()=>settle(null)};registry.asking=asking;
  try{const answer=await Promise.race([Promise.resolve(raw).catch(()=>null),gone]);return answer?.response===1;}
  finally{clearTimeout(timer);if(registry.asking===asking)registry.asking=null;try{raw?.cancel?.();}catch{}}
 }
 async function review(profileId,manifest,verb='Load'){const NL=String.fromCharCode(10);const details=describe({id:'review',manifest}),access=details.access.map(line=>'• '+line).join(NL),notes=details.supportWarnings.length?NL+NL+details.supportWarnings.join(NL):'';return question(()=>dialog.showMessageBox(getWindow(),{type:'question',title:verb==='Install'?t('ext.addTitle'):t('ext.loadTitle'),message:t('ext.reviewMessage',{name:details.name}),detail:reviewDetail(t,{profile:profileFor(profileId)?.name||profileId,access,notes}),buttons:[t('dialog.cancel'),t('ext.addTitle')],defaultId:1,cancelId:0}));} /* REVIEW H43: Add extension is the main key, Cancel the quiet one (Chrome's) */
 /** 13.8: does the extension have a page open (a popup, its options, a tab, a side panel, an offscreen page)? Its background page does not count: a persistent one never ends, and Chromium installs such an update at the next start. */
 function extensionBusy(session,id){if(typeof isBusy==='function'){try{return !!isBusy(session,id);}catch{return false;}}try{const prefix=`chrome-extension://${id}/`;return require('electron').webContents.getAllWebContents().some(wc=>{try{return !wc.isDestroyed()&&wc.session===session&&wc.getType()!=='backgroundPage'&&String(wc.getURL()).startsWith(prefix);}catch{return false;}});}catch{return false;}}
 /** 13.8 automatic updates, on Chromium's schedule (extension-auto-update.cjs): the first check as soon as the extensions are back, then every 5 hours +/- 20%. Ordinary profiles' Web Store extensions only. Never in a test run or with a test's own downloader (no network from a rig) unless a test asks.
  *  It never holds up or races shutdown, as in Chromium (the updater is a KeyedService destroyed with its browser process): no check starts once a quit has begun, what is in flight is aborted when it begins (before the exit cleanup runs, which waits for the profile's requests),
  *  nothing starts while first-run setup is on screen (setup-gate.cjs: Acira's own scheduled downloads wait for it), and there is ONE updater for the app, not one per window (a manager exists for each window): it ends with its window and the next window's manager takes over. */
 let updater=null,applicant=null,quitSubscription=null;
 const windowAlive=()=>{try{const window=getWindow&&getWindow();return !window||typeof window.isDestroyed!=='function'||!window.isDestroyed();}catch{return false;}};
 /** This manager leaves the updater's company (its window closed, or the updater was stopped): no listener left behind, the owner's place is free. */
 function leaveUpdater(){if(quitSubscription){try{quitSubscription();}catch{}quitSubscription=null;}updater=null;if(applicant){updaterShare.applicants.delete(applicant);if(updaterShare.owner===applicant)updaterShare.owner=null;applicant=null;}if(!updaterShare.applicants.size)updaterShare.quitAt=0;}
 function handUpdater(){for(const other of [...updaterShare.applicants])if(other.alive()){other.start();break;}}
 /** Every window's manager that asks is enrolled: it hears the quit (a quit that begins is remembered for the whole app, so a hand-over during it cannot start anything) and leaves when its window closes. */
 function enrollUpdater(lifecycle){
  if(applicant)return;
  applicant={alive:windowAlive,start:()=>startAutoUpdate({takeOver:true})};
  updaterShare.applicants.add(applicant);
  if(lifecycle)quitSubscription=lifecycle.onQuit(()=>{updaterShare.quitAt=lifecycle.now();if(updater)updater.interrupt();});
  try{const window=getWindow&&getWindow();if(window&&typeof window.once==='function')window.once('closed',()=>{const owned=updater;if(owned)owned.stop();leaveUpdater();if(owned)handUpdater();});}catch{/* no window to watch */}
 }
 function startAutoUpdate(options){
  if(updater)return updater;
  if(autoUpdate.enabled===false||((process.env.ACIRA_BROWSER_TEST_DATA||downloadPackage!==downloadStorePackage)&&autoUpdate.enabled!==true))return null;/* a test run, or a manager given its own downloader (a test's), never reaches the Web Store by itself */
  const takeOver=!!(options&&options.takeOver),auto=require('./extension-auto-update.cjs'),gate=autoUpdate.gate||require('./setup-gate.cjs').setupGate,lifecycle=autoUpdate.lifecycle||appLifecycle();
  enrollUpdater(lifecycle);
  if(updaterShare.owner&&updaterShare.owner!==applicant&&updaterShare.owner.alive())return null;/* another window's updater serves every profile */
  updaterShare.owner=applicant;
  /* A quit that was called off (unsaved work, Keep editing) leaves windows open a minute later: the updater goes on then. */
  const quitHeld=()=>{const at=updaterShare.quitAt;if(!at)return false;if(lifecycle&&lifecycle.now()-at>QUIT_RESUME_MS&&lifecycle.windowsOpen()){updaterShare.quitAt=0;return false;}return true;};
  updater=auto.createAutoUpdater({targets:()=>auto.updatableEntries(registry.saved,profileId=>!!profileFor(profileId)).map(entry=>({profileId:entry.profileId,id:entry.id})),update:(target,{signal}={})=>command({type:'update',profileId:target.profileId,extensionId:target.id},{automatic:true,signal}),log:text=>console.log('[extensions] '+text),allowed:()=>gate.isOpen!==false&&!quitHeld(),alive:windowAlive,onStopped:()=>{leaveUpdater();handUpdater();},...(autoUpdate.options||{})});
  const running=updater;gate.after(()=>{if(updater===running)running.start({soon:!takeOver});});/* first-run setup: nothing starts until it is done */
  return updater;
 }
 function stopAutoUpdate(){if(updater)updater.stop();leaveUpdater();}
 async function restore(){await retryPendingData();const persistedScripts=[];for(const entry of registry.saved){if(entry.enabled===false)continue;const api=apiFor(entry.profileId);if(!api||api.getAllExtensions().some(e=>e.id===entry.id))continue;try{const manifest=readManifest(entry.path),current=permissions(manifest);if(entry.permissions&&current.some(p=>!entry.permissions.includes(p)))throw new Error('The extension now requests additional access. Reload it to review permissions.');if(entry.source==='Chrome Web Store')try{require('./extension-shims.cjs').applyStorageSyncShim(entry.path);}catch{}/* a package shimmed by an older Acira gets the current storage.sync script (sync is its own area now) */const extension=await api.loadExtension(entry.path,{allowFileAccess:fileAccess.fileAccessOf(entry)});if(extension.id!==entry.id){api.removeExtension(extension.id);throw new Error('The extension identity changed. Review its source again.');}/* scripts the extension registered for good (chrome.scripting.registerContentScripts) go back in through its worker (ext-api/scripting/persist.cjs); started now */try{persistedScripts.push(require('./ext-api/scripting/persist.cjs').whenRestored(sessionFor(entry.profileId),extension));}catch{}}catch(error){registry.errors.set(errorKey(entry.profileId,entry.id),String(error.message||error).slice(0,1024));}}/* The page load waits for them only when its address matches a saved script (persist.cjs holdFor, from main.cjs loadPage: Chromium's UserScriptListener::ShouldDelayRequest) */void Promise.all(persistedScripts).catch(()=>{});await sweepUnregisteredPackages().catch(()=>{});startAutoUpdate();}
 /** Reload/Update/Enable/user-scripts restart an extension by unloading it and loading it again. removeExtension returns before the engine has
 * stopped the old MV3 service worker (and dropped its registration), so loading at once could leave that first worker running and stale, or answer
 * the new content script with "Receiving end does not exist". Wait (bounded) until the extension is gone and no worker of its scope runs, then a
 * short settle for the registration to be dropped, as Chrome's own reload does. Never throws: the load that follows is the real test. */
 async function unloadFully(session,api,id,limit=4000,settle=150){
  const scope=`chrome-extension://${id}/`,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),active=()=>{try{return Object.values(session?.serviceWorkers?.getAllRunning?.()||{}).some(info=>String(info?.scope||'').startsWith(scope));}catch{return false;}};
  try{api.removeExtension(id);}catch{}
  const until=Date.now()+limit;while(Date.now()<until&&(active()||api.getAllExtensions().some(e=>e.id===id)))await sleep(25);
  await sleep(active()?0:settle);
 }
 /** Chrome's "Remove" question, in Acira's own dialog: Cancel is the default, and it says the extension's data goes with it. */
 async function confirmRemoval(profileId,found,loaded){const name=loaded?.name||found?.name||'Extension';return question(()=>dialog.showMessageBox(getWindow(),{type:'warning',title:t('ext.removeTitle'),message:t('ext.removeMessage',{name}),detail:t('ext.removeDataDetail'),buttons:[t('dialog.cancel'),t('ext.remove')],defaultId:0,cancelId:0,site:{centered:true,icon:'trash',tone:'danger'}}));}
 /** The one warning for "Allow in private tabs": Cancel is the default. */
 async function confirmPrivate(name){return question(()=>dialog.showMessageBox(getWindow(),{type:'warning',title:t('ext.privateTitle'),message:t('ext.privateMessage',{name}),detail:t('ext.privateDetail'),buttons:[t('dialog.cancel'),t('permission.allow')],defaultId:0,cancelId:0}));}
 async function command(input,{confirmed=false,automatic=false,signal=null}={}){const request=validateExtensionRequest(input,getProfiles()),api=apiFor(request.profileId),session=sessionFor(request.profileId);if(request.type==='list'||!api)return list(request.profileId);if(registry.busy&&registry.asking){/* the change in front is only waiting on a question: take it back (it ends as "no") and go on, so the person can always try again */const free=new Promise(resolve=>{registry.free=resolve;const timer=setTimeout(resolve,2000);timer.unref?.();});registry.asking.cancel();await free;}if(registry.busy)return {...list(request.profileId),error:t('ext.changeUnderReview')};const found=registry.saved.find(e=>e.id===request.extensionId&&e.profileId===request.profileId),loaded=api.getAllExtensions().find(e=>e.id===request.extensionId);if(!['load','install'].includes(request.type)&&!found&&!loaded)throw new Error('This extension does not belong to this browsing profile.');registry.busy=true;let packageFolder;
  try{
   if(request.type==='pin'){if(!found)throw new Error('Reload this extension to remember toolbar choices.');found.pinned=request.pinned;persist();return list(request.profileId);}
   if(request.type==='userScripts'){
    /* Chrome's per-extension "Allow user scripts" switch. The extension restarts so its pages and worker see chrome.userScripts with the new state. */
    if(!found)throw new Error('Reload this extension to remember this choice.');const manifest=readManifest(found.path);if(!(manifest.permissions||[]).includes('userScripts'))throw new Error('This extension does not use user scripts.');
    found.userScripts=request.allowed;persist();const ids=userScriptIds(request.profileId);
    try{require('./extension-runtime-patch.cjs').installPatchedPreload(session,require('electron').app.getPath('userData'),preloadOptions(session,request.profileId));}catch{}
    extraApis.get(session)?.syncUserScriptPreload(ids.length>0);
    if(loaded){await unloadFully(session,api,loaded.id,4000,loaded.manifest?.background?.service_worker?150:0);await api.loadExtension(found.path,{allowFileAccess:fileAccess.fileAccessOf(found)});}
    return list(request.profileId);
   }
   if(request.type==='fileAccess'){
    /* Chrome's per-extension "Allow access to file URLs" (off by default; chrome/browser/extensions/extension_util.cc SetAllowFileAccess): the same value changes nothing; a new one is stored and the extension is reloaded so the engine's
     * file-access creation flag, the content scripts and host permissions that match file:, and the extension's own pages' file: requests follow it (a turned-off extension has nothing to reload: it loads with the flag when it is turned on). */
    if(!found)throw new Error('Reload this extension to remember this choice.');
    if(fileAccess.fileAccessOf(found)===request.allowed)return list(request.profileId);
    if(request.allowed)found.fileAccess=true;else delete found.fileAccess;persist();
    try{require('./extension-runtime-patch.cjs').installPatchedPreload(session,require('electron').app.getPath('userData'),preloadOptions(session,request.profileId));}catch{}
    if(loaded){await unloadFully(session,api,loaded.id,4000,loaded.manifest?.background?.service_worker?150:0);await api.loadExtension(found.path,{allowFileAccess:fileAccess.fileAccessOf(found)});}
    await reloadInPrivate(request.profileId,found);
    return list(request.profileId);
   }
   if(request.type==='private'){
    /* "Allow in private tabs" (Chrome's "Allow in Incognito"): off by default. Turning it on asks first; the extension can see what is done in private. */
    if(!found)throw new Error('Reload this extension to remember this choice.');
    if(request.allowed&&!found.allowPrivate&&!confirmed&&!await confirmPrivate(loaded?.name||found.name))return {...list(request.profileId),cancelled:true};
    if(request.allowed)found.allowPrivate=true;else{delete found.allowPrivate;leavePrivate(request.profileId,found.id);}persist();return list(request.profileId);
   }
   if(request.type==='newTab'){
    /* "Use as New Tab page": an explicit choice for an extension that declares chrome_url_overrides.newtab; one per profile. */
    if(!found)throw new Error('Reload this extension to remember this choice.');const manifest=readManifest(found.path);if(typeof manifest.chrome_url_overrides?.newtab!=='string')throw new Error('This extension has no New Tab page.');
    for(const entry of registry.saved)if(entry.profileId===request.profileId&&entry!==found&&request.allowed)delete entry.newTab;if(request.allowed)found.newTab=true;else delete found.newTab;persist();return list(request.profileId);
   }
   if(request.type==='disable'){if(loaded)api.removeExtension(loaded.id);leavePrivate(request.profileId,request.extensionId);if(found)found.enabled=false;registry.errors.delete(errorKey(request.profileId,request.extensionId));persist();return list(request.profileId);}
   if(request.type==='remove'){
    if(!confirmed&&!await confirmRemoval(request.profileId,found,loaded))return {...list(request.profileId),cancelled:true};
    /* As Chrome's uninstall: the extension's data goes with it (extension-data.cjs). chrome.storage is emptied while it still runs, then it is unloaded
     * (its worker stopped), then its origin's storage and folders, and the copy of a store package Acira unpacked, are deleted. */
    extraApis.get(session)?.forget(request.extensionId);leavePrivate(request.profileId,request.extensionId);
    let cleared=true;if(loaded){cleared=await extensionData.clearStorageAreas(session,loaded.id);await unloadFully(session,api,loaded.id,4000,0);}
    registry.saved=registry.saved.filter(e=>e!==found);registry.errors.delete(errorKey(request.profileId,request.extensionId));notePending(request.profileId,request.extensionId,false);persist();
    /* the extension is removed whatever happens next; what is left of its data is retried at the next start (retryPendingData) */
    const failed=await extensionData.deleteExtensionData(session,request.extensionId);notePending(request.profileId,request.extensionId,cleared&&!failed.length);persist();
    if(found?.source==='Chrome Web Store')try{prunePackages(request.profileId,request.extensionId,[]);}catch{}
    return list(request.profileId);
   }
   let folder,metadata=found?{...found}:{source:'Local folder'};
   if(request.type==='install'||request.type==='update'){
    if(request.type==='update'&&found?.source!=='Chrome Web Store')throw new Error('Local folders update through Reload; store updates require a verified store source.');
    /* 13.8 automatic update (extension-auto-update.cjs): never one that is turned off (an update must not turn it on) or whose granted access was never recorded (growth cannot be told) */if(automatic&&request.type==='update'&&(found.enabled===false||!found.permissions))return {...list(request.profileId),skipped:found.enabled===false?'the extension is turned off':'its granted access is not recorded'};const profileKey=createHash('sha256').update(request.profileId).digest('hex').slice(0,8);packageFolder=path.join(path.dirname(key),'extension-packages',profileKey,request.extensionId,randomUUID().slice(0,8));unpackingFolder=packageFolder;const result=await downloadPackage(request.extensionId,packageFolder,session,signal?{signal}:undefined);if(signal&&signal.aborted)throw new Error('The extension download was stopped.');/* a quit began: nothing is installed */folder=result.path;try{require('./extension-shims.cjs').applyStorageSyncShim(folder);}catch{}metadata={...metadata,...result};if(found&&found.packageHash===result.packageHash)return {...list(request.profileId),upToDate:true};
   }else if(request.type==='load'){const selected=await dialog.showOpenDialog(getWindow(),{title:t('ext.loadUnpackedTitle'),properties:['openDirectory'],buttonLabel:t('ext.chooseFolder')});if(selected.canceled||!selected.filePaths?.[0])return {...list(request.profileId),cancelled:true};folder=selected.filePaths[0];}else folder=found.path;
   const manifest=readManifest(folder),needsReview=!(automatic&&request.type==='update')&&(request.type!=='enable'||!found.permissions||permissions(manifest).some(p=>!found.permissions.includes(p)));
   /* 13.8 automatic update, Chromium's rules: more access than was granted is never applied silently (the running version stays; the manual Check for update asks); an extension that is in use is not replaced under the person (DelayedInstallManager): held, tried again when idle, and applied at the next start */
   if(automatic&&request.type==='update'){const added=permissions(manifest).filter(p=>!found.permissions.includes(p)),version=String(manifest.version||'').slice(0,64);if(added.length)return {...list(request.profileId),skipped:'permissions',version,added};if(extensionBusy(session,request.extensionId))return {...list(request.profileId),delayed:true,version};}
   if(needsReview&&!await review(request.profileId,manifest,request.type==='update'?'Update':'Load'))return {...list(request.profileId),cancelled:true};
   if(loaded)await unloadFully(session,api,loaded.id,4000,loaded.manifest?.background?.service_worker?150:0);/* an updated extension starts without the scripts it registered before; its new version registers them again (Chromium's StateStore drops them at the install, state_store.cc OnExtensionWillBeInstalled) */if(request.type==='update'||request.type==='install')try{require('./ext-api/scripting/persist.cjs').clear(session,request.extensionId);}catch{}let extension;try{extension=await api.loadExtension(folder,{allowFileAccess:fileAccess.fileAccessOf(found)});if(request.extensionId&&extension.id!==request.extensionId){api.removeExtension(extension.id);throw new Error('Loaded identity does not match the selected extension.');}}catch(error){if(loaded&&found)try{await api.loadExtension(found.path,{allowFileAccess:fileAccess.fileAccessOf(found)});}catch{}throw error;}
   const slot=registry.saved.findIndex(e=>e.profileId===request.profileId&&(e.id===extension.id||e.path===folder));/* Reload / Update / Enable keep the extension's place (the toolbar order), a new one goes last */registry.saved=registry.saved.filter(e=>!(e.profileId===request.profileId&&(e.id===extension.id||e.path===folder)));notePending(request.profileId,extension.id,true);registry.saved.splice(slot<0?registry.saved.length:Math.min(slot,registry.saved.length),0,{id:extension.id,profileId:request.profileId,path:folder,name:extension.name||manifest.name,version:extension.version||manifest.version,permissions:permissions(manifest),enabled:true,pinned:found?.pinned??false,...(found?.userScripts===true?{userScripts:true}:{}),...(found?.newTab===true?{newTab:true}:{}),...(found?.allowPrivate===true?{allowPrivate:true}:{}),...(found?.fileAccess===true?{fileAccess:true}:{}),source:metadata.source,sourceURL:metadata.sourceURL,packageHash:metadata.packageHash,publisherVerified:metadata.publisherVerified,previousPath:metadata.source==='Chrome Web Store'?found?.path:undefined});registry.errors.delete(errorKey(request.profileId,extension.id));persist();if(metadata.source==='Chrome Web Store')try{prunePackages(request.profileId,extension.id,[folder,found?.path]);}catch{}packageFolder=null;return list(request.profileId);
  }catch(error){if(found)registry.errors.set(errorKey(request.profileId,found.id),String(error.message||error));return {...list(request.profileId),error:String(error.message||error).slice(0,1024)};}finally{registry.busy=false;registry.free?.();registry.free=null;unpackingFolder=null;if(packageFolder){const root=path.resolve(path.dirname(key),'extension-packages'),target=path.resolve(packageFolder);if(target.startsWith(root+path.sep))try{fs.rmSync(target,{recursive:true,force:true});}catch{}}}
 }
 /** The New Tab page the person chose for this profile ({extensionId, url}), or null: only a loaded, enabled extension that declares one. */
 function newTabOverride(profileId){try{const entry=registry.saved.find(e=>e.profileId===profileId&&e.newTab===true&&e.enabled!==false);if(!entry)return null;const loaded=apiFor(profileId)?.getAllExtensions().find(e=>e.id===entry.id),page=loaded?.manifest?.chrome_url_overrides?.newtab;if(typeof page!=='string'||!page)return null;const url=new URL(page.replace(/^\/+/,''),`chrome-extension://${entry.id}/`);return url.hostname===entry.id?{extensionId:entry.id,url:url.href}:null;}catch{return null;}}

 /* ---- Allow in private tabs (private-extension-sessions.cjs) ----
  * A private session made for it (a temporary folder, because the engine loads no extension into a memory-only one) gets a runtime of its own and a copy of
  * each allowed extension, loaded from its package folder. What the extensions keep there (their settings copy, runtime files, proxy values) lives in that
  * session's folder and goes with it. Never for Tor or secured workspaces: main.cjs does not ask. */
 const privateEntries=profileId=>registry.saved.filter(e=>e.profileId===profileId&&e.allowPrivate===true&&e.enabled!==false);
 /** True when a new private window or tab of this profile should get a session that can run extensions. */
 function privateWanted(profileId){try{return typeof profileId==='string'&&privateEntries(profileId).length>0;}catch{return false;}}
 async function attachPrivate({session,profile,sourceProfileId,implementation={},runtimeDir,settingsFrom}){
  const result={loaded:[],failed:[]};
  if(!session||!profile||profile.private!==true||profile.tor||privateSessions.has(session)||!privateWanted(sourceProfileId)||!runtimeDir)return result;
  const wanted=privateEntries(sourceProfileId);privateSessions.set(session,{profile,sourceProfileId});
  try{fs.mkdirSync(runtimeDir,{recursive:true});}catch{}
  /* Each private session is new, but its extensions are not: record them as already installed at their current versions, so none runs its first-run page or onInstalled('install') in every private tab. */
  try{const dir=path.join(runtimeDir,'extension-install-state'),extensions={};fs.mkdirSync(dir,{recursive:true});for(const entry of wanted){let version='';try{version=String(readManifest(entry.path).version||'');}catch{}extensions[entry.id]={version};}fs.writeFileSync(path.join(dir,`${String(profile.id).replace(/[^\w.-]/g,'_')}.json`),JSON.stringify({browser:require('./ext-api/runtime.cjs').internals.browserVersion(),extensions}));}catch{}
  /* What these extensions hold in the profile's settings store (a VPN's proxy) starts in the private session too, one way. */
  try{require('./extension-chrome-settings.cjs').seedPrivateStore({userData:require('electron').app.getPath('userData'),fromKey:sourceProfileId,toUserData:runtimeDir,toKey:profile.id,extensionIds:wanted.map(e=>e.id)});}catch{}
  runtimeFor(session,{profile,implementation,runtimeDir,private:true,sourceProfileId});
  const sessionsApi=require('./private-extension-sessions.cjs');
  for(const entry of wanted){
   try{
    const manifest=readManifest(entry.path),current=permissions(manifest);
    if(entry.permissions&&current.some(p=>!entry.permissions.includes(p)))throw new Error('The extension now requests additional access. Reload it to review permissions.');
    sessionsApi.copySettings(settingsFrom,sessionsApi.folderOf(session),entry.id);
    const extension=await session.extensions.loadExtension(entry.path,{allowFileAccess:fileAccess.fileAccessOf(entry)});
    if(extension.id!==entry.id){try{session.extensions.removeExtension(extension.id);}catch{}throw new Error('The extension identity changed.');}
    result.loaded.push(entry.id);
   }catch(error){result.failed.push({id:entry.id,name:entry.name,error:String(error.message||error).slice(0,300)});}
  }
  /* A proxy extension sets its proxy a moment after it starts: give it that moment before the page loads, so the first request is not sent direct. */
  if(result.loaded.some(id=>strings(wanted.find(e=>e.id===id)?.permissions).includes('proxy'))){const settings=require('./extension-chrome-settings.cjs'),until=Date.now()+1200;while(Date.now()<until&&!settings.proxyOverride(profile.id,session))await new Promise(resolve=>setTimeout(resolve,50));try{const held=settings.proxyOverride(profile.id,session);if(held)await session.setProxy(held.native);}catch{}/* in force before the page loads */}
  return result;
 }
 /** The private session is ending: its extensions are unloaded, its runtime lets go of its listeners and timers. */
 function detachPrivate(session){if(!privateSessions.delete(session))return false;try{disposeProfileRuntime(session);}catch{}return true;}
 /** The switch was turned off, or the extension was turned off or removed: it leaves the private sessions that are open. */
 function leavePrivate(profileId,extensionId){for(const [session,info] of privateSessions)if(info.sourceProfileId===profileId)try{session.extensions.removeExtension(extensionId);}catch{}}
 /** The file-access switch changed: the extension is one and the same in the private sessions that run it (Chromium shares the pref between a profile and its incognito twin), so each open private session loads it again with the new flag. */
 async function reloadInPrivate(profileId,entry){for(const [session,info] of privateSessions){if(info.sourceProfileId!==profileId)continue;try{if(!session.extensions.getAllExtensions().some(e=>e.id===entry.id))continue;session.extensions.removeExtension(entry.id);await session.extensions.loadExtension(entry.path,{allowFileAccess:fileAccess.fileAccessOf(entry)});}catch{/* the private session is going away */}}}
 const isPrivateSession=session=>privateSessions.has(session);
 /** What the toolbar shows for a page of a private session that runs extensions (the pinned ones of its profile), or null. */
 function privateButtons(session,webContentsId){
  const info=session?privateSessions.get(session):null;if(!info)return null;
  let actions=[];try{actions=session.extensions.getAllExtensions().filter(e=>e.manifest?.action||e.manifest?.browser_action).map(e=>String(e.id));}catch{}
  const pinned=new Set(registry.saved.filter(e=>e.profileId===info.sourceProfileId&&e.pinned).map(e=>e.id));
  return {supported:true,profileId:info.profile.id,partition:info.profile.partition,webContentsId,pinnedIds:actions.filter(id=>pinned.has(id)),actionIds:actions};
 }
 function privateTarget(wc){
  if(!wc||wc.isDestroyed()||!privateSessions.has(wc.session)||!/^https?:\/\//i.test(wc.getURL()))return null;
  return privateButtons(wc.session,wc.id);
 }
 /** The same buttons for a private window that shows no website yet (its New Tab page): the session's own target with no tab (-1), as an ordinary window has. */
 function privateProfileTarget(session){return privateButtons(session,-1);}
 return {/* the window closed: its runtimes ask the other windows from now on */dispose(){managerWindows.delete(getWindow);},restore,startAutoUpdate,stopAutoUpdate,sweepUnregisteredPackages,command,list,newTabOverride,privateWanted,attachPrivate,detachPrivate,leavePrivate,isPrivateSession,privateTarget,privateProfileTarget,storageOrigins(profileId){if(registry.busy||!profileFor(profileId))return {complete:false,profileId,origins:[],error:'Installation metadata is changing or this is not an ordinary profile.'};return installedExtensionOrigins({session:sessionFor(profileId),profileId,registryPath:key,installedIds:registry.saved.filter(entry=>entry.profileId===profileId).map(entry=>entry.id)});},attachTab(wc,window){if(profileFor(getProfiles().find(p=>getSession(p.partition)===wc.session)?.id))runtimeFor(wc.session)?.addTab(wc,window);else if(privateSessions.has(wc.session))runtimes.get(wc.session)?.addTab(wc,window);},selectTab(wc){runtimes.get(wc.session)?.selectTab(wc);},removeTab(wc){runtimes.get(wc.session)?.removeTab(wc);},getContextMenuItems(wc,params){return runtimes.get(wc.session)?.getContextMenuItems(wc,params)||[];}};
}
module.exports={EXTENSION_EVENT_LISTENERS,windowNow,readManifest,localize,createExtensionManager,privateWantedFor,disposeProfileRuntime,validateExtensionRequest,supportNote,describe,accessLines,PERMISSION_IDS,SILENT_PERMISSIONS,reviewDetail};
