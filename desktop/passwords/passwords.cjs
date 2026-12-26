'use strict';
// Passwords service: the trusted-UI request handler for Settings > Passwords. Secrets stay in this process: listing carries none,
// reveal returns one password after the OS gate, copy writes the clipboard here and clears it later, import keeps parsed rows in
// memory behind a one-shot token, export and delete-all are gated and confirmed. See docs/launch/PASSWORDS_SECURITY.md.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createVault,VaultError}=require('./vault.cjs');
const {createMasks,MaskError,calm}=require('./masks.cjs');
const {displayHost,normalizeOrigin,classify}=require('./origin-match.cjs');
const {exportLogins,parseLogins:parseBrowserCsv,LIMITS:CSV_LIMITS}=require('./csv.cjs');
const {parseExport,LIMITS:NATIVE_LIMITS}=require('./native-exports.cjs');
const {assess,reuseCounts}=require('./strength.cjs');
const {generate}=require('./generator.cjs');
const totpLib=require('./totp.cjs');
const {tr}=require('./text.cjs');

const ID=/^[0-9a-f]{32}$/,TOKEN=/^[0-9a-f]{32}$/;
const CLIPBOARD_CLEAR_MS=30000,IMPORT_TTL_MS=5*60000,TWO_STEP_MS=90*1000;
class RequestError extends Error{constructor(message){super(message);this.name='RequestError';}}
const bad=message=>{throw new RequestError(message);};

