'use strict';
// 15.1, web HID: a website that sets up a keyboard, a mouse or a USB audio device asks for ONE device, and the person picks it in Acira's own card.
//
// What the engine does by itself, and nothing here loosens (read in Chromium 156 and Electron 45.5): navigator.hid exists only on a secure page; requestDevice() needs a real
// click and spends it (blink hid.cc, content hid_service.cc RequestDevice); an embedded frame needs allow="hid" from the page around it; security keys, the block list and
// devices whose every report is protected never reach the list (hid_blocklist.cc, Electron's hid_chooser_controller.cc DisplayDevice). `--disable-hid-blocklist` is never passed.
//
// What it leaves to the browser is here: who may ask, the card, what is remembered, and taking it back.
// Two kinds of grants, Chromium's own rule (hid_chooser_context.cc CanStorePersistentEntry):
//   a device with a serial number and a name   saved with the site's other permissions; the engine asks `allows` every time a page looks for it or opens it
//   a device without one of the two            held by the engine itself until it is unplugged or Acira closes, and Acira is NOT asked again. Only HIDDevice.forget(), called by a
//                                              page of that site, takes it away: `forgetInEngine` opens a hidden empty page of the site (no network) for that.
// A grant belongs to the frame that asked (the engine keys it so): `requester`. `embedder` is the page around it, for the list in Settings.
const {createHash}=require('node:crypto');
const PREFIX='hid-device:',RELOAD_MS=300,FORGET_MS=8000;
const LOCAL=/^(?:(?:[^.]+\.)*localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
/** https, or this computer itself (a local configurator being developed). Chromium's "potentially trustworthy", without its file: and extension cases. */
function secureOrigin(value){try{const url=new URL(value);return url.protocol==='https:'||url.protocol==='http:'&&LOCAL.test(url.hostname);}catch{return false;}}
/** What the engine calls a device that gives no name (hid_chooser_context.cc DisplayNameFromDeviceInfo). */
const UNNAMED=/^Unknown Device \([0-9A-F]{4}:[0-9A-F]{4}\)$/i;
const hex4=value=>(Number(value)&0xffff).toString(16).toUpperCase().padStart(4,'0');
const modelOf=device=>hex4(device.vendorId)+':'+hex4(device.productId);
/** A device names itself, so its name is a stranger's text: one line, nothing invisible or direction-changing, never long. */
const cleanName=value=>[...String(value??'').toWellFormed().replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,' ').replace(/\s+/g,' ').trim()].slice(0,60).join('');
/** The serial number itself is not kept, only what is needed to know the device again. */
const serialId=device=>createHash('sha256').update(modelOf(device)+'\n'+device.serialNumber).digest('base64url').slice(0,22);
const encode=(device,id,name)=>PREFIX+modelOf(device)+':'+id+':'+Buffer.from(name).toString('base64url');
/** A saved permission's name as a device, or null: {model, saved, id, name}. `saved` false: only until it is unplugged. */
function parseDevice(permission){const m=/^hid-device:([0-9A-F]{4}:[0-9A-F]{4}):([st])([\w-]{1,64}):([\w-]*)$/.exec(String(permission));return m?{model:m[1],saved:m[2]==='s',id:m[3],name:cleanName(Buffer.from(m[4],'base64url').toString())}:null;}

/** Linux only: the system hides a HID device's file from ordinary programs unless a udev rule opens it (hid_service_linux.cc opens /dev/hidraw*). True when every file of this device is
 *  closed to Acira, so the card can say so; a device whose file is not found is not called refused. */
function linuxRefuses(device,fs=require('node:fs')){
 let names=[];try{names=fs.readdirSync('/sys/class/hidraw');}catch{return false;}
 const files=[];
 for(const name of names)try{
  const facts=Object.fromEntries(fs.readFileSync('/sys/class/hidraw/'+name+'/device/uevent','utf8').split('\n').map(line=>[line.slice(0,line.indexOf('=')),line.slice(line.indexOf('=')+1)]));
  const [,vendor,product]=String(facts.HID_ID).split(':').map(part=>parseInt(part,16));
  if(vendor===device.vendorId&&product===device.productId&&(!device.serialNumber||!facts.HID_UNIQ||facts.HID_UNIQ===device.serialNumber))files.push('/dev/'+name);
 }catch{/* unplugged meanwhile */}
 return files.length>0&&files.every(file=>{try{fs.accessSync(file,fs.constants.R_OK|fs.constants.W_OK);return false;}catch{return true;}});
}

/** Takes the engine's own grants away from a site: a hidden page of that site with nothing in it (its address is the site's, its content is ours, nothing is fetched) finds the devices the engine
 *  still gives it and forgets them, in a script world of its own. `models` narrows it. Resolves the number forgotten. */
