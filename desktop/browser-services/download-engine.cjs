'use strict';
const {t}=require('./tx.cjs');
const path=require('node:path'),fs=require('node:fs'),{execFile}=require('node:child_process'),{randomUUID}=require('node:crypto'),{nextFreePath,saveContext,saveStart,savedIn}=require('../download-preferences.cjs');
const httpURL=value=>{try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}};
/* Windows also runs .hta .msc .pif .scf .wsh .chm .inf, ClickOnce (.application .appref-ms), shell links (.library-ms .settingcontent-ms .searchconnector-ms), installers (.msp .appxbundle .msixbundle), script parts (.ws .wsc .sct), troubleshooters (.diagcab), Excel add-ins (.xll), Java Web Start (.jnlp) and mounts disk images (.iso .img .vhd .vhdx) on a double-click. */
const dangerous=name=>/\.(?:exe|msi|msix|appx|com|bat|cmd|ps1|vbs|vbe|js|jse|wsf|scr|cpl|reg|lnk|url|sh|desktop|app|pkg|dmg|mpkg|command|tool|terminal|workflow|action|scpt|scptd|applescript|jar|hta|msc|pif|scf|wsh|chm|inf|application|appref-ms|library-ms|settingcontent-ms|searchconnector-ms|iso|img|vhd|vhdx|msp|appxbundle|msixbundle|ws|wsc|sct|diagcab|xll|jnlp)$/i.test(name);
/** Windows only: a finished download carries the Zone.Identifier stream (mark of the web) so SmartScreen and Office treat it as coming from the internet. This only fills a gap and never replaces a mark that is there. Zone 3 and no address, so a private download leaves no address on disk. */
function markOfTheWeb(file,platform=process.platform,fileSystem=fs){if(platform!=='win32'||typeof file!=='string'||!file||!fileSystem.existsSync(file))return false;try{const stream=file+':Zone.Identifier';try{if(String(fileSystem.readFileSync(stream,'utf8')).includes('ZoneId='))return false;}catch{/* no stream yet */}fileSystem.writeFileSync(stream,'[ZoneTransfer]\r\nZoneId=3\r\n');return true;}catch{return false;}}
/** macOS: the same for Gatekeeper. Chromium has its quarantine service mark a download, and Electron doesn't run it, so a finished download gets the com.apple.quarantine mark here: flags 0081 (downloaded, plus the bit LaunchServices always sets; not 0002, which says a sandboxed app wrote it, nor 0040, which says the person already approved it), the time, and Acira Browser as the agent. Like ZoneId=3 it carries no address and no event id: Chromium keeps the addresses in LaunchServices' quarantine log and Spotlight's "Where from", and Gatekeeper needs neither. A mark that is there is kept; a listing that fails or times out (heavy disk use) doesn't stop the mark. */
const xattr=args=>new Promise((resolve,reject)=>execFile('/usr/bin/xattr',args,{timeout:5000},(error,stdout)=>error?reject(error):resolve(String(stdout))));
function quarantine(file,{platform=process.platform,run=xattr,now=Date.now}={}){if(platform!=='darwin'||typeof file!=='string'||!path.isAbsolute(file))return Promise.resolve(false);return run([file]).then(names=>names.split(/\r?\n/).includes('com.apple.quarantine'),()=>false).then(marked=>marked?false:run(['-w','com.apple.quarantine',`0081;${Math.floor(now()/1000).toString(16).padStart(8,'0')};Acira Browser;`,file]).then(()=>true)).catch(()=>false);}
/** A file still held (on Windows an antivirus scan holds a just-finished file for a moment) is tried again for about 2 s. */
const held=error=>['EBUSY','EPERM','EACCES'].includes(error?.code),retry=async(step,tries)=>{for(let attempt=1;;attempt++){try{return await step();}catch(error){if(!held(error)||attempt>=tries)throw error;await new Promise(resolve=>setTimeout(resolve,250));}}};
/** Another drive is a copy, made under a short temporary name in the target folder (a long name plus a suffix can be too long for the file system) and renamed into place: a full disk, an unplugged drive or a quit part-way never leaves a cut-short file under the real name, nor removes a file the person chose to replace. A held rename of the new copy is tried again without copying again; the temporary file goes only when the move is given up. Once the copy is in place the move has worked, even if the source is still held (it is staging's, emptied later). */
async function copyAcross(from,to,tries){const temp=path.join(path.dirname(to),`.${randomUUID().slice(0,8)}.crdownload`);try{await retry(async()=>{await fs.promises.rm(temp,{force:true});await fs.promises.copyFile(from,temp,fs.constants.COPYFILE_EXCL);},tries);await retry(()=>fs.promises.rename(temp,to),tries);}catch(error){await fs.promises.rm(temp,{force:true}).catch(()=>{});throw error;}await fs.promises.unlink(from).catch(()=>{});}
async function moveFile(from,to,tries=8){await fs.promises.mkdir(path.dirname(to),{recursive:true});let across=false;await retry(()=>fs.promises.rename(from,to).catch(error=>{if(error.code!=='EXDEV')throw error;across=true;}),tries);if(across)await copyAcross(from,to,tries);}
const modified=file=>{try{return file?fs.statSync(file).mtimeMs:undefined;}catch{return undefined;}};
/** A long name in a toast or a message: the start and the end, with the middle left out. */
/* by characters, not UTF-16 units: a cut inside an emoji left two halves that show as "�" */
const clipName=text=>{const chars=Array.from(String(text));return chars.length>56?chars.slice(0,28).join('')+'…'+chars.slice(-24).join(''):String(text);};
const read=(item,method,fallback)=>{try{return item[method]();}catch{return fallback;}};