function createPasswords({dir,keys,gate,clipboard,confirm,pickOpen,pickSave,trash=null,maskFetch=null,maskOrigins={},now=Date.now,timers={setTimeout,clearTimeout},fsApi=fs,agentLayer=false}){
 // Agent layer hook (W-SYNC3). `agentLayer` = Acira's agent is ON. Only the app's one constructor (index.cjs sharedPasswords, from main.cjs with the switch's answer) turns it on.
 // OFF: the vault never reads as locked, the lock events and the agent-only doors (withUnlockedItem,
 // peekLogins) are closed, and the browser's password manager is upstream's. ON (the default, fail closed): the vault starts locked and every agent door needs the person's unlock.
 let agentLayerOn=agentLayer===true;
 const vault=createVault({dir,keys,now,lockEnforced:agentLayerOn});
 const agentOff=()=>new VaultError('agent-off','Your AI is switched off in Settings, so it cannot use saved passwords.');
 // Email masks (masks.cjs): `maskFetch(profileId)` is the route to the mask service; without one every mask request says it can't connect.
 const masks=createMasks({vault,now,timers,testOrigins:maskOrigins,fetchFor:maskFetch||(async()=>{throw new MaskError('network',tr('pw.mask.err.route','The connection settings aren’t confirmed yet, so Acira sent nothing. Try again in a moment.'));})});
 const maskAnswer=async work=>{try{return {passwords:{masks:await work()}};}catch(error){if(error instanceof MaskError)return {passwords:{error:{code:error.code,message:error.message}}};return {passwords:{error:{code:'unexpected',message:calm()}}};}};
 const settingsFile=path.join(dir,'settings.json');
 let settings=readSettings();
 let reuseGrant=null,clearTimer=null,imports=new Map(),generation=0,clipboardSecret=null,nativeUsePending=false,temporaryUnlock=false,nativeUseDrain=null,admissionClosed=false,closingPromise=null,clipboardSecretAt=0,clipboardOwed=null,clipboardOwedAt=0;const lockListeners=new Set();
 /* a damaged file is kept aside before the defaults can be saved over it (atomic-file.cjs readJsonFile) */function readSettings(){const raw=require('../atomic-file.cjs').readJsonFile(settingsFile,{fileSystem:fsApi});return {enabled:raw?.enabled!==false};}
 function writeSettings(){fsApi.mkdirSync(dir,{recursive:true});require('../atomic-file.cjs').writeFileAtomic(settingsFile,JSON.stringify(settings),{fileSystem:fsApi});}
 const exact=(request,allowed)=>{for(const key of Object.keys(request))if(key!=='type'&&!allowed.includes(key))bad('Unexpected request field.');};
 const idOf=value=>{if(typeof value!=='string'||!ID.test(value))bad('Unknown item.');return value;};
 const row=item=>({id:item.id,origin:item.origin,host:displayHost(item.origin),username:item.username,...(item.nickname?{nickname:item.nickname}:{}),hasTotp:Boolean(item.hasTotp),...(item.historyCount?{historyCount:item.historyCount}:{}),updatedAt:item.updatedAt});
 async function gated(reason,window,current=()=>{}){
  // The vault is closing (the quit): none of the vault's own requests may start a verification now (handle refuses first; this keeps it true if a request ever waits before it gets here). The gate is closed at the same moment (closeAdmission), which covers the callers that use it directly (saved Tor items, the export check in main.cjs; secured workspaces' own gate closes with it, gate.cjs closesWithVault).
  if(admissionClosed)return {denied:{code:'closed',message:tr('pw.vault.closing','The vault is closing.')}};
  const epoch=generation;
  const result=await gate.ensure(reason,window);
  if(epoch!==generation)return {denied:{code:'locked',message:tr('pw.vault.lockedAgain','The vault was locked. Unlock it again.')}};
  current();
  return result.ok?null:{denied:{code:result.code||'failed',message:result.message||tr('pw.err.cantVerify','Couldn’t verify it’s you.')}};
 }
 // The clipboard is asynchronous (Electron 44: readText and writeText return promises), so both the copy and the later clear await it.
 async function copyToClipboard(value,secret){
  if(secret){clipboardSecret=value;clipboardSecretAt=now();}
  if(secret&&typeof clipboard.writeSecret==='function')await clipboard.writeSecret(value);else await clipboard.writeText(value);
 }
 function scheduleClipboardClear(value){
  timers.clearTimeout(clearTimer);
  clearTimer=timers.setTimeout(async()=>{clearTimer=null;try{if(await clipboard.readText()===value)await clipboard.clear();}catch{}finally{if(clipboardSecret===value)clipboardSecret=null;}},CLIPBOARD_CLEAR_MS);
  clearTimer?.unref?.();
 }
 function pruneImports(){for(const [token,entry] of imports)if(entry.expires<now())imports.delete(token);}
 const status=profileId=>({...((temporaryUnlock)?{ok:false,locked:true,available:vault.available(),code:'locked',message:tr('pw.vault.lockedDuringUse','The vault remains locked during one approved item use.')}:vault.status(profileId)),cardsAvailable:true});
 async function clearMatching(value){try{if(value!==null&&await clipboard.readText()===value)await clipboard.clear();}catch{}}
 // A copied secret a lock has taken off clipboardSecret stays owed until a sweep has read the clipboard (and cleared it, if it still held the secret): a read that never comes
 // back or fails, or a close that failed before its sweep, must not leave the quit's own sweep (sweepClipboard) with nothing to clear. Only that sweep reads it again; a
 // later lock does not. Never rejects.
 function sweepTaken(value,at){
  if(value===null)return Promise.resolve();
  clipboardOwed=value;clipboardOwedAt=at;
  return(async()=>{let done=false;try{if(await clipboard.readText()===value)await clipboard.clear();done=true;}catch{}if(done&&clipboardOwed===value)clipboardOwed=null;})();
 }
 function lock(options){
  // Agent OFF (and not a shutdown): exactly what upstream's lock did (the verification window ends, a pending import is dropped), no lock event, no clipboard sweep.
  if(!agentLayerOn&&!(options&&options.full===true)){gate.lock();for(const entry of imports.values())entry.entries=[];imports.clear();vault.lock();return Promise.resolve();}
  generation++;reuseGrant=null;gate.lock();vault.lock();timers.clearTimeout(clearTimer);clearTimer=null;
  const event=Object.freeze({locked:true,generation});
  for(const listener of lockListeners)try{listener(event);}catch{}
  for(const entry of imports.values())entry.entries=[];imports.clear();
  const value=clipboardSecret;clipboardSecret=null;return sweepTaken(value,clipboardSecretAt);
 }
 async function withUnlockedItem(profileId,id,expectedRevision,ctx,consume){
  if(!agentLayerOn)throw agentOff();
  if(admissionClosed)throw new VaultError('closed','The vault is closing.');
  if(nativeUsePending)throw new VaultError('busy','Another saved item use is in progress.');
  idOf(id);if(!Number.isSafeInteger(expectedRevision)||expectedRevision<1||!ctx||typeof ctx.current!=='function'||typeof consume!=='function')throw new RequestError('Invalid saved item use.');
  const epoch=generation,wasLocked=vault.locked,totpUse=ctx.purpose==='totp';let opened=false,finishUse,stamp,completed=false;
  const guard=()=>{if(admissionClosed||ctx.signal?.aborted||generation!==epoch||ctx.current()!==true)throw new VaultError('locked','The vault or original request changed.');};
  nativeUsePending=true;
  nativeUseDrain=new Promise(resolve=>{finishUse=resolve;});
  try{
   guard();if(typeof gate.ensureFresh!=='function')throw new VaultError('unavailable','Fresh device verification is unavailable.');
   // purpose 'totp': the one-time-code fill of a login (the seed is handed to the consumer, the password is not). Same fresh Windows Hello every time.
   // ctx.detail: one line saying WHAT is approved ("Sign in to accounts.google.com as jo...@gmail.com"), shown in the Windows Hello box; masked text only.
   // ctx.reuse: page 2 of a two-page sign-in (password only) right after page 1 (username only) was approved for this very item. The service remembers that one
   // approval for `TWO_STEP_MS`, for this profile + item only, and spends it once; any other use, a lock, or the end of the window asks Windows Hello again, fresh.
   const reason=totpUse?'vault-totp':'vault-use';
   const grant=reuseGrant;reuseGrant=null;
   const granted=ctx.reuse===true&&ctx.purpose!=='identifier'&&!totpUse&&grant&&grant.profileId===profileId&&grant.id===id&&grant.until>now()&&grant.epoch===epoch;
   const verified=granted?{ok:true,method:'two-step'}:await gate.ensureFresh(reason,ctx.window,{signal:ctx.signal,detail:ctx.detail});guard();
   if(verified.ok!==true)throw new VaultError(verified.code||'failed',verified.message||'Device verification did not approve this use.');
   temporaryUnlock=wasLocked;vault.unlock();opened=true;
   const metadata=vault.itemMetadata(profileId,id);
   if(metadata.itemRef.revision!==expectedRevision)throw new VaultError('conflict','This saved item changed.');
   if(metadata.itemRef.kind==='card'&&metadata.descriptor.expired)throw new VaultError('expired-card','This saved card has expired.');
   stamp=vault.captureItemStamp(profileId,id,expectedRevision);
   // This opaque original check remains usable after the temporary key cache
   // closes. It performs no decrypt, prompt or fresh admission on job polling.
   const current=()=>{guard();if(!vault.itemStampCurrent(stamp))throw new VaultError('conflict','This saved item changed.');
    if(metadata.itemRef.kind==='card'){const date=new Date(now()),card=metadata.descriptor;if(card.expiryYear<date.getUTCFullYear()||card.expiryYear===date.getUTCFullYear()&&card.expiryMonth<date.getUTCMonth()+1)throw new VaultError('expired-card','This saved card has expired.');}
    return true;
   };
   if(totpUse&&metadata.itemRef.kind!=='login')throw new VaultError('conflict','This saved item changed.');
   const secret=metadata.itemRef.kind==='login'?vault.secret(profileId,id,expectedRevision,{totp:totpUse,identifier:ctx.purpose==='identifier'}):vault.cardSecret(profileId,id,expectedRevision);
   current();const result=await consume(secret,metadata,current);current();
   if(result!==undefined)throw new RequestError('Saved item consumers must not return secret values.');
   completed=true;if(ctx.purpose==='identifier')reuseGrant={profileId,id,until:now()+TWO_STEP_MS,epoch};
  }catch(error){
   if(error instanceof VaultError||error instanceof RequestError)throw error;
   throw new VaultError('unavailable','The saved item use could not be completed.');
  }finally{
   try{if(wasLocked&&opened){try{if(completed)stamp=vault.closeItemUse(stamp);else vault.lock();}catch(error){vault.lock();throw error;}finally{gate.lock();}}}
   finally{temporaryUnlock=false;nativeUsePending=false;finishUse();nativeUseDrain=null;}
  }
 }
 /* The agent asks "is there a saved login for the site I'm on?" without a Windows Hello prompt (the per-use gate in withUnlockedItem is untouched). Masked metadata of the logins for exactly this origin (or its http -> https upgrade) and nothing else: never another site, a card or a secret. Refused while a one-item use runs. The "unlocked" flag is a software switch (the DPAPI key needs no prompt): unlock, read, lock all happen in one synchronous step, so no other request can see the open vault and the lock state is exactly what it was. */
 const maskName=name=>{const value=String(name??'').trim();if(!value)return '';const at=value.lastIndexOf('@');if(at>0&&at<value.length-1){const local=value.slice(0,at);return `${local.slice(0,local.length<=3?1:3)}...@${value.slice(at+1)}`;}return `${value.slice(0,value.length<=3?1:2)}...`;};
 function peekLogins(profileId,origin){
  if(!agentLayerOn)throw agentOff();
  if(admissionClosed)throw new VaultError('closed','The vault is closing.');
  if(nativeUsePending||temporaryUnlock)throw new VaultError('busy','A saved item use is in progress.');
  const target=normalizeOrigin(origin);if(!settings.enabled||!target)return [];
  const wasLocked=vault.locked;
  try{
   if(wasLocked)vault.unlock();
   const found=[];
   for(const item of vault.list(profileId)){const kind=classify(item.origin,target);if(kind!=='exact'&&kind!=='upgrade')continue;found.push({id:item.id,revision:vault.itemMetadata(profileId,item.id).itemRef.revision,origin:item.origin,usernameMasked:maskName(item.username),...(item.nickname?{nickname:item.nickname}:{}),...(item.hasTotp?{hasTotp:true}:{}),createdAt:item.createdAt});}
   // The day an item was added only travels when two logins for this site would otherwise look alike (the listing then tells them apart).
   {const alike=new Map();for(const entry of found){const key=`${entry.origin}\n${entry.usernameMasked}`;alike.set(key,(alike.get(key)||0)+1);}for(const entry of found)if(alike.get(`${entry.origin}\n${entry.usernameMasked}`)<2)delete entry.createdAt;}
   return found;
  }finally{if(wasLocked)vault.lock();}
 }
 const check=profileId=>{
  const all=vault.all(profileId),reuse=reuseCounts(all.map(item=>({id:item.id,password:item.password})));
  const flags={};let weak=0,reused=0;
  for(const item of all){const verdict=assess({password:item.password,username:item.username,origin:item.origin}),others=reuse.get(item.id)||0;if(verdict.label==='weak')weak++;if(others)reused++;if(verdict.label!=='strong'||others)flags[item.id]={strength:verdict.label,reused:others};}
  return {total:all.length,weak,reused,flags};
 };

 async function handle(request,ctx){
  if(!request||typeof request!=='object'||Array.isArray(request)||typeof request.type!=='string'||JSON.stringify(request).length>16*1024)bad('Invalid request.');
  if(ctx.privateMode)return {passwords:{private:true}};
  const profileId=ctx.profileId;
  const epoch=generation;
  const current=()=>{if(epoch!==generation||ctx.profileId!==profileId||typeof ctx.current==='function'&&ctx.current()!==true)throw new VaultError('locked','The vault or browser context changed. Unlock it again.');};
  try{
   current();
   if(admissionClosed&&!['passwords.status','passwords.lock'].includes(request.type))throw new VaultError('closed','The vault is closing.');
   if(nativeUsePending&&!['passwords.status','passwords.lock'].includes(request.type))throw new VaultError('busy','A saved item use is in progress.');
   switch(request.type){
    case 'passwords.status':exact(request,[]);return {passwords:{...status(profileId),enabled:settings.enabled}};
    case 'passwords.lock':{exact(request,[]);await lock();return {passwords:{locked:true,status:status(profileId)}};}
    case 'passwords.unlock':{
     exact(request,[]);
     // Agent OFF: nothing is locked, so there is nothing to unlock (and no operating-system prompt for it).
     if(!agentLayerOn)return {passwords:{unlocked:true,status:status(profileId)}};
     const denied=await gated('unlock',ctx.window,current);if(denied)return {passwords:denied};
     vault.unlock();const next=status(profileId);if(!next.ok||next.available!==true){vault.lock();return {passwords:{error:{code:next.code||'unavailable',message:next.message||'The vault cannot be opened.'}}};}
     return {passwords:{unlocked:true,status:next}};
    }
    case 'passwords.settings':{
     exact(request,['enabled']);if(typeof request.enabled!=='boolean')bad('Choose on or off.');
     settings={enabled:request.enabled};writeSettings();return {passwords:{enabled:settings.enabled}};
    }
    case 'passwords.list':exact(request,[]);return {passwords:{items:vault.list(profileId).map(row),never:vault.never(profileId),enabled:settings.enabled}};
    case 'passwords.detail':{exact(request,['id']);const item=vault.get(profileId,idOf(request.id));return {passwords:{item:row(item),hasNote:Boolean(item.note)}};}
    case 'passwords.check':exact(request,[]);return {passwords:check(profileId)};
    case 'passwords.generate':{exact(request,['length','symbols']);return {passwords:{password:generate({length:request.length,symbols:request.symbols!==false})}};}
    case 'passwords.save':{
     exact(request,['origin','username','password','note','nickname']);
     const saved=vault.save(profileId,{origin:request.origin,username:request.username,password:request.password,note:request.note,nickname:request.nickname});
     return {passwords:{...saved,items:vault.list(profileId).map(row)}};
    }
    case 'passwords.reveal':{
     exact(request,['id']);const id=idOf(request.id);vault.get(profileId,id);
     const denied=await gated('reveal',ctx.window,current);if(denied)return {passwords:denied};
     const item=vault.get(profileId,id);return {passwords:{password:item.password,note:item.note}};
    }
    case 'passwords.copy':{
     exact(request,['id','field']);const id=idOf(request.id);if(request.field!=='password'&&request.field!=='username')bad('Choose what to copy.');
     const item=vault.get(profileId,id);
     if(request.field==='password'){const denied=await gated('copy',ctx.window,current);if(denied)return {passwords:denied};}
     const value=request.field==='password'?vault.get(profileId,id).password:item.username;
     try{await copyToClipboard(value,request.field==='password');current();}catch(error){if(request.field==='password')await clearMatching(value);if(error instanceof VaultError)throw error;return {passwords:{error:{code:'clipboard',message:tr('pw.err.cantCopy','Couldn’t copy that. Try again.')}}};}
     if(request.field==='password')scheduleClipboardClear(value);
     return {passwords:{copied:request.field,clearsInMs:request.field==='password'?CLIPBOARD_CLEAR_MS:0}};
    }
    case 'passwords.update':{
     exact(request,['id','origin','username','password','note','nickname']);const id=idOf(request.id);vault.get(profileId,id);
     const denied=await gated('edit',ctx.window,current);if(denied)return {passwords:denied};
     const patch={};for(const key of ['origin','username','password','note','nickname'])if(request[key]!==undefined)patch[key]=request[key];
     vault.update(profileId,id,patch);return {passwords:{items:vault.list(profileId).map(row)}};
    }
    case 'passwords.delete':{exact(request,['id']);const id=idOf(request.id);vault.get(profileId,id);vault.remove(profileId,id);return {passwords:{items:vault.list(profileId).map(row)}};}
    case 'passwords.never.remove':{exact(request,['id']);vault.removeNever(profileId,idOf(request.id));return {passwords:{never:vault.never(profileId)}};}
    case 'passwords.deleteAll':{
     exact(request,[]);
     const denied=await gated('delete',ctx.window,current);if(denied)return {passwords:denied};
     const count=vault.list(profileId).length;
     const sure=await confirm(ctx.window,{message:tr('pw.dialog.deleteAllTitle',`Delete all ${count} saved ${count===1?'password':'passwords'}?`,{count}),detail:tr('pw.dialog.deleteAllDetail','This can’t be undone. Sites you chose “Never save” for stay as they are.'),confirmLabel:tr('pw.dialog.deleteAllConfirm','Delete all'),destructive:true});
     current();
     if(!sure)return {passwords:{cancelled:true}};
     // agent off: 14.7's own delete (each login; the count it showed). Agent on: one write that keeps saved cards.
     if(!agentLayerOn){for(const item of vault.list(profileId))vault.remove(profileId,item.id);return {passwords:{items:[],deleted:count}};}
     const deleted=vault.removeAll(profileId);
     return {passwords:{items:[],deleted}};
    }
    case 'passwords.import.preview':{
     exact(request,[]);pruneImports();
     // Q-SEC2: the vault starts locked (5db192c) and an import reads what is saved (new vs changed) and writes into it, so a locked vault is unlocked
     // first with the same one verification as Unlock. Before, the preview failed after the file was chosen and the "Bring your passwords" step went quiet.
     if(vault.locked){
      const denied=await gated('unlock',ctx.window,current);if(denied)return {passwords:denied};
      vault.unlock();const next=status(profileId);if(!next.ok||next.available!==true){vault.lock();return {passwords:{error:{code:next.code||'unavailable',message:next.message||'The vault cannot be opened.'}}};}
     }
     const file=await pickOpen(ctx.window,{agentLayer:agentLayerOn});if(!file)return {passwords:{cancelled:true}};
     current();
     let parsed;
     try{
      /* .csv, .txt, Bitwarden .json (8 MB) and 1Password .1pux (64 MB, it can carry attachments) all end as the same parsed rows (native-exports.cjs parseExport). */
      const size=fsApi.statSync(file).size,onePux=agentLayerOn&&/\.1pux$/i.test(file);
      if(onePux?size>NATIVE_LIMITS.fileBytes:size>CSV_LIMITS.bytes)bad(onePux?tr('pw.native.tooLarge','This file is larger than 64 MB.'):tr('pw.err.tooLarge','This file is larger than 8 MB.'));
      /* agent off: Acira's own CSV import. On: also password-manager exports and the 2FA keys the agent can type. */
      parsed=agentLayerOn?parseExport(fsApi.readFileSync(file),path.basename(file)):parseBrowserCsv(fsApi.readFileSync(file,'utf8'));
     }catch(error){return {passwords:{unreadable:error?.code?tr('pw.err.cantRead','That file couldn’t be read.'):String(error?.message||tr('pw.err.cantRead','That file couldn’t be read.')).slice(0,200)}};}
     const existing=new Map(vault.all(profileId).map(item=>[`${item.origin}\n${item.username}`,{id:item.id,password:item.password,hasTotp:Boolean(item.hasTotp)}]));
     const counts={new:0,update:0,same:0};const seen=new Set();const entries=[];
     for(const entry of parsed.entries){
      const key=`${entry.origin}\n${entry.username.trim()}`;if(seen.has(key)){counts.same++;continue;}seen.add(key);
      const known=existing.get(key);let changed=true;
      if(known===undefined)counts.new++;
      else if(known.password!==entry.password)counts.update++;
      // Same password: still an update when the file brings a 2FA key the vault does not have (or a different one).
      else if(entry.totp&&(!known.hasTotp||!totpLib.same(vault.loginPayload(profileId,known.id).totp,entry.totp)))counts.update++;
      else{counts.same++;changed=false;}
      if(changed)entries.push(entry);
     }
     const withTotp=entries.filter(entry=>entry.totp).length;
     const token=crypto.randomBytes(16).toString('hex');imports.clear();imports.set(token,{profileId,entries,file,expires:now()+IMPORT_TTL_MS});
     return {passwords:{token,total:parsed.entries.length,...counts,withTotp,skipped:parsed.skipped,name:path.basename(file)}};
    }
    case 'passwords.import.apply':{
     exact(request,['token']);if(typeof request.token!=='string'||!TOKEN.test(request.token))bad(tr('pw.err.expiredChoose','That import expired. Choose the file again.'));
     pruneImports();const pending=imports.get(request.token);if(!pending||pending.profileId!==profileId||pending.applied)bad(tr('pw.err.expiredChoose','That import expired. Choose the file again.'));
     let added=0,updated=0,failed=0,withTotp=0;
     for(const entry of pending.entries){try{const result=vault.save(profileId,entry);if(result.created)added++;else if(result.changed)updated++;if((result.created||result.changed)&&entry.totp)withTotp++;}catch{failed++;}}
     pending.entries=[];pending.applied=true;// one-shot: the token now only allows deleting the source file
     return {passwords:{added,updated,failed,withTotp,items:vault.list(profileId).map(row)}};
    }
    case 'passwords.import.delete-file':{
     exact(request,['token']);if(typeof request.token!=='string'||!TOKEN.test(request.token))bad(tr('pw.err.expired','That import expired.'));
     pruneImports();const pending=imports.get(request.token);if(!pending||pending.profileId!==profileId)bad(tr('pw.err.expired','That import expired.'));
     try{fsApi.rmSync(pending.file,{force:true});}catch{return {passwords:{fileDeleted:false}};}
     imports.delete(request.token);return {passwords:{fileDeleted:true}};
    }
    // The exported file holds every password in plain text. After the import it can go to the Recycle Bin (Trash) instead of
    // being erased for good, after the person says so in a native box. Only the file this import read can be moved.
    case 'passwords.import.trash-file':{
     exact(request,['token']);if(typeof request.token!=='string'||!TOKEN.test(request.token))bad(tr('pw.err.expired','That import expired.'));
     const pending=imports.get(request.token);if(!pending||!pending.applied)bad(tr('pw.err.expired','That import expired.'));
     if(typeof trash!=='function')return {passwords:{fileTrashed:false}};
     const sure=await confirm(ctx.window,{message:tr('pw.dialog.trashTitle','Move the passwords file to the Recycle Bin?'),detail:tr('pw.dialog.trashDetail','{name} holds your passwords in plain text. The Recycle Bin keeps it until you empty it.',{name:path.basename(pending.file)}),confirmLabel:tr('pw.dialog.trashConfirm','Move to Recycle Bin'),destructive:true});
     current();
     if(!sure)return {passwords:{cancelled:true}};
     try{await trash(pending.file);current();}catch(error){if(error instanceof VaultError)throw error;return {passwords:{fileTrashed:false}};}
     imports.delete(request.token);return {passwords:{fileTrashed:true}};
    }
    case 'passwords.export':{
     exact(request,[]);
     const denied=await gated('export',ctx.window,current);if(denied)return {passwords:denied};
     const count=vault.list(profileId).length;if(!count)return {passwords:{empty:true}};
     const sure=await confirm(ctx.window,{message:tr('pw.dialog.exportTitle','Export your passwords?'),detail:tr('pw.dialog.exportDetail','The file will hold every password in plain text. Anyone who opens it can read them. Keep it somewhere safe and delete it when you’re done.'),confirmLabel:tr('pw.dialog.exportConfirm','Export…'),destructive:false});
     current();
     if(!sure)return {passwords:{cancelled:true}};
     const target=await pickSave(ctx.window);if(!target)return {passwords:{cancelled:true}};
     current();
     try{fsApi.writeFileSync(target,exportLogins(vault.all(profileId)),{mode:0o600});}catch{return {passwords:{unreadable:tr('pw.err.cantSave','The file couldn’t be saved there.')}};}
     return {passwords:{exported:count,name:path.basename(target)}};
    }
    // 2FA keys: set (paste or scanned), remove. The seed goes in, never out: the reply is {hasTotp, digits, period, algorithm}. Setting asks Windows Hello like editing a password.
    case 'passwords.totp.set':{
     exact(request,['id','input']);const id=idOf(request.id);vault.get(profileId,id);
     if(typeof request.input!=='string'||!request.input.trim()||request.input.length>2048)bad(tr('pw.err.totpChoose','Paste a 2FA setup key or an otpauth:// link.'));
     const denied=await gated('edit',ctx.window,current);if(denied)return {passwords:denied};
     const saved=vault.setTotp(profileId,id,request.input);
     return {passwords:{totp:{hasTotp:true,...saved.describe},items:vault.list(profileId).map(row)}};
    }
    // SEC-V9: the previous version of a saved password comes back with one Windows Hello (it is a change of a secret, like editing it).
    case 'passwords.restorePrevious':{
     exact(request,['id']);const id=idOf(request.id);vault.get(profileId,id);
     const denied=await gated('edit',ctx.window,current);if(denied)return {passwords:denied};
     const restored=vault.restorePrevious(profileId,id);
     return {passwords:{restored:true,historyCount:restored.historyCount,items:vault.list(profileId).map(row)}};
    }
    case 'passwords.totp.remove':{
     exact(request,['id']);const id=idOf(request.id);vault.get(profileId,id);vault.setTotp(profileId,id,null);
     return {passwords:{totp:{hasTotp:false},items:vault.list(profileId).map(row)}};
    }
    case 'passwords.cards.list':exact(request,[]);return {passwords:{cards:vault.cards(profileId)}};
    case 'passwords.cards.detail':exact(request,['id']);return {passwords:{card:vault.cardMetadata(profileId,idOf(request.id))}};
    case 'passwords.cards.save':{
     exact(request,['number','cardholder','expiryMonth','expiryYear','nickname']);
     if(vault.locked)throw new VaultError('locked','Unlock your saved passwords and cards first.');
     const denied=await gated('card-edit',ctx.window,current);if(denied)return {passwords:denied};
     const input=Object.fromEntries(['number','cardholder','expiryMonth','expiryYear','nickname'].filter(key=>request[key]!==undefined).map(key=>[key,request[key]]));
     return {passwords:{...vault.saveCard(profileId,input),cards:vault.cards(profileId)}};
    }
    case 'passwords.cards.update':{
     exact(request,['id','expectedRevision','number','cardholder','expiryMonth','expiryYear','nickname']);const id=idOf(request.id);vault.cardMetadata(profileId,id);
     const denied=await gated('card-edit',ctx.window,current);if(denied)return {passwords:denied};
     const patch=Object.fromEntries(['number','cardholder','expiryMonth','expiryYear','nickname'].filter(key=>request[key]!==undefined).map(key=>[key,request[key]]));
     return {passwords:{...vault.updateCard(profileId,id,request.expectedRevision,patch),cards:vault.cards(profileId)}};
    }
    case 'passwords.cards.delete':{
     exact(request,['id','expectedRevision']);const id=idOf(request.id);vault.cardMetadata(profileId,id);
     const denied=await gated('card-delete',ctx.window,current);if(denied)return {passwords:denied};
     vault.removeCard(profileId,id,request.expectedRevision);return {passwords:{cards:vault.cards(profileId),deleted:true}};
    }
    case 'passwords.cards.reveal':{
     exact(request,['id','expectedRevision']);const id=idOf(request.id);vault.cardMetadata(profileId,id);
     const denied=await gated('card-reveal',ctx.window,current);if(denied)return {passwords:denied};
     return {passwords:{card:vault.cardSecret(profileId,id,request.expectedRevision)}};
    }
    // --- email masks (masks.cjs). The key is never in an answer: status carries {connected, provider, switches, count} only. ---
    case 'masks.status':exact(request,[]);return {passwords:{masks:{...masks.status(profileId),items:masks.list(profileId)}}};
    case 'masks.connect':exact(request,['provider','key']);return maskAnswer(async()=>({...await masks.connect(profileId,{provider:request.provider,key:request.key}),items:masks.list(profileId)}));
    case 'masks.disconnect':{
     exact(request,[]);const state=masks.status(profileId);if(!state.connected)return {passwords:{masks:{...state,items:[]}}};
     const sure=await confirm(ctx.window,{message:tr('pw.mask.dialog.disconnectTitle','Disconnect {service}?',{service:state.name}),detail:tr('pw.mask.dialog.disconnectDetail','Acira forgets your key and this list of masks. The masks stay at {service} and keep forwarding mail until you switch them off there.',{service:state.name}),confirmLabel:tr('pw.mask.dialog.disconnect','Disconnect'),destructive:true});
     if(!sure)return {passwords:{cancelled:true}};
     return {passwords:{masks:{...masks.disconnect(profileId),items:[]}}};
    }
    case 'masks.settings':{exact(request,['offer','note']);for(const key of ['offer','note'])if(request[key]!==undefined&&typeof request[key]!=='boolean')bad('Choose on or off.');return maskAnswer(async()=>({...masks.settings(profileId,{offer:request.offer,note:request.note}),items:masks.list(profileId)}));}
    case 'masks.enable':{exact(request,['id','enabled']);if(typeof request.enabled!=='boolean')bad('Choose on or off.');const id=idOf(request.id);return maskAnswer(async()=>({...masks.status(profileId),items:await masks.setEnabled(profileId,id,request.enabled)}));}
    case 'masks.delete':{exact(request,['id']);const id=idOf(request.id);return maskAnswer(async()=>({...masks.status(profileId),items:await masks.remove(profileId,id)}));}
    default:bad('Unknown request.');
   }
  }catch(error){
   if(error instanceof VaultError)return {passwords:{error:{code:error.code,message:error.message}}};
   if(error instanceof RequestError)throw error;
   throw new RequestError(tr('pw.err.vault','Something went wrong with the password vault.'));
  }
 }
 return {handle,vault,gate,masks,get enabled(){return settings.enabled;},get locked(){return vault.locked||temporaryUnlock;},lock,withUnlockedItem,peekLogins,
  get agentLayer(){return agentLayerOn;},
  /** Agent layer hook: the agent was switched on (true) or off (false). ON locks first (same turn, before anything else can read), then answers; OFF drops any agent use in flight and returns the vault to upstream behaviour. */
  setAgentLayer(on){
   const next=on!==false;if(next===agentLayerOn)return Promise.resolve();
   if(next){agentLayerOn=true;vault.setLockEnforced(true);return lock({full:true});}
   agentLayerOn=false;generation++;reuseGrant=null;vault.setLockEnforced(false);return Promise.resolve();
  },
  closeAdmission(){if(!admissionClosed){admissionClosed=true;try{gate.close?.();}catch{}/* no verification starts from here, whoever asks the gate */closingPromise=lock({full:true});}return closingPromise;},
  /**
   * The quit's own clipboard sweep, asked by the vault step of the will-quit chain together with the close, whatever the close does (passwords/shutdown.cjs): a copied
   * password that is still owed a sweep (the close failed before its own, or a lock's read failed or never came back) is taken off the clipboard if the clipboard still
   * holds it. A read that fails here clears it anyway, but only within 30 s of the copy (the clear Acira promised has not run yet, and the clipboard cannot be checked):
   * an older owed password never wipes what the person copied since. Only at the quit; a lock never clears without a read. Never rejects.
   */
  sweepClipboard(){
   const held=clipboardSecret!==null,value=held?clipboardSecret:clipboardOwed,at=held?clipboardSecretAt:clipboardOwedAt;if(value===null)return Promise.resolve();
   clipboardSecret=null;clipboardOwed=value;clipboardOwedAt=at;
   return(async()=>{
    let holds;try{holds=await clipboard.readText()===value;}catch{holds=now()-at<CLIPBOARD_CLEAR_MS;}
    if(holds)try{await clipboard.clear();}catch{}
   })().finally(()=>{if(clipboardOwed===value)clipboardOwed=null;});
  },
  async drainVerification(){await gate.drain?.();if(nativeUseDrain)await nativeUseDrain;},
  onLock(listener){if(typeof listener!=='function')throw new RequestError('Invalid lock listener.');lockListeners.add(listener);return()=>lockListeners.delete(listener);},
  removeProfile(id){lock();for(const [token,entry] of imports)if(entry.profileId===id)imports.delete(token);return vault.removeProfile(id);},check};
}
module.exports={createPasswords,RequestError,CLIPBOARD_CLEAR_MS};