async function forgetInEngine(session,site,models){
 const {WebContentsView}=require('electron'),view=new WebContentsView({webPreferences:{session,sandbox:true,contextIsolation:true,nodeIntegration:false}}),wc=view.webContents;
 let timer;
 const work=async()=>{
  await wc.loadURL('data:text/html,',{baseURLForDataURL:site+'/'});
  const done=await wc.executeJavaScriptInIsolatedWorld(1099,[{code:`(async()=>{const models=${JSON.stringify(models)};if(location.origin!==${JSON.stringify(site)}||!navigator.hid)return -1;let count=0;for(const device of await navigator.hid.getDevices()){const model=[device.vendorId,device.productId].map(n=>n.toString(16).toUpperCase().padStart(4,'0')).join(':');if(models.includes(model)){await device.forget();count++;}}return count;})()`}]);
  if(!(done>=0))throw new Error('the empty page is not the site');
  return done;
 };
 try{return await Promise.race([work(),new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('no answer')),FORGET_MS);})]);}
 finally{clearTimeout(timer);try{if(!wc.isDestroyed())wc.close();}catch{/* gone already */}}
}

const AGENT_GATE=Symbol.for('acira.agent-egress-gate-v1');// agent/quarantine-trial.cjs: absent while no agent runs
const heldByAgent=wc=>{try{return globalThis[AGENT_GATE]?.holdsContents?.(wc)===true;}catch{return true;}};
const openPages=session=>require('electron').webContents.getAllWebContents().filter(wc=>!wc.isDestroyed()&&wc.session===session);

/** `rows(profile)`, `put(profile,context,permission,lasting)` and `drop(profile,row)` are the permission engine's own list; `context(wc,details)` its reading of who asks.
 *  `prompt(wc,options)` asks with the window's card and is null where there is none (a side panel, a small window): then the answer is no. */