/** Native-selected paths and engine validators stay in main; private recovery is memory-only. */
function createDownloads({onStart=()=>{},onPageDownload=()=>{},dialog,shell,app,getOwner,askSite,preferences,rescue=require('./navigation-rescue.cjs').shared,torWarning=()=>false,journalPath=path.join(app.getPath('userData'),'download-recovery.json'),now=Date.now,platform=process.platform,interruptedAfter=10000}){
 const active=new Map(),attached=new WeakSet(),recoveries=new Map(),pending=new WeakMap(),bursts=new Map(),observers=new Set(),expected=new WeakMap(),clicked=new WeakSet(),dropped=new Set(),seen=new Set(),bornAt=Date.now();let lastPersist=0,quitting=false;
 /* While the Save dialog (or the several-files question) is open, a transfer is parked here, paused, under a short name of its own (its real name is kept beside it: a long name inside this folder can be too long for the file system). */
 const stagingRoot=path.join(path.dirname(journalPath),'download-staging'),stagedIn=file=>typeof file==='string'&&path.dirname(path.dirname(file))===stagingRoot?path.dirname(file):null;
 /* Downloads of one name that start together: the first file isn't on disk yet when the next one picks its name, so names handed out and still running count as taken (the file systems Acira runs on ignore letter case). */
 const sameFile=(a,b)=>process.platform==='linux'?a===b:a.toLowerCase()===b.toLowerCase(),inFlight=file=>[...active.values()].some(e=>e.target&&sameFile(e.target,file));
 const destination=(name,folder)=>folder?nextFreePath(folder,name,inFlight):preferences?preferences.destination(name,{taken:inFlight}):nextFreePath(app.getPath('downloads'),name,inFlight);
 /* The Save dialog starts where the last one was answered (else in the download folder) and suggests a name no other download is about to use (the dialog itself only asks about files already on disk). */
 const suggest=(name,owner)=>{const folder=saveStart(preferences,saveContext(owner),()=>app.getPath('downloads'));try{return nextFreePath(folder,name,inFlight);}catch{return path.join(folder,name);}};
 /* Every Save dialog this engine opens for a page: its answer is where the next one starts (a private, Tor or secured session's answer stays in memory). */
 const asking=owner=>({showSaveDialog:async(window,options)=>savedIn(preferences,saveContext(owner),await dialog.showSaveDialog(window,options))});
 /* A finished file's quarantine mark (macOS) is written beside its Ready row; opening or dragging the file waits for it, so nothing opens it unmarked. */
 const marking=new Map(),markDownloaded=file=>{markOfTheWeb(file);const mark=quarantine(file).finally(()=>{if(marking.get(file)===mark)marking.delete(file);});marking.set(file,mark);};
 /* chrome.downloads (ext-api/downloads): observers hear every ordinary download's records before the Downloads page does; expected holds the downloads an extension asked for, matched to their will-download by address. */
 const emit=event=>{for(const observer of [...observers])try{observer(event);}catch{}};
 try{if(fs.statSync(journalPath).size<4*1024*1024){const saved=JSON.parse(fs.readFileSync(journalPath,'utf8'));for(const entry of saved.entries||[])if(entry&&typeof entry.id==='string'&&typeof entry.profileId==='string'&&!entry.profileId.startsWith('private-')&&path.isAbsolute(entry.path||'')&&Array.isArray(entry.urlChain)&&entry.urlChain.length>0&&entry.urlChain.every(httpURL))recoveries.set(entry.id,entry);}}catch{}
 function persist(force=false){if(!force&&now()-lastPersist<1000)return;lastPersist=now();fs.mkdirSync(path.dirname(journalPath),{recursive:true});const entries=[...recoveries.values()].filter(e=>!e.private).slice(-500);fs.writeFileSync(journalPath+'.tmp',JSON.stringify({version:1,entries}));fs.renameSync(journalPath+'.tmp',journalPath);}
 /** A transfer stopped half-way by a crash left its bytes under the real file name. Cancel deletes them, but only while the file is still that partial one: its size known, at least what was received and less than the whole, last written no earlier than the journal saw it (2 s for FAT's clock), and before this start or by a transfer of this run. With no size known a complete file can't be told from a partial one, so it is kept. A parked transfer's file is staging's own and goes with its folder. */
 const discardPartial=entry=>{const staged=stagedIn(entry.path);if(staged){try{fs.rmSync(staged,{recursive:true,force:true});}catch{}return;}try{const file=fs.statSync(entry.path);if(file.isFile()&&entry.length>0&&file.size>=(entry.offset||0)&&file.size<entry.length&&file.mtimeMs>=(entry.modifiedAt??entry.startedAt??0)-2000&&(Math.floor(file.mtimeMs)<=bornAt||seen.has(entry.id)))fs.unlinkSync(entry.path);}catch{/* already gone */}};
 const canRecover=entry=>{try{return !!entry&&entry.offset>0&&entry.length>entry.offset&&fs.statSync(entry.path).isFile()&&fs.statSync(entry.path).size>=entry.offset;}catch{return false;}};
 /** A transfer held behind the "several files" question was never allowed: what it wrote goes, complete or not, while it is still its file (written after it started and before this start, no bigger than it). */
 const discardHeld=entry=>{if(stagedIn(entry.path))return discardPartial(entry);try{const file=fs.statSync(entry.path);if(file.isFile()&&!(entry.length>0&&file.size>entry.length)&&file.mtimeMs>=(entry.startedAt??0)-2000&&Math.floor(file.mtimeMs)<=bornAt)fs.unlinkSync(entry.path);}catch{/* already gone */}};
 /* A clean quit (keepForQuit, below) leaves each running transfer's partial under a second name beside it, because Chromium deletes its own name when it cancels at shutdown. The first thing a start does is put it back, so the journal finds the bytes where it expects them and Resume goes on from there. Only a second name this engine made is touched (a hidden .acira-partial file in the same folder as the transfer's file). */
 {let moved=false;const ours=(entry,link)=>typeof link==='string'&&path.isAbsolute(link)&&path.dirname(link)===path.dirname(entry.path)&&/^\.[\w-]{1,40}\.acira-partial$/.test(path.basename(link));
  for(const entry of recoveries.values()){if(!entry.quitLink)continue;const link=entry.quitLink;delete entry.quitLink;moved=true;if(!ours(entry,link))continue;try{if(fs.existsSync(entry.path))fs.rmSync(link,{force:true});else fs.renameSync(link,entry.path);}catch{/* the bytes stay where they are; Resume is offered only if they are where the journal says */}}
  if(moved)try{persist(true);}catch{}}
 /* At every start: held transfers' files go, and so do parked ("Ask where") transfers that can't be resumed; staging keeps only the folders of transfers the journal can still resume. */
 {let changed=false;for(const entry of [...recoveries.values()])if(entry.held||stagedIn(entry.path)&&!canRecover(entry)){if(entry.held)discardHeld(entry);else discardPartial(entry);recoveries.delete(entry.id);changed=true;}if(changed)try{persist(true);}catch{}}
 try{const keep=new Set([...recoveries.values()].map(entry=>stagedIn(entry.path)).filter(Boolean));if(!keep.size)fs.rmSync(stagingRoot,{recursive:true,force:true});else for(const name of fs.readdirSync(stagingRoot)){const folder=path.join(stagingRoot,name);if(!keep.has(folder))fs.rmSync(folder,{recursive:true,force:true});}}catch{}
 const userActed=tabId=>{for(const key of [...bursts.keys()])if(key.endsWith('|'+tabId))bursts.delete(key);};
 function attach(session){if(attached.has(session))return;attached.add(session);/* WP-A (SC-11): a download that starts in a tab an agent run owns is refused while a quarantine trial holds it, and when it is an executable (file name, Content-Disposition name or MIME type) unless the person approved it: agent/quarantine-trial.cjs `gate.download`. The attempt is recorded there. */session.on('will-download',async(event,item,wc)=>{
  try{const gate=globalThis[Symbol.for('acira.agent-egress-gate-v1')];if(gate&&wc&&gate.download(wc,item)?.deny){event.preventDefault();return;}}catch{/* the gate answers deny itself when it breaks on a tab it knows is an agent's */}
  /* 13.2 safety net (navigation-rescue.cjs): a fresh tab's ordinary page or image that turned into a download nobody asked for is loaded as a page instead, once. */
  if(wc&&typeof wc.isDestroyed==='function'&&!wc.isDestroyed()){const url=read(item,'getURL','');let tabUrl='';try{tabUrl=wc.getURL();}catch{}if(rescue.shouldRescue({url,mime:read(item,'getMimeType',''),disposition:read(item,'getContentDisposition',''),tabUrl,wcId:wc.id})){event.preventDefault();setImmediate(()=>{try{if(!wc.isDestroyed())void wc.loadURL(url).catch(()=>{});}catch{}});return;}}
  const recovering=!wc&&(pending.get(session)||[]).find(e=>e.path===read(item,'getSavePath',''));
  if(recovering)pending.set(session,(pending.get(session)||[]).filter(e=>e!==recovering));
  else try{onStart();}catch{}/* Beta 14: one download started (usage schema 4 counts that it happened, never what) */
  const claimed=!recovering&&!wc?takeExpected(session,item):null,owner=recovering?.owner||claimed?.owner||getOwner(wc);if(!owner){event.preventDefault();return;}
  /* 14.7: a page's download has been taken (main closes a pop-up window that was opened only to hand it over, as Chrome does). */
  if(wc&&!recovering)try{onPageDownload(wc);}catch{}
  const id=recovering?.id||'download-'+randomUUID(),profileId=owner.profileId,startedAt=recovering?.startedAt||now();if(claimed)claimed.begin(id);let announced=!!recovering,ended,ext=claimed?.request.extension;let selectedPath=recovering?.path,finalPath=recovering?.finalPath,settle=()=>{},answered=recovering?null:new Promise(resolve=>{settle=resolve;}),saveFailed=false,rescued=null,last=0,lastStatus='',terminal=false,startedToast=false,endedToast=false;seen.add(id);
  const testDir=process.env.ACIRA_BROWSER_TEST_DOWNLOAD_DIR,testRoot=process.env.ACIRA_BROWSER_TEST_DATA,validTest=!!(testDir&&testRoot&&path.resolve(testDir).startsWith(path.resolve(testRoot)+path.sep));
  /* A download starting says so with Show (opens the panel), finishing with Open, failing with Retry. A private transfer never offers Retry: it would run in the ordinary session. */
  let stallTimer=null,stalledToast=false; // see watchStall
  const clip=clipName,announce=status=>{if(typeof owner.toast!=='function')return;const name=clip(path.basename(finalPath||selectedPath||entry.name||read(item,'getFilename','Download')));
   if(status==='Downloading'&&!recovering&&!startedToast){startedToast=true;owner.toast(t('dl.started',{name}),{group:'download:'+id,tone:'info',action:{label:t('dl.show'),command:{type:'ui.open',panel:'downloads'}}});}
   else if(status==='Ready'&&!endedToast){endedToast=true;owner.toast(rescued?t('dl.moveFailed',{name,folder:path.basename(path.dirname(rescued))}):t('dl.done',{name}),{group:'download:'+id,...(rescued?{tone:'error'}:{}),action:{label:t('dl.open'),command:{type:'download.act',id,command:'open'}}});}
   else if(status==='Interrupted'&&terminal&&!endedToast&&!stalledToast){endedToast=true;const again=!owner.private&&!profileId.startsWith('private-')&&httpURL(read(item,'getURL',''));owner.toast(t(saveFailed?'dl.saveFailed':'dl.failed',{name}),{group:'download:'+id,tone:'error',...(again?{action:{label:t('dl.retry'),command:{type:'download.act',id,command:'retry'}}}:{})});}};
  // Private tabs keep an ephemeral engine/session owner but expose controls in their containing browser profile.
  const entry={item,profileId,recordProfileId:owner.recordProfileId||profileId,owner,session,pending:!recovering,replace:recovering?.replace,...(recovering?.finalPath?{target:recovering.finalPath}:{}),speedAt:now(),speedBytes:0,speed:0};active.set(id,entry);
  const others=file=>[...active.values()].some(e=>e!==entry&&e.target&&sameFile(e.target,file));
  /* The recovery journal's entry: where the bytes are and when they were last written, so a crash can be resumed or cleaned up. A transfer still waiting on the "several files" question is marked held. */
  const keep=(status,force)=>{const url=read(item,'getURL',''),recovery={id,profileId,private:!!owner.private||profileId.startsWith('private-'),path:selectedPath,finalPath,urlChain:read(item,'getURLChain',[url]),mimeType:read(item,'getMimeType',''),offset:read(item,'getReceivedBytes',0),length:read(item,'getTotalBytes',0),lastModified:read(item,'getLastModifiedTime',''),eTag:read(item,'getETag',''),startedAt,status,modifiedAt:modified(selectedPath),...(entry.replace?{replace:true}:{}),...(entry.pending&&!entry.allowed&&!recovering?{held:true}:{})};
   if(selectedPath&&httpURL(url)&&!saveFailed&&!['Ready','Cancelled'].includes(status))recoveries.set(id,recovery);else if(saveFailed||['Ready','Cancelled'].includes(status))recoveries.delete(id);
   try{persist(force);}catch{owner.toast(t('dl.recoveryNotSaved'));}return recovery;};
  const update=(status,force=false,quiet=false)=>{
   if(!force&&status===lastStatus&&now()-last<150)return;last=now();lastStatus=status;const receivedBytes=read(item,'getReceivedBytes',0),totalBytes=read(item,'getTotalBytes',0),measured=now(),dt=measured-entry.speedAt;if(dt>=700){const rate=Math.max(0,(receivedBytes-entry.speedBytes)*1000/dt);entry.speed=entry.speed?entry.speed*.6+rate*.4:rate;entry.speedAt=measured;entry.speedBytes=receivedBytes;}const flowing=!terminal&&!read(item,'isPaused',false)&&entry.speed>0,speed=flowing?Math.round(entry.speed):0,eta=flowing&&totalBytes>receivedBytes?Math.ceil((totalBytes-receivedBytes)/entry.speed):undefined,url=read(item,'getURL',''),paused=read(item,'isPaused',false),resumable=read(item,'canResume',false);
   const recovery=keep(status,force);entry.status=status;if(entry.forgotten)return;
   if(terminal&&!ended)ended=now();const chain=read(item,'getURLChain',[url]),extra={mime:read(item,'getMimeType',''),originalUrl:chain.length>1?chain[0]:undefined,endedAt:terminal?ended:undefined,updatedAt:now(),...(ext?{byExtensionId:ext.id,byExtensionName:ext.name}:{}),...(owner.tor?{tor:true}:{})};
   const shown={type:'download',tabId:owner.tabId,id,browserProfileId:profileId,name:path.basename(finalPath||selectedPath||'')||entry.name||read(item,'getFilename','Download'),path:finalPath||selectedPath||'',receivedBytes,totalBytes,startedAt,url,speed,eta,size:totalBytes>0?`${Math.round(receivedBytes/1024)} / ${Math.round(totalBytes/1024)} KB`:`${Math.round(receivedBytes/1024)} KB`,status,canPause:!terminal&&!entry.pending&&!paused,canResume:!terminal&&!entry.pending&&resumable,canCancel:!terminal,canRetry:terminal&&!!httpURL(url)&&!recovery.private,dangerous:dangerous(finalPath||selectedPath||entry.name||read(item,'getFilename','')),...extra};
   if(observers.size&&!owner.private&&!profileId.startsWith('private-')){const type=announced?'changed':'created';announced=true;emit({type,profileId,record:shown});}
   if(quiet)return;/* told to extensions only: the row and the toast wait for the destination */
   owner.record(shown);
   announce(status);
  };
  entry.update=update;entry.keep=keep;/* Cancel while the destination is still being chosen (the Save dialog, an extension's suggestion): a small file has already arrived, so cancelling the transfer is no-op; the answer is what decides, so it is cancelled too */entry.cancelAnswer=()=>settle({canceled:true});
  /* A disk that filled up, a drive that went away, a server that stopped answering: Chromium keeps the transfer, interrupted and resumable, and Electron says nothing about why, so the row read "Interrupted" with no word and no toast (the failure toast waited for a transfer that is over). What is told is the fact: still interrupted interruptedAfter later (Chromium's own quick retries have had their turn), once for each interruption, with Resume. A transfer the person paused, or one that moves again, says nothing. */
  const watchStall=state=>{
   if(state==='progressing'){clearTimeout(stallTimer);stallTimer=null;stalledToast=false;return;}
   if(state!=='interrupted'||read(item,'isPaused',false)||stallTimer!==null||stalledToast)return;
   stallTimer=setTimeout(()=>{stallTimer=null;if(terminal||quitting||entry.status!=='Interrupted'||typeof owner.toast!=='function')return;stalledToast=true;const name=clip(path.basename(finalPath||selectedPath||entry.name||read(item,'getFilename','Download')));owner.toast(t('dl.failed',{name}),{group:'download:'+id,tone:'error',...(read(item,'canResume',false)?{action:{label:t('dl.resume'),command:{type:'download.act',id,command:'resume'}}}:{})});},interruptedAfter);stallTimer.unref?.();
  };
  item.on('updated',(_event,state)=>{update(read(item,'isPaused',false)?'Paused':state==='interrupted'?'Interrupted':'Downloading');watchStall(state);});
  item.once('done',async(_event,state)=>{terminal=true;clearTimeout(stallTimer);delete entry.target;if(quitting&&state!=='completed'){/* the cancel Chromium makes as the browser shuts down is not the person's Cancel: the journal keeps what keepForQuit left in it */active.delete(id);return;}/* its name is on disk now (or given up): no longer held for it */let landed=read(item,'getSavePath','');const parked=stagedIn(landed);
   /* Pausing holds back what is still to come, not what has already arrived: a small file can finish while the Save dialog or the "several files" question is still open. It waits for the answer: Cancel or Block deletes it, wherever it was written; otherwise it goes where the answer says. */
   if(state==='completed'&&entry.pending&&answered){const answer=await answered;if(answer.canceled){state='cancelled';if(!parked&&landed)try{fs.rmSync(landed,{force:true});}catch{}}else if(parked)finalPath=answer.filePath;}
   /* A parked transfer moves to the answer now: a file that appeared there after the answer (another download, another program) keeps its place and this one takes the next free name; one that was there when the person answered was confirmed in the dialog and is replaced. If the place can't take it, the download folder does and the toast says so. If neither can, the download failed (Retry), like Chrome's "Failed": nothing is left pointing into staging. */
   if(parked&&state==='completed'){const wanted=finalPath||destination(entry.name||path.basename(landed),validTest?testDir:undefined),target=finalPath&&(fs.existsSync(wanted)&&!entry.replace||others(wanted))?nextFreePath(path.dirname(wanted),path.basename(wanted),others):wanted;
    try{entry.target=target;await moveFile(landed,target);landed=target;}catch{delete entry.target;try{const fallback=destination(path.basename(target),validTest?testDir:undefined);entry.target=fallback;await moveFile(landed,fallback);landed=rescued=fallback;}catch{saveFailed=true;state='interrupted';}}
    delete entry.target;selectedPath=saveFailed?target:landed;finalPath=undefined;}
   if(state==='completed')markDownloaded(landed);
   if(parked&&(state==='cancelled'||saveFailed||state==='completed'))try{fs.rmSync(parked,{recursive:true,force:true});}catch{}
   update(state==='completed'?'Ready':state==='cancelled'?'Cancelled':'Interrupted',true);active.delete(id);});
  try{
   if(!recovering){item.pause();if(validTest)fs.mkdirSync(testDir,{recursive:true});
    /* R3-38: a secured workspace's file never lands silently in the normal Downloads folder: always ask where. *//* Beta 14 (D2): a download the person chose with "Save … as…" asks where, whatever the setting says (in a test run only when a rig has put its dialog stand-in in place: globalThis.__aciraSaveDialogQa). *//* 14.9: a file Acira made from the page is offered under the name Chromium gives it (a video frame: videoframe_<ms>.png; navigation-rescue.cjs markSaveAs), read before takeSaveAs forgets it */const hinted=!recovering&&!claimed&&typeof rescue.nameFor==='function'?rescue.nameFor([...read(item,'getURLChain',[]),read(item,'getURL','')]):null;const forced=!recovering&&!claimed&&typeof rescue.takeSaveAs==='function'&&rescue.takeSaveAs([...read(item,'getURLChain',[]),read(item,'getURL','')]),testAsk=validTest&&forced&&globalThis.__aciraSaveDialogQa===true;
    const direct=!validTest&&preferences&&!preferences.get().askWhere&&!profileId.startsWith('private-secured-')&&!forced;
    /* "Ask where to save each file" is for an extension's chrome.downloads too, whatever its saveAs says: Chromium's DownloadTargetDeterminer::NeedsConfirmation asks for them like for a page's (13.8 saved them into the folder without a word). */const claimedAsks=Boolean(claimed)&&!validTest&&Boolean(preferences)&&!direct;
    /* Electron reads the save path once, right after this handler returns: a path set later is reported by getSavePath() but the file is written where the first one said, and with no path Electron opens a second Save panel of its own and waits on it (Electron 44). So a path is set now: the real one when no answer is needed, else a staging file the transfer is parked in, paused, and moved from to the answer when it finishes. */
    const asker=recovering?null:filenameAsker(profileId,owner),name=entry.name=path.basename(hinted||read(item,'getFilename','')||'download'),early=claimed||asker?null:validTest&&!testAsk?destination(name,testDir):direct?destination(name):null;
    if(early){entry.target=selectedPath=early;item.setSavePath(early);}
    else if(!claimed||asker||claimedAsks||claimed.request.saveAs||claimed.request.conflictAction==='prompt')try{const stage=path.join(stagingRoot,id.slice(-8)),extension=path.extname(name);fs.mkdirSync(stage,{recursive:true});item.setSavePath(path.join(stage,'download'+(/^\.[\w-]{1,16}$/.test(extension)?extension:'')));}catch{/* no room to park it: the answer is still tried */}
    /* An extension's own pop-up or side panel is not a tab: it has a limiter of its own, and the person's click in it ends a burst, as a click in a page does. */if(owner.limiterKey&&wc&&!clicked.has(wc)&&typeof wc.on==='function'){clicked.add(wc);wc.on('input-event',(_event,input)=>{if(input.type==='mouseDown'||input.type==='rawKeyDown'||input.type==='touchStart')userActed(owner.limiterKey);});}
    const burstKey=profileId+'|'+(owner.limiterKey||owner.tabId),prior=claimed?0:bursts.get(burstKey);if(!claimed)bursts.set(burstKey,now());if(prior&&now()-prior<10000){/* Held behind the question, a transfer with its real path is in the journal as held, so what a crash leaves there goes at the next start. */if(early)keep('Paused',true);const allowedMany=askSite?await askSite(profileId,wc,{message:t('dl.manyMessage'),detail:t('dl.manyDetail')}):false;if(!allowedMany){settle({canceled:true});item.cancel();owner.toast(t('dl.blockedRepeat'));return;}/* Allowed: no longer held (a transfer that stopped meanwhile stays resumable). */entry.allowed=true;if(early&&terminal)keep(lastStatus,true);}
    /* The extensions that listen are told the download exists, then asked for a name; the transfer waits (parked, paused) until they have all answered or their time is up. A suggestion is only ever a path inside the download folder, and "ask where to save" still asks. */
    let suggestion=null;
    if(asker){if(!announced)update('Downloading',true,true);const chain=read(item,'getURLChain',[]),folder=validTest?testDir:preferences?.get().folder||app.getPath('downloads');let tentative=path.join(folder,name);/* 13.8: the name an extension is asked about is the one Chromium generated from the response (ChromeDownloadManagerDelegate::NotifyExtensions: virtual_path.BaseName()), never the folder or name the download's own creator asked for: that one is the lowest-priority suggestion and is only used when no listener answers (downloads_api.cc ExtensionDownloadsEventRouterData::BeginFilenameDetermination) */suggestion=await Promise.resolve().then(()=>asker.determine({id,browserProfileId:profileId,url:read(item,'getURL',''),originalUrl:chain.length>1?chain[0]:undefined,mime:read(item,'getMimeType',''),totalBytes:read(item,'getTotalBytes',0),receivedBytes:read(item,'getReceivedBytes',0),startedAt,status:'Downloading',path:tentative,...(ext?{byExtensionId:ext.id,byExtensionName:ext.name}:{})})).catch(()=>null);}
    const suggested=suggestion&&(suggestion.filename||suggestion.conflictAction)?suggestion:null,plain=()=>validTest&&!testAsk?{canceled:false,filePath:destination(name,testDir)}:direct?{canceled:false,filePath:destination(name)}:asking(owner).showSaveDialog(owner.window,{title:t('dl.saveTitle'),defaultPath:suggest(name,owner)});
    /* A suggestion that cannot be written (a folder name over the file system's limit, a folder that is already a file) is dropped: the download goes on with its own name instead of failing for it. */
    const selected=claimed?await claimed.destination({item,owner,dialog:asking(owner),preferences,app,t,testDir:validTest?testDir:null,suggestion:suggested,ask:claimedAsks}).catch(error=>{if(!suggested)throw error;return claimed.destination({item,owner,dialog:asking(owner),preferences,app,t,testDir:validTest?testDir:null,suggestion:null,ask:claimedAsks});}):early?{canceled:false,filePath:early}:suggested?await require('./ext-api/downloads/destination.cjs').chooseDestination({item,owner,dialog:asking(owner),preferences,app,t,testDir:validTest?testDir:null,request:{...(suggested.filename?{filename:suggested.filename}:{}),conflictAction:suggested.conflictAction||'uniquify',saveAs:!validTest&&!direct}}).catch(()=>plain()):await plain();
    /* The answer: a file already on disk was confirmed in the dialog (replace it), unless another download is still writing it; a name another download is about to use or still writing gets the next free one. */
    const replace=!early&&!!selected.filePath&&fs.existsSync(selected.filePath)&&!others(selected.filePath),chosen=selected.canceled||!selected.filePath?null:early||(!replace&&others(selected.filePath)?nextFreePath(path.dirname(selected.filePath),path.basename(selected.filePath),others):selected.filePath);
    if(chosen&&!early){entry.target=chosen;entry.replace=replace;}
    settle(chosen?{canceled:false,filePath:chosen}:{canceled:true});if(terminal)return;if(!chosen){item.cancel();return;}
    if(stagedIn(read(item,'getSavePath','')))[selectedPath,finalPath]=[item.getSavePath(),chosen];else if(!early){selectedPath=chosen;item.setSavePath(selectedPath);}
   }
   // createInterruptedDownload initializes the item after will-download returns.
   // Resuming synchronously inside that event is ignored by Chromium44.
   if(recovering)await new Promise(setImmediate);
   if(terminal)return;entry.pending=false;update('Downloading',true);item.resume();
  }catch(error){settle({canceled:true});try{item.cancel();}catch{}active.delete(id);owner.toast(t('dl.notSaved',{reason:error.message}));}
 });}
 /* chrome.downloads.onDeterminingFilename: extensions that listen are asked for a name before the file gets one. Never for a private, Tor or secured download (the extension API never sees those either), nor for one that is only being resumed. */
 const filenameAsker=(profileId,owner)=>{if(owner.private||String(profileId).startsWith('private-'))return null;try{const found=require('./ext-api/downloads/host.cjs').determiner(profileId);return found&&found.listening()?found:null;}catch{return null;}};
 /* 13.8: the item's address is Chromium's own spelling and an extension's request is Node's: they are paired the way Chromium writes an address (ext-api/downloads/pairing.cjs), not by string equality (a `|` in a path was never matched and the download was cancelled as a stray). */
 function takeExpected(session,item){const queue=expected.get(session)||[],chain=read(item,'getURLChain',[]),wanted=[chain[0],read(item,'getURL',''),chain[chain.length-1]].filter(Boolean),index=require('./ext-api/downloads/pairing.cjs').indexOf(queue,wanted);if(index<0)return null;const [entry]=queue.splice(index,1);clearTimeout(entry.timer);return entry;}
 /** chrome.downloads.download: starts the transfer in the profile's session (its cookies, proxy and filters apply) and answers the record id once the response has started. */
 function startExtension({session,url,headers,owner,request,timeout=60000}){return new Promise((resolve,reject)=>{let href;try{href=new URL(url).href;}catch{reject(new Error('Invalid URL'));return;}const queue=expected.get(session)||[];expected.set(session,queue);
  const forget=()=>{const at=queue.indexOf(entry);if(at>=0)queue.splice(at,1);},entry={href,keys:require('./ext-api/downloads/pairing.cjs').keysOf(href),owner,request,begin:resolve,destination:details=>require('./ext-api/downloads/destination.cjs').chooseDestination({...details,request:{...request,...(details.suggestion?.filename?{filename:details.suggestion.filename}:{}),...(details.suggestion?.conflictAction?{conflictAction:details.suggestion.conflictAction}:{}),...(details.ask?{saveAs:true}:{})}}),timer:setTimeout(()=>{forget();reject(new Error('NETWORK_FAILED'));},timeout)};entry.timer.unref?.();queue.push(entry);
  try{session.downloadURL(url,headers&&Object.keys(headers).length?{headers}:undefined);}catch(error){clearTimeout(entry.timer);forget();reject(error);}});}
 /** Moves one finished download's file to the Trash. Where the system has no Trash to take it (some Linux set-ups) the person is asked before it is erased for good; anywhere else a failure is a plain error and the file stays. */
 async function deleteFile(record,context){
  const file=record.path,isFile=()=>{try{return fs.statSync(file).isFile();}catch{return false;}};
  if(record.status!=='Ready'||!file||!isFile())throw new Error(t('dl.fileUnavailable'));
  const name=clipName(record.name||path.basename(file));
  try{await shell.trashItem(file);return {deleted:true,trashed:true,name};}
  catch{
   if(!fs.existsSync(file))return {deleted:true,trashed:true,name};
   if(platform!=='linux')throw new Error(t('dl.deleteFailed',{name}));
   const response=await dialog.showMessageBox(context.owner?.window,{type:'warning',title:t('dl.delete'),message:t('dl.noTrashMessage',{name}),detail:t('dl.noTrashDetail'),buttons:[t('dialog.cancel'),t('dl.deleteForever')],defaultId:0,cancelId:0,site:{centered:true,icon:'trash',tone:'danger'}});
   if(response.response!==1)return {cancelled:true};
   try{await fs.promises.unlink(file);}catch{throw new Error(t('dl.deleteFailed',{name}));}
   return {deleted:true,trashed:false,name};
  }
 }
 async function command(id,action,profileId,records,context={}){
  const record=records.find(r=>r.id===id&&r.browserProfileId===profileId);if(!record)throw new Error(t('dl.otherProfile'));
  if(action==='show'||action==='open'){
   if(record.status!=='Ready'||!record.path||!fs.existsSync(record.path))throw new Error(t('dl.fileUnavailable'));
   await marking.get(record.path);
   if(action==='show'){shell.showItemInFolder(record.path);return {};}
   // A file from a Tor tab opens in another program, outside Tor and outside this browser (Tor Browser's download warning, asked before the file opens until "Got it" is chosen).
   if(record.tor&&torWarning()){const response=await dialog.showMessageBox(context.owner?.window,{type:'warning',title:t('tor.download.openTitle'),message:t('tor.download.title'),detail:t('tor.download.body'),buttons:[t('dialog.cancel'),t('dl.openFile')],defaultId:0,cancelId:0});if(response.response!==1)return {cancelled:true};}
   if(dangerous(record.path)){const response=await dialog.showMessageBox(context.owner?.window,{type:'warning',title:t('dl.openTitle'),message:t('dl.openMessage'),detail:t('dl.openDetail'),buttons:[t('dialog.cancel'),t('dl.openFile')],defaultId:0,cancelId:0});if(response.response!==1)return {cancelled:true};}
   const error=await shell.openPath(record.path);if(error)throw new Error(error);return {};
  }
  /* Delete file: the finished file goes to the Trash (Recycle Bin), where a wrong click can be undone; the caller then takes the row off the list as Remove does. Only this record's own file is ever touched. */
  if(action==='delete')return deleteFile(record,context);
  // A finished download dragged out of its row, in the downloads popup or on the Downloads page (to Explorer or Finder, the desktop, a chat or mail, a page's upload box): the native drag starts here, from the window that sent the request.
  // Only the record's own finished file that is still there; a private or Tor download drags like any other (the same hand-over as Show in folder, which asks nothing either).
  if(action==='drag'){
   if(record.status!=='Ready'||!record.path||!fs.existsSync(record.path))throw new Error(t('dl.fileUnavailable'));
   const sender=context.sender;if(!sender||sender.isDestroyed?.())return {};
   // The quarantine mark and the icon are got together, so the drag begins while the button is still down.
   const [,shown]=await Promise.all([marking.get(record.path),(async()=>{try{return await app.getFileIcon(record.path,{size:'normal'});}catch{return null;}})()]);
   if(sender.isDestroyed?.())return {};
   if(!fs.existsSync(record.path))throw new Error(t('dl.fileUnavailable'));
   const icon=shown&&!shown.isEmpty?.()?shown:require('electron').nativeImage.createFromBitmap(Buffer.alloc(32*32*4,0xc8),{width:32,height:32});
   sender.startDrag({file:record.path,icon});return {};
  }
  const entry=active.get(id);
  if(entry){if(entry.recordProfileId!==profileId)throw new Error(t('dl.otherProfile'));if(action==='cancel'){entry.item.cancel();if(entry.pending&&typeof entry.cancelAnswer==='function')entry.cancelAnswer();return {};}if(entry.pending)throw new Error(t('dl.chooseDestination'));if(action==='pause'){entry.item.pause();entry.update('Paused',true);return {};}if(action==='resume'){if(!entry.item.canResume())throw new Error(t('dl.cannotResume'));entry.item.resume();entry.update('Downloading',true);return {};}throw new Error(t('dl.alreadyActive'));}
  const wc=context.webContents,owner=wc&&!wc.isDestroyed()?getOwner(wc):null;
  if(['resume','retry'].includes(action)&&(!owner||owner.profileId!==profileId))throw new Error(t('dl.openSiteTab'));
  if(action==='retry'){const url=httpURL(record.url);if(!url)throw new Error(t('dl.cannotRetryAddress'));forget([id]);/* The click on Retry is the person's own, not the page's: it never counts toward "wants to download several files" (the card would sit on a website tab out of sight while the person is on the Downloads page, and the row would stay Paused at 0 KB). */userActed(owner.tabId);/* and a save the person asked for: the 13.2 safety net (navigation-rescue.cjs) must not take it for a page that became a download by itself when the source tab is not on a web page (only the New tab page open): the Retry did nothing at all */rescue.expectSave(url);wc.downloadURL(url);return {restarted:true};}
  if(action==='resume'){
   const saved=recoveries.get(id);if(!canRecover(saved)||saved.profileId!==profileId)throw new Error(t('dl.noPartial'));
   const queue=pending.get(wc.session)||[];if(queue.some(e=>e.id===id))throw new Error(t('dl.alreadyResuming'));const pendingEntry={...saved,owner};queue.push(pendingEntry);pending.set(wc.session,queue);
   try{wc.session.createInterruptedDownload({path:saved.path,urlChain:saved.urlChain,mimeType:saved.mimeType,offset:saved.offset,length:saved.length,lastModified:saved.lastModified,eTag:saved.eTag,startTime:saved.startedAt/1000});}catch(error){pending.set(wc.session,queue.filter(e=>e!==pendingEntry));throw error;}return {resuming:true};
  }
  if(action==='cancel'){const saved=recoveries.get(id);recoveries.delete(id);persist(true);if(saved)discardPartial(saved);dropped.add(id);return {cancelled:true};}
  throw new Error(t('dl.noLongerActive'));
 }
 /** Rows that are gone (Retry started a new one; Remove from list, Clear browsing data or an extension's erase took them off the list): their journal entry and address go, and what they left half-written goes (a parked file always; one under its real name only while it is still that partial file). An interrupted transfer Chromium still holds (it could resume) is cancelled quietly, which removes its partial; one still running keeps its own. */
 function forget(ids){let changed=false;for(const id of ids){const entry=active.get(id);if(entry){if(!entry.pending&&entry.status==='Interrupted'){entry.forgotten=true;try{entry.item.cancel();}catch{}}continue;}const saved=recoveries.get(id);if(!saved)continue;recoveries.delete(id);discardPartial(saved);changed=true;}if(changed)try{persist(true);}catch{}}
 /** The quit is certain (main's will-quit: every window is closed). Chromium cancels what is still running when it shuts down, and a cancel deletes the partial file: a download running at Cmd+Q, Quit or Install now
  *  came back Interrupted with Retry from zero (a 6 GB file lost to one quit). A crash never gets that far and leaves the partial, which the journal resumes. So that the partial survives a clean quit too, each
  *  ordinary running transfer (not private, not held behind a question, not parked for the Save dialog) gets a second name for its file, a hard link beside it (no copy, the same volume), and the journal says so;
  *  Chromium's cancel then removes only its own name. The next start puts it back (above) and the row offers Resume. A folder that cannot hold a link (FAT, some shares) keeps today's behaviour for that file. */
 function keepForQuit(){
  quitting=true;let changed=false;
  for(const [id,entry] of active){
   const before=recoveries.get(id);if(!before||before.private||before.held||entry.pending||entry.forgotten)continue;
   try{entry.keep?.(entry.status||'Downloading',false);}catch{}
   const saved=recoveries.get(id);if(!saved)continue;
   let linked=false;
   if(canRecover(saved)){const link=path.join(path.dirname(saved.path),'.'+String(id).replace(/[^\w-]/g,'').slice(-12)+'.acira-partial');try{fs.rmSync(link,{force:true});fs.linkSync(saved.path,link);saved.quitLink=link;linked=true;}catch{/* no hard links here */}}
   if(!linked)recoveries.delete(id); // nothing to resume from: as before, no stale entry is left in the journal
   changed=true;
  }
  if(changed)try{persist(true);}catch{}
  return changed;
 }
 function reconcile(records,profileId){return records.filter(r=>r.browserProfileId===profileId).map(record=>{const entry=active.get(record.id),saved=recoveries.get(record.id),finished=record.status==='Ready',exists=finished&&!!record.path&&fs.existsSync(record.path);return {...record,...(!entry&&dropped.has(record.id)?{status:'Cancelled'}:!entry&&['Downloading','Paused'].includes(record.status)?{status:'Interrupted'}:{}),canPause:!!entry&&!entry.pending&&!read(entry.item,'isPaused',false),canResume:entry?!entry.pending&&!!read(entry.item,'canResume',false):canRecover(saved),canCancel:!!entry||!!saved,canRetry:!entry&&!record.private&&!profileId.startsWith('private-')&&!!httpURL(record.url),canOpen:exists,canShow:exists};});}
 /** Beta 14 R: a file Acira made itself (a page screenshot) lands in the downloads folder under a name no file has, and is listed like any download, through the owner of the page it came from
  * (so a private or Tor page's file carries the same private / tor mark as its downloads and is not kept in the history). Written under a temporary name and put in place without overwriting.
  * In a test run (ACIRA_BROWSER_TEST_DATA) it goes to the test download folder, or to <data>/downloads: never to the real folder. Returns {id,name,path,bytes}.
  * Beta 14 member cards: `mime` is the file's type (a picture unless said). `askWhere` true keeps the "Ask where to save" choice (a secured workspace always asks): the Save dialog opens like a download's, a file the person
  * picks there is replaced (the dialog asked), and Cancel returns null. `askWhere:'always'` (the member card's own Save picture / Save video, founder 17 Nov) opens the dialog every time, whatever that choice is: it starts in the
  * download folder on a name no file has, and a filter for the file's own extension makes the system add it when the person types a name without one (Windows). The screenshot never asks: it is saved and copied in one go.
  * `titleId` is the message id of the dialog's title (a download's "Save download" unless said; the member card says "Save picture" / "Save video", the words of its buttons).
  * A test run never opens a dialog (it would wait for a person), except when a rig has put a stand-in for the dialog in place and says so (globalThis.__aciraSaveDialogQa === true, set from main by the rig). */
 async function saveFile(source,name,data,{mime='image/png',askWhere=false,titleId='dl.saveTitle',into}={}){
  const owner=source&&typeof source.record==='function'?source:getOwner(source);if(!owner)throw new Error(t('screenshot.noPage'));
  if(!(data instanceof Uint8Array)||!data.length)throw new TypeError(t('screenshot.noBytes'));
  const testRoot=process.env.ACIRA_BROWSER_TEST_DATA,testDir=process.env.ACIRA_BROWSER_TEST_DOWNLOAD_DIR;
  /* `into`: a folder the person set for these files (Settings: the screenshots folder): saved there with no dialog, a name no file has. In a test run only a folder inside the test root counts. */
  const target0=typeof into==='string'&&path.isAbsolute(into)&&(!testRoot||path.resolve(into).startsWith(path.resolve(testRoot)+path.sep))?into:undefined;
  const inTest=!!testRoot,folder=target0||(!inTest?undefined:testDir&&path.resolve(testDir).startsWith(path.resolve(testRoot)+path.sep)?testDir:path.join(testRoot,'downloads'));
  let picked=null;
  const asked=!target0&&(askWhere==='always'||(askWhere&&(preferences?.get().askWhere||String(owner.profileId).startsWith('private-secured-'))));
  if(asked&&(!inTest||globalThis.__aciraSaveDialogQa===true)){
   const extension=path.extname(String(name)).slice(1).toLowerCase(),filters=/^[a-z0-9]{1,5}$/.test(extension)?[{name:extension.toUpperCase(),extensions:[extension]}]:[];
   const answer=await asking(owner).showSaveDialog(owner.window,{title:t(titleId),defaultPath:suggest(name,owner),...(filters.length?{filters}:{})});
   if(answer.canceled||!answer.filePath)return null;
   picked=inFlight(answer.filePath)?nextFreePath(path.dirname(answer.filePath),path.basename(answer.filePath),inFlight):answer.filePath;
  }
  let target=null,last=null;
  for(let attempt=0;attempt<8&&!target;attempt++){
   const wanted=picked&&!attempt?picked:destination(name,folder),temp=path.join(path.dirname(wanted),`.${randomUUID().slice(0,8)}.crdownload`);
   try{
    await fs.promises.mkdir(path.dirname(wanted),{recursive:true});await fs.promises.writeFile(temp,data,{flag:'wx',mode:0o600});
    try{if(wanted===picked&&!attempt)await fs.promises.rename(temp,wanted);else await fs.promises.copyFile(temp,wanted,fs.constants.COPYFILE_EXCL);target=wanted;}catch(error){if(error.code!=='EEXIST')throw error;last=error;}
   }finally{await fs.promises.rm(temp,{force:true}).catch(()=>{});}
  }
  if(!target)throw last||new Error(t('screenshot.saveFailed'));
  const stamp=now(),id='download-'+randomUUID(),bytes=data.length,record={type:'download',tabId:owner.tabId,id,browserProfileId:owner.profileId,name:path.basename(target),path:target,receivedBytes:bytes,totalBytes:bytes,startedAt:stamp,endedAt:stamp,updatedAt:stamp,
   size:`${Math.max(1,Math.round(bytes/1024))} KB`,status:'Ready',mime,canPause:false,canResume:false,canRetry:false,dangerous:false,...(owner.tor?{tor:true}:{})};
  if(typeof owner.record==='function')owner.record(record);
  return {id,name:record.name,path:target,bytes,owner};
 }
 return {saveFile,attach,command,reconcile,forget,keepForQuit,observe(listener){observers.add(listener);return()=>observers.delete(listener);},startExtension,hasActive:controller=>[...active.values()].some(e=>e.owner.controller===controller),hasActiveTab:tabId=>[...active.values()].some(e=>e.owner.tabId===tabId&&!e.pending||e.owner.tabId===tabId),/* The person's own click or key press in the page ends a burst: the next download is theirs, not the page's (Chrome allows one download per interaction the same way). */userActed,clearPrivate(profileId){preferences?.forgetPrivateFolders?.(profileId);/* what it saved and uploaded from */for(const [id,entry]of active)if(entry.profileId===profileId){try{entry.item.cancel();}catch{}active.delete(id);}for(const [id,entry]of recoveries)if(entry.profileId===profileId)recoveries.delete(id);for(const key of bursts.keys())if(key.startsWith(profileId+'|'))bursts.delete(key);}};
}
module.exports={createDownloads,dangerous,markOfTheWeb,quarantine};