function createDeviceAccess({t,origin,host,context,fresh,getFrameOwner,quiet=()=>false,isPrivate=()=>false,rows,put,drop,prompt=()=>null,agentHolds=heldByAgent,pages=openPages,forget=forgetInEngine,refusedBySystem=process.platform==='linux'?linuxRefuses:()=>false,later=(run,ms)=>{setTimeout(run,ms).unref?.();}}){
 const waiting=new Map(),profiles=new WeakMap(),attached=new Set(),watched=new WeakSet();
 // profile|site: `picked` got a device from the card since Acira started (the engine may hold a grant of its own), `used` may have one open, `sweeping` is being taken away right now.
 const picked=new Set(),used=new Set(),sweeping=new Set();
 let counter=0;
 const mark=(profile,site)=>profile+'|'+site;
 const framesOf=wc=>{try{return (wc.mainFrame?.framesInSubtree||[]).filter(frame=>!frame.isDestroyed?.());}catch{return [];}};
 const sitesOf=wc=>new Set([origin(wc.getURL()),...framesOf(wc).map(frame=>origin(frame.url))].filter(Boolean));
 const at=(session,site)=>pages(session).filter(wc=>!wc.isDestroyed()&&sitesOf(wc).has(site));
 const granted=(profile,site)=>rows(profile).filter(row=>row.requester===site&&row.decision==='allow').map(row=>({...row,is:parseDevice(row.permission)})).filter(row=>row.is);
 const nameOf=device=>{const name=cleanName(device.name);return !name||UNNAMED.test(name)?t('permission.device.unknown',{id:modelOf(device)}):name;};

 /** The device's number for a saved permission, or '' for one the engine only holds itself: it saves a device that gives both a serial number and a name of its own, no other. */
 const savedId=device=>device.serialNumber&&cleanName(device.name)&&!UNNAMED.test(cleanName(device.name))?serialId(device):'';

 /** May this page ask for a device at all? The engine asks before it spends the click, so a no costs the page nothing but the answer. */
 function mayAsk(session,wc,c){return Boolean(c&&!session?.__aciraTor&&secureOrigin(c.requester)&&secureOrigin(c.embedder)&&!quiet(wc)&&!agentHolds(wc));}

 /** The engine's question for a device with a serial number: may this site see and open it? */
 function allows(session,profile,details){
  const site=origin(details?.origin),device=details?.device;
  if(details?.deviceType!=='hid'||session?.__aciraTor||!site||!secureOrigin(site)||!device?.serialNumber||sweeping.has(mark(profile,site)))return false;
  const id=serialId(device);
  if(!granted(profile,site).some(row=>row.is.saved&&row.is.id===id&&row.is.model===modelOf(device)))return false;
  // The question names a site, not a tab: while an agent holds any tab of this site, the answer is no for the site.
  if(pages(session).some(wc=>agentHolds(wc)&&sitesOf(wc).has(site)))return false;
  used.add(mark(profile,site));return true;
 }

 /** What the card shows: every device the engine offers, in its order. Two with one name are told apart by their numbers. */
 function shown(entry){
  const list=[...entry.found.values()],names=list.map(item=>nameOf(item.device));
  const items=list.map((item,index)=>{
   const twin=names.filter(name=>name===names[index]).length>1,serial=String(item.device.serialNumber||'').slice(-4);
   return {id:item.id,name:names[index],note:item.refused?t('permission.device.refused'):twin?modelOf(item.device)+(serial?' · '+cleanName(serial):''):''};
  });
  return {items,label:t('permission.device.choose'),empty:t('permission.device.none'),hint:list.some(item=>item.refused)?t('permission.device.refusedHint'):''};
 }
 const add=(entry,device)=>{if(!device||typeof device.deviceId!=='string'||!device.deviceId||entry.found.has(device.deviceId))return;let refused=false;try{refused=refusedBySystem(device)===true;}catch{/* not known: nothing is said */}entry.found.set(device.deviceId,{id:'d'+(++counter),device,refused});};

 async function select(session,profile,event,details,callback){
  let answered=false;const reply=id=>{if(answered)return;answered=true;try{callback(id);}catch{/* the page went away */}};
  let entry=null,wc=null;
  try{
   event?.preventDefault?.();
   const frame=details?.frame;
   if(!frame||frame.isDestroyed?.()){reply('');return;}
   wc=getFrameOwner(frame);
   const main=Boolean(wc&&!wc.isDestroyed()&&(frame===wc.mainFrame||frame.frameTreeNodeId!==undefined&&frame.frameTreeNodeId===wc.mainFrame?.frameTreeNodeId));
   const c=wc&&!wc.isDestroyed()?context(wc,{isMainFrame:main,requestingUrl:frame.url}):null;
   // a sandboxed frame has an address but no site of its own
   if(!mayAsk(session,wc,c)||frame.origin!==undefined&&frame.origin!==c.requester){reply('');return;}
   waiting.get(wc)?.asked?.cancel?.();
   entry={frame,found:new Map(),asked:null};for(const device of details.deviceList||[])add(entry,device);
   const embedded=c.requester===c.embedder?'':t('permission.embedded',{host:host(c.embedder)});
   entry.asked=prompt(wc,{type:'question',popover:true,title:t('permission.title'),message:t('permission.wants.device',{host:host(c.requester)}),detail:embedded,buttons:[t('dialog.cancel'),t('permission.device.connect')],defaultId:0,cancelId:0,
    site:{host:host(c.requester),contents:wc,prompt:'device',badge:'device',devices:shown(entry),detail:embedded,quiet:embedded||(isPrivate(profile)?t('sitePrompt.privateNote'):t('permission.device.note')),private:isPrivate(profile),stale:()=>!fresh(wc,c)||!mayAsk(session,wc,c)}});
   if(!entry.asked){reply('');return;}
   waiting.set(wc,entry);
   const result=await entry.asked;
   const chosen=result&&result.response===1&&!result.dismissed?[...entry.found.values()].find(item=>item.id===result.device):null;
   if(!chosen||!fresh(wc,c)||!mayAsk(session,wc,c)){reply('');return;}
   grant(profile,c,chosen.device);reply(chosen.device.deviceId);
  }catch{reply('');}
  finally{if(entry&&waiting.get(wc)===entry)waiting.delete(wc);}
 }
 function grant(profile,c,device){
  const name=nameOf(device),id=savedId(device),model=modelOf(device);
  // the same device picked again is one row, not two
  for(const row of granted(profile,c.requester))if(row.embedder===c.embedder&&row.is.model===model&&(id?row.is.id===id:!row.is.saved&&row.is.name===cleanName(name)))drop(profile,row);
  put(profile,c,encode(device,id?'s'+id:'t'+(++counter),name),Boolean(id));
  picked.add(mark(profile,c.requester));used.add(mark(profile,c.requester));
 }
 /** Plugged in or out while the card is up (the engine tells only then). */
 function plugged(details,arrived){
  const frame=details?.frame,device=details?.device;if(!frame||!device)return;
  for(const entry of waiting.values())if(entry.frame===frame||frame.frameTreeNodeId!==undefined&&entry.frame.frameTreeNodeId===frame.frameTreeNodeId){
   if(arrived)add(entry,device);else entry.found.delete(device.deviceId);
   entry.asked?.update?.({devices:shown(entry)});
  }
 }
 /** The page itself gave a device back (HIDDevice.forget()): its row goes too. */
 function returned(profile,details){
  const site=origin(details?.origin),device=details?.device;if(!site||!device)return;
  const model=modelOf(device),id=savedId(device);
  for(const row of granted(profile,site))if(row.is.model===model&&(id?row.is.id===id:!row.is.saved))drop(profile,row);
 }

 async function sweep(profile,session,site,models){
  const key=mark(profile,site);if(!picked.has(key)||session.__aciraTor)return;
  sweeping.add(key);// while it runs the engine offers only what it holds itself, so a device saved by its number is not touched
  try{for(let turn=0;turn<2;turn++)try{await forget(session,site,models);return;}catch(error){if(turn)console.warn('A device could not be taken back from '+site+': '+(error?.message||error));}}
  finally{sweeping.delete(key);}
 }
 const sessionsOf=profile=>[...attached].filter(item=>item.profile===profile).map(item=>item.ref.deref()).filter(Boolean);
 /** Devices taken back (their rows are gone, or go here): the site loses them at once. Its open pages are loaded again, because a connection a page already has open outlives the permission.
  *  `closing`: Acira is on its way out with no page left, and what the engine holds ends with it: only the rows go (the hidden page would count as new activity in the exit clean-up). */
 function takenBack(profile,gone,closing=false){
  const sites=new Map();
  for(const row of gone){const is=parseDevice(row.permission);if(!is)continue;
   for(const same of granted(profile,row.requester))if(same.is.model===is.model&&same.is.saved===is.saved&&(!is.saved||same.is.id===is.id))drop(profile,same);
   if(!sites.has(row.requester))sites.set(row.requester,new Set());sites.get(row.requester).add(is.model);}
  if(closing)return Promise.resolve([]);
  const work=[];
  for(const [site,models] of sites){const key=mark(profile,site);if(!used.has(key))continue;
   for(const session of sessionsOf(profile))work.push(sweep(profile,session,site,[...models]).then(()=>{for(const wc of at(session,site))later(()=>{try{if(!wc.isDestroyed()&&sitesOf(wc).has(site))wc.reload();}catch{/* gone */}},RELOAD_MS);}));
   if(!granted(profile,site).length)used.delete(key);}
  return Promise.all(work);
 }
 /** Every device of one site (as the asker or the page around it), or of the whole profile. */
 const takeBack=(profile,site)=>takenBack(profile,rows(profile).filter(row=>!site||row.requester===site||row.embedder===site));

 /** An agent run took this tab: a card waiting there goes, what the engine holds by itself for its sites is given up, and a page that may have a device open is loaded again.
  *  Null when there is nothing to do, which is every ordinary tab. */
 function agentTook(wc){
  const session=wc?.session,profile=session&&profiles.get(session);if(!profile||wc.isDestroyed())return null;
  waiting.get(wc)?.asked?.cancel?.();
  const giveUp=site=>{const own=granted(profile,site).filter(row=>!row.is.saved);for(const row of own)drop(profile,row);return own.length?sweep(profile,session,site,[...new Set(own.map(row=>row.is.model))]):null;};
  if(!watched.has(wc)&&typeof wc.on==='function'){watched.add(wc);wc.on('did-start-navigation',(event,url,inPlace)=>{if(event?.isSameDocument??inPlace)return;const site=origin(event?.url||url);if(site&&picked.has(mark(profile,site))&&agentHolds(wc))void giveUp(site);});}
  const sites=[...sitesOf(wc)].filter(site=>used.has(mark(profile,site)));if(!sites.length)return null;
  return Promise.all(sites.map(giveUp)).then(()=>{try{if(!wc.isDestroyed())wc.reload();}catch{/* gone */}});
 }

 function attach(session,profile){
  profiles.set(session,profile);for(const item of [...attached])if(!item.ref.deref())attached.delete(item);attached.add({ref:new WeakRef(session),profile});
  if(typeof session.on!=='function')return;
  session.on('select-hid-device',(event,details,callback)=>{void select(session,profile,event,details,callback);});
  session.on('hid-device-added',(_event,details)=>plugged(details,true));
  session.on('hid-device-removed',(_event,details)=>plugged(details,false));
  session.on('hid-device-revoked',(_event,details)=>returned(profile,details));
 }
 /** A private window closed: its session goes with it, so nothing is opened in it any more. */
 function closed(profile){for(const set of [picked,used,sweeping])for(const key of [...set])if(key.startsWith(profile+'|'))set.delete(key);for(const item of [...attached])if(item.profile===profile)attached.delete(item);}
 return {attach,mayAsk,allows,takenBack,takeBack,agentTook,closed};
}
module.exports={createDeviceAccess,parseDevice,secureOrigin,linuxRefuses,forgetInEngine,cleanName,PREFIX};
