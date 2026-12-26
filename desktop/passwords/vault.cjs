'use strict';
// Encrypted per-profile password vault. See docs/launch/PASSWORDS_SECURITY.md.
//  - One AES-256-GCM record per item (fresh 96-bit IV per write, 128-bit tag, AAD binds profile and record id).
//  - A 32-byte master key is wrapped by the OS (Electron safeStorage / Windows DPAPI, injected as `keys`); per-profile keys come
//    from HKDF-SHA256. Nothing is ever stored in plaintext, there is no plaintext fallback, and a missing or unreadable key never
//    leads to a new key being created over existing records.
//  - Errors carry a code and fixed text. They never include a site, username, password or file content.
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {normalizeOrigin,classify,displayHost,RANK}=require('./origin-match.cjs');
const {tr}=require('./text.cjs');
const totpLib=require('./totp.cjs');
const {writeFileAtomic}=require('../atomic-file.cjs');

const VERSION=1,MAX_RECORDS=10000,MAX_MASKS=500,LIMITS={origin:2048,username:512,password:1024,note:4096,address:254,remoteId:64,key:512};
const SAFE_PROFILE=/^[A-Za-z0-9_.:-]{1,120}$/,SAFE_RECORD=/^[0-9a-f]{32}$/;
class VaultError extends Error{constructor(code,message){super(message);this.name='VaultError';this.code=code;}}
const fail=(code,message)=>{throw new VaultError(code,message);};

function createVault({dir,keys,now=Date.now,randomBytes=crypto.randomBytes,lockEnforced=false}){
 // Agent layer hook (W-SYNC3): the lock below exists for Acira's agent. While `enforced` is false (the agent is OFF) the vault never reads as locked and the
 // browser's own password manager works exactly as upstream's; setLockEnforced(true) + lock() is how the agent's turning ON closes it first.
 let master=null,locked=true,enforced=lockEnforced===true;
 /* While the agent's rules are in force the key store must also be a real one (Linux: gnome or kwallet). With the agent off the browser accepts what it always did. */
 const usable=()=>keys.available()&&(!enforced||typeof keys.strong!=='function'||keys.strong()===true);
 const isLocked=()=>locked&&enforced;
 const unlocked=()=>{if(isLocked())fail('locked','Unlock your saved passwords and cards first.');};
 const profiles=new Map();// profileId -> {records:Map(id -> sealed), index:Map(id -> meta) | null, broken:number}
 const mutationTokens=new Map(),retainedStamps=new WeakMap();
 const invalidate=profileId=>mutationTokens.set(profileId,Object.freeze({}));
 const fileOf=profileId=>path.join(dir,`${profileId}.vault.json`);
 const profileCheck=profileId=>{if(typeof profileId!=='string'||!SAFE_PROFILE.test(profileId))fail('invalid','Unknown profile.');return profileId;};
 const vaultFiles=()=>{try{return fs.readdirSync(dir).filter(name=>name.endsWith('.vault.json'));}catch{return [];}};

 // --- keys ---------------------------------------------------------------------------------------------------------
 function loadMaster(create){
  unlocked();
  if(master)return master;
  if(!usable())fail('unavailable',tr('pw.vault.unavailable','Secure storage isn’t available on this PC, so passwords can’t be kept.'));
  const file=path.join(dir,'master.key');let blob=null;
  try{blob=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error?.code!=='ENOENT')fail('key-unreadable',tr('pw.vault.keyUnreadable','The password vault can’t be opened on this account.'));}
  if(blob){
   try{const key=keys.unwrap(Buffer.from(String(blob.wrapped),'base64'));if(!Buffer.isBuffer(key)||key.length!==32)throw new Error('bad key');master=key;return master;}
   catch{fail('key-unreadable',tr('pw.vault.keyUnreadable','The password vault can’t be opened on this account.'));}
  }
  if(!create)return null;
  if(vaultFiles().length)fail('key-missing',tr('pw.vault.keyMissing','The password vault’s key is missing. Your saved passwords can’t be opened.'));
  const fresh=randomBytes(32);
  try{fs.mkdirSync(dir,{recursive:true});
   writeFileAtomic(file,JSON.stringify({v:VERSION,wrapped:keys.wrap(fresh).toString('base64')}),{mode:0o600});
   master=fresh;return master;
  }catch(error){fresh.fill(0);throw error;}
 }
 const profileKey=profileId=>Buffer.from(crypto.hkdfSync('sha256',loadMaster(true),Buffer.from(profileId,'utf8'),Buffer.from('acira-passwords/v1'),32));
 const aad=(profileId,id)=>Buffer.from(`acira-pw|v${VERSION}|${profileId}|${id}`,'utf8');
 function seal(profileId,id,payload){
  const key=profileKey(profileId);
  try{const iv=randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv,{authTagLength:16});cipher.setAAD(aad(profileId,id));
   const ct=Buffer.concat([cipher.update(JSON.stringify(payload),'utf8'),cipher.final()]);
   return {id,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ct:ct.toString('base64')};
  }finally{key.fill(0);}
 }
 function open(profileId,sealed){
  const iv=Buffer.from(String(sealed.iv),'base64'),tag=Buffer.from(String(sealed.tag),'base64');
  if(iv.length!==12||tag.length!==16)throw new Error('bad record');
  const key=profileKey(profileId);let plaintext;
  try{const decipher=crypto.createDecipheriv('aes-256-gcm',key,iv,{authTagLength:16});decipher.setAAD(aad(profileId,sealed.id));decipher.setAuthTag(tag);
   plaintext=Buffer.concat([decipher.update(Buffer.from(String(sealed.ct),'base64')),decipher.final()]);return JSON.parse(plaintext.toString('utf8'));
  }finally{key.fill(0);plaintext?.fill(0);}
 }

 // --- files --------------------------------------------------------------------------------------------------------
 const readFile=file=>{const raw=JSON.parse(fs.readFileSync(file,'utf8'));if(raw?.v!==VERSION||!Array.isArray(raw.records))throw new Error('bad vault');return raw;};
 function load(profileId){
  profileCheck(profileId);unlocked();
  let state=profiles.get(profileId);if(state)return state;
  const file=fileOf(profileId);let raw=null;
  if(fs.existsSync(file)||fs.existsSync(`${file}.bak`)){
   for(const candidate of [file,`${file}.bak`]){try{raw=readFile(candidate);if(raw.profileId===profileId)break;raw=null;}catch{raw=null;}}
   if(!raw)fail('corrupt',tr('pw.vault.corrupt','This password vault can’t be read. Nothing was changed.'));
  }
  if(raw)loadMaster(false)||fail('key-missing',tr('pw.vault.keyMissing','The password vault’s key is missing. Your saved passwords can’t be opened.'));
  state={records:new Map(),index:null,broken:0};
  for(const sealed of raw?.records||[]){if(sealed&&typeof sealed.id==='string'&&SAFE_RECORD.test(sealed.id)&&!state.records.has(sealed.id))state.records.set(sealed.id,sealed);else state.broken++;}
  profiles.set(profileId,state);return state;
 }
 function persist(profileId,state){
  // Native delivery stamps fail closed even when a write attempt later fails.
  // They contain no material hash and never reopen/decrypt a locked vault.
  invalidate(profileId);
  fs.mkdirSync(dir,{recursive:true});
  const file=fileOf(profileId);
  try{if(fs.existsSync(file))fs.copyFileSync(file,`${file}.bak`);}catch{}
  // Written beside the file, flushed and renamed over it; on Windows a virus scanner or the indexer can refuse the rename for a moment (EPERM/EBUSY), which atomic-file.cjs tries again.
  writeFileAtomic(file,JSON.stringify({v:VERSION,profileId,records:[...state.records.values()]}),{mode:0o600});
 }
 /** Decrypts every record once per change (metadata only is kept); a record that fails authentication is counted, not removed. */
 function indexOf(profileId){
  const state=load(profileId);if(state.index)return state.index;
  const index=new Map();state.broken=state.broken||0;
  for(const [id,sealed] of state.records){
   try{const payload=open(profileId,sealed);if(payload.kind==='login')index.set(id,{id,kind:'login',revision:revisionOf(payload),origin:payload.origin,username:payload.username,...(payload.nickname?{nickname:payload.nickname}:{}),hasTotp:Boolean(payload.totp),historyCount:Array.isArray(payload.history)?payload.history.length:0,createdAt:payload.createdAt,updatedAt:payload.updatedAt});else if(payload.kind==='never')index.set(id,{id,kind:'never',origin:payload.origin,createdAt:payload.createdAt});else if(payload.kind==='card'){const card=cardFields(payload.card);index.set(id,cardMetadata(id,{...card,revision:revisionOf(payload),createdAt:payload.createdAt,updatedAt:payload.updatedAt},now()));}else if(payload.kind==='mask')index.set(id,{id,kind:'mask',origin:payload.origin,address:payload.address,provider:payload.provider,remoteId:payload.remoteId,enabled:payload.enabled!==false,createdAt:payload.createdAt});else if(payload.kind==='connection')index.set(id,{id,kind:'connection',provider:payload.provider,offer:payload.offer!==false,note:payload.note!==false});else state.broken++;}
   catch(error){if(error instanceof VaultError)throw error;state.broken++;}
  }
  state.index=index;return index;
 }
 const clean=(value,max,label,{required=false,trim=false}={})=>{
  if(value===undefined||value===null)value='';if(typeof value!=='string')fail('invalid',`${label} must be text.`);
  if(trim)value=value.trim();if(required&&!value)fail('invalid',`${label} is required.`);if(value.length>max)fail('invalid',`${label} is too long.`);
  if(/\u0000/.test(value))fail('invalid',`${label} has invalid characters.`);return value;
 };
 // VAU-2: an optional short name for a login ("Work"): no control characters, no run of 8+ digits (never a card number), at most 40 characters. Not a secret.
 const cleanNickname=value=>{if(value===undefined||value===null)return '';if(typeof value!=='string')fail('invalid','Nickname must be text.');return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().replace(/\d(?:[ -]?\d){7,}/g,'').trim().slice(0,40);};
 const fields=input=>{
  const origin=normalizeOrigin(input.origin);if(!origin||origin.length>LIMITS.origin)fail('invalid',tr('pw.vault.invalidOrigin','Enter a website address that starts with http:// or https://.'));
  return {origin,username:clean(input.username,LIMITS.username,'Username',{trim:true}),password:clean(input.password,LIMITS.password,'Password',{required:true}),note:clean(input.note,LIMITS.note,'Note'),nickname:cleanNickname(input.nickname)};
 };
 const meta=entry=>({id:entry.id,origin:entry.origin,username:entry.username,...(entry.nickname?{nickname:entry.nickname}:{}),hasTotp:Boolean(entry.hasTotp),...(entry.historyCount?{historyCount:entry.historyCount}:{}),createdAt:entry.createdAt,updatedAt:entry.updatedAt});
 // SEC-V9: a password that is replaced is not lost: the last HISTORY_MAX previous versions stay sealed inside the same record (never listed, exported or returned except by restorePrevious).
 const HISTORY_MAX=5;
 const withHistory=(payload,oldPayload,newPassword)=>{const old=Array.isArray(oldPayload.history)?oldPayload.history:[];if(!enforced||oldPayload.password===newPassword)return old.length?{...payload,history:old}:payload;/* agent off: no new history is kept (what is already there is never destroyed by an edit) */return {...payload,history:[{password:oldPayload.password,at:now()},...old].slice(0,HISTORY_MAX)};};
 // A 2FA seed lives inside the login's own sealed record (same key, same AAD) and only ever leaves through secret(..., {totp:true}) into the fill.
 // undefined = leave as is, null/'' = remove, text or {secret,...} = set (validated; the error never echoes the input).
 const totpFrom=value=>{
  if(value===undefined)return undefined;if(value===null||value==='')return null;
  try{return totpLib.parseInput(value);}catch(error){if(error instanceof totpLib.TotpError)fail(error.code,error.message);fail('invalid-totp','That is not a valid 2FA setup key.');}
 };
 const withTotp=(payload,totp)=>totp?{...payload,totp}:payload;
 const byHostThenUser=(a,b)=>displayHost(a.origin).localeCompare(displayHost(b.origin))||a.username.localeCompare(b.username);
 const revisionOf=payload=>{if(payload.revision===undefined)return 1;if(!Number.isSafeInteger(payload.revision)||payload.revision<1)fail('corrupt','That saved item cannot be read.');return payload.revision;};
 const nextRevision=current=>{const revision=revisionOf(current);if(revision>=Number.MAX_SAFE_INTEGER)fail('conflict','This saved item cannot be changed.');return revision+1;};
 const expectRevision=(current,expected)=>{if(!Number.isSafeInteger(expected)||expected<1||revisionOf(current)!==expected)fail('conflict','This saved item changed. Refresh it and try again.');};
 const cards=require('./cards.cjs'),cardMetadata=cards.metadata;
 const cardFields=input=>{try{return cards.normalizeCard(input);}catch{fail('invalid-card','Enter valid card details. Security codes cannot be saved.');}};
 function cardRecord(profileId,id){
  const state=load(profileId),sealed=state.records.get(String(id));if(!sealed)fail('missing','That saved card no longer exists.');
  try{const payload=open(profileId,sealed);if(payload.kind!=='card')fail('missing','That saved card no longer exists.');return {id:sealed.id,kind:'card',revision:revisionOf(payload),...cardFields(payload.card),createdAt:payload.createdAt,updatedAt:payload.updatedAt};}
  catch(error){if(error instanceof VaultError)throw error;fail('corrupt','That saved card cannot be read.');}
 }
 function commitCards(profileId,state,records){
  if(state.broken)fail('corrupt','This vault contains an unreadable item. Nothing was changed.');
  commitRecords(profileId,state,records);
 }
 function commitRecords(profileId,state,records){
  const next={...state,records,index:null};persist(profileId,next);state.records=records;state.index=null;
 }

 // --- operations ---------------------------------------------------------------------------------------------------
 const api={
  /** Status for the UI without touching secrets. */
  status(profileId){
   if(isLocked())return {ok:false,locked:true,available:usable(),code:'locked',message:tr('pw.vault.unlockFirst','Unlock your saved passwords and cards first.')};
   try{const state=load(profileId);const count=[...indexOf(profileId).values()].filter(e=>e.kind==='login').length;return {ok:true,locked:false,available:usable(),count,cardCount:[...indexOf(profileId).values()].filter(e=>e.kind==='card').length,unreadable:state.broken};}
   catch(error){return {ok:false,available:usable(),code:error.code||'error',message:error.code?error.message:tr('pw.vault.keyUnreadable','The password vault can’t be opened on this account.')};}
  },
  list(profileId){return [...indexOf(profileId).values()].filter(e=>e.kind==='login').map(meta).sort(byHostThenUser);},
  never(profileId){return [...indexOf(profileId).values()].filter(e=>e.kind==='never').map(e=>({id:e.id,origin:e.origin})).sort((a,b)=>a.origin.localeCompare(b.origin));},
  get(profileId,id){
   const state=load(profileId);const sealed=state.records.get(String(id));if(!sealed)fail('missing',tr('pw.vault.missing','That item no longer exists.'));
   try{const payload=open(profileId,sealed);if(payload.kind!=='login')fail('missing',tr('pw.vault.missing','That item no longer exists.'));return {id:sealed.id,revision:revisionOf(payload),origin:payload.origin,username:payload.username,...(payload.nickname?{nickname:payload.nickname}:{}),password:payload.password,note:payload.note||'',hasTotp:Boolean(payload.totp),createdAt:payload.createdAt,updatedAt:payload.updatedAt};}
   catch(error){if(error instanceof VaultError)throw error;fail('corrupt',tr('pw.vault.unreadableItem','That item can’t be read.'));}
  },
  /** The sealed login payload itself (seed included). Internal: callers below never hand it out. */
  loginPayload(profileId,id){
   const state=load(profileId);const sealed=state.records.get(String(id));if(!sealed)fail('missing',tr('pw.vault.missing','That item no longer exists.'));
   try{const payload=open(profileId,sealed);if(payload.kind!=='login')fail('missing',tr('pw.vault.missing','That item no longer exists.'));return payload;}
   catch(error){if(error instanceof VaultError)throw error;fail('corrupt',tr('pw.vault.unreadableItem','That item can’t be read.'));}
  },
  /** Puts the previous password back (the current one becomes the newest history entry, so it can be swapped again). Bumps the revision. -> {id, historyCount} */
  restorePrevious(profileId,id){
   const payload=api.loginPayload(profileId,id),state=load(profileId);
   const history=Array.isArray(payload.history)?payload.history:[];if(!history.length)fail('missing',tr('pw.vault.noHistory','There is no previous password for this login.'));
   const [previous,...rest]=history;
   const next={...payload,password:previous.password,revision:nextRevision(payload),updatedAt:now(),history:[{password:payload.password,at:now()},...rest].slice(0,HISTORY_MAX)};
   const records=new Map(state.records);records.set(String(id),seal(profileId,String(id),next));commitRecords(profileId,state,records);
   return {id:String(id),historyCount:next.history.length};
  },
  /** Sets (text or {secret,...}), replaces or removes (null) the 2FA seed of one login. Bumps the revision, so an approval bound to the old one goes stale. -> {id, hasTotp, describe} */
  setTotp(profileId,id,input,expectedRevision){
   const next=totpFrom(input);if(next===undefined)fail('invalid-totp','Choose a 2FA setup key to save, or remove it.');
   const payload=api.loginPayload(profileId,id),state=load(profileId);
   if(expectedRevision!==undefined)expectRevision(payload,expectedRevision);
   const {totp:_old,...rest}=payload; // rest keeps the password history
   const records=new Map(state.records);records.set(String(id),seal(profileId,String(id),withTotp({...rest,revision:nextRevision(payload),updatedAt:now()},next)));commitRecords(profileId,state,records);
   return {id:String(id),hasTotp:Boolean(next),describe:totpLib.describe(next)};
  },
  /** Adds a login, or updates the password/note of the same site + username. -> {id, created, changed} */
  save(profileId,input){
   const next=fields(input),state=load(profileId),index=indexOf(profileId),nextTotp=totpFrom(input.totp);
   for(const entry of index.values())if(entry.kind==='login'&&entry.origin===next.origin&&entry.username===next.username){
    const current=api.get(profileId,entry.id),old=api.loginPayload(profileId,entry.id).totp;
    // A save without a seed leaves the saved one alone; with a seed it sets or replaces it (an import of a file that carries 2FA keys).
    const totpSame=nextTotp===undefined||(nextTotp===null?!old:totpLib.same(old,nextTotp));
    const nicknameSame=input.nickname===undefined||(current.nickname||'')===next.nickname;
    if(current.password===next.password&&(current.note===next.note||!input.note)&&totpSame&&nicknameSame)return {id:entry.id,created:false,changed:false};
    const keep=nextTotp===undefined?old:nextTotp;
    const oldPayload=api.loginPayload(profileId,entry.id);
    const payload=withHistory(withTotp({kind:'login',revision:nextRevision(current),...next,nickname:input.nickname===undefined?(current.nickname||''):next.nickname,note:input.note===undefined?current.note:next.note,createdAt:current.createdAt,updatedAt:now()},keep),oldPayload,next.password);
    const records=new Map(state.records);records.set(entry.id,seal(profileId,entry.id,payload));commitRecords(profileId,state,records);return {id:entry.id,created:false,changed:true};
   }
   if(state.records.size>=MAX_RECORDS)fail('full',tr('pw.vault.full','This vault is full.'));
   const id=randomBytes(16).toString('hex');
   if(state.records.has(id))fail('conflict','A saved item identifier collided. Nothing was changed.');
   const records=new Map(state.records);records.set(id,seal(profileId,id,withTotp({kind:'login',revision:1,...next,createdAt:now(),updatedAt:now()},nextTotp||undefined)));commitRecords(profileId,state,records);
   return {id,created:true,changed:true};
  },
  /** Edits one item (site, username, password, note). Refuses to collide with another item of the same site + username. */
  update(profileId,id,patch){
   const current=api.get(profileId,id),state=load(profileId);
   const next=fields({origin:patch.origin??current.origin,username:patch.username??current.username,password:patch.password??current.password,note:patch.note??current.note,nickname:patch.nickname===undefined?current.nickname:patch.nickname});
   for(const entry of indexOf(profileId).values())if(entry.kind==='login'&&entry.id!==current.id&&entry.origin===next.origin&&entry.username===next.username)fail('duplicate',tr('pw.vault.duplicate','You already have a password saved for that username on that site.'));
   // The seed survives an edit of the site, username, password or note (the sealed record is rebuilt, so it is carried over on purpose).
   const patchTotp=totpFrom(patch.totp),keepTotp=patchTotp===undefined?api.loginPayload(profileId,current.id).totp:patchTotp;
   const oldPayload=api.loginPayload(profileId,current.id);
   const records=new Map(state.records);records.set(current.id,seal(profileId,current.id,withHistory(withTotp({kind:'login',revision:nextRevision(current),...next,createdAt:current.createdAt,updatedAt:now()},keepTotp),oldPayload,next.password)));commitRecords(profileId,state,records);
   return {id:current.id};
  },
  remove(profileId,id){const kind=indexOf(profileId).get(String(id))?.kind;if(kind==='mask'||kind==='connection')fail('missing',tr('pw.vault.missing','That item no longer exists.'));/* masks go through maskRemove, the key through connectionRemove */const state=load(profileId),records=new Map(state.records);if(!records.delete(String(id)))fail('missing',tr('pw.vault.missing','That item no longer exists.'));commitRecords(profileId,state,records);return true;},
  addNever(profileId,origin){
   const normalized=normalizeOrigin(origin);if(!normalized)fail('invalid',tr('pw.vault.invalidOrigin','Enter a website address that starts with http:// or https://.'));
   const state=load(profileId);
   for(const entry of indexOf(profileId).values())if(entry.kind==='never'&&entry.origin===normalized)return {id:entry.id,created:false};
   const id=randomBytes(16).toString('hex');if(state.records.has(id))fail('conflict','A saved item identifier collided. Nothing was changed.');const records=new Map(state.records);records.set(id,seal(profileId,id,{kind:'never',origin:normalized,createdAt:now()}));commitRecords(profileId,state,records);return {id,created:true};
  },
  removeNever(profileId,id){if(indexOf(profileId).get(String(id))?.kind!=='never')fail('missing','That item no longer exists.');return api.remove(profileId,id);},
  isNever(profileId,origin){const normalized=normalizeOrigin(origin);if(!normalized)return true;return [...indexOf(profileId).values()].some(e=>e.kind==='never'&&e.origin===normalized);},
  /** Logins to offer on a page: exact, then https-upgrade, then same-site; no secrets. */
  match(profileId,pageUrl){
   const found=[];
   for(const entry of indexOf(profileId).values()){if(entry.kind!=='login')continue;const kind=classify(entry.origin,pageUrl);if(kind)found.push({...meta(entry),match:kind});}
   return found.sort((a,b)=>RANK[a.match]-RANK[b.match]||byHostThenUser(a,b));
  },
  /** What a fill needs, nothing else. */
  secret(profileId,id,expectedRevision,{totp=false,identifier=false}={}){
   const item=api.get(profileId,id);if(expectedRevision!==undefined)expectRevision(item,expectedRevision);
   // Each use sees only what it types: the 2FA fill gets the seed and NOT the password, the username-only step of a two-page sign-in gets neither, a password fill never gets the seed.
   if(totp)return {origin:item.origin,username:item.username,totp:api.loginPayload(profileId,id).totp||null};
   if(identifier)return {origin:item.origin,username:item.username};
   return {origin:item.origin,username:item.username,password:item.password};
  },
  /** Every login with secrets: export and the weak/reused check only (callers are gated). */
  all(profileId){return [...indexOf(profileId).values()].filter(e=>e.kind==='login').map(e=>api.get(profileId,e.id)).sort(byHostThenUser);},
  // --- email masks (desktop/passwords/masks.cjs) ---------------------------------------------------------------------
  // Two more sealed record kinds in the same per-profile file: one `connection` (which mask service, its API key, two switches) and a
  // `mask` per address made through it (site, address, the service's own id, last known on/off). The key never leaves this module except
  // through connection(), which only the main-process mask service calls.
  masks(profileId){return [...indexOf(profileId).values()].filter(e=>e.kind==='mask').map(e=>({id:e.id,origin:e.origin,address:e.address,provider:e.provider,remoteId:e.remoteId,enabled:e.enabled,createdAt:e.createdAt})).sort((a,b)=>b.createdAt-a.createdAt||a.address.localeCompare(b.address));},
  maskAdd(profileId,input){
   const origin=normalizeOrigin(input.origin);if(!origin||origin.length>LIMITS.origin)fail('invalid',tr('pw.vault.invalidOrigin','Enter a website address that starts with http:// or https://.'));
   const address=clean(input.address,LIMITS.address,'Address',{required:true,trim:true}),provider=clean(input.provider,32,'Service',{required:true}),remoteId=clean(input.remoteId,LIMITS.remoteId,'Mask id',{required:true});
   const state=load(profileId);
   if([...indexOf(profileId).values()].filter(e=>e.kind==='mask').length>=MAX_MASKS)fail('full',tr('pw.vault.maskFull','This list is full. Delete masks you no longer use.'));
   if(state.records.size>=MAX_RECORDS)fail('full',tr('pw.vault.full','This vault is full.'));
   const id=randomBytes(16).toString('hex');
   state.records.set(id,seal(profileId,id,{kind:'mask',origin,address,provider,remoteId,enabled:input.enabled!==false,createdAt:now()}));state.index=null;persist(profileId,state);return {id};
  },
  maskSet(profileId,id,patch){
   const state=load(profileId),sealed=state.records.get(String(id));if(!sealed)fail('missing',tr('pw.vault.missing','That item no longer exists.'));
   let payload;try{payload=open(profileId,sealed);}catch{fail('corrupt',tr('pw.vault.unreadableItem','That item can’t be read.'));}
   if(payload.kind!=='mask')fail('missing',tr('pw.vault.missing','That item no longer exists.'));
   if(typeof patch.enabled==='boolean')payload.enabled=patch.enabled;
   state.records.set(sealed.id,seal(profileId,sealed.id,payload));state.index=null;persist(profileId,state);return true;
  },
  maskRemove(profileId,id){
   const state=load(profileId),entry=indexOf(profileId).get(String(id));if(!entry||entry.kind!=='mask')fail('missing',tr('pw.vault.missing','That item no longer exists.'));
   state.records.delete(entry.id);state.index=null;persist(profileId,state);return true;
  },
  /** The mask service's connection without the key: {provider, offer, note} or null. */
  connectionMeta(profileId){const entry=[...indexOf(profileId).values()].find(e=>e.kind==='connection');return entry?{id:entry.id,provider:entry.provider,offer:entry.offer,note:entry.note}:null;},
  /** The connection WITH its key. Main-process mask service only. */
  connection(profileId){
   const entry=[...indexOf(profileId).values()].find(e=>e.kind==='connection');if(!entry)return null;
   try{const payload=open(profileId,load(profileId).records.get(entry.id));return {id:entry.id,provider:payload.provider,key:payload.key,offer:payload.offer!==false,note:payload.note!==false};}
   catch{fail('corrupt',tr('pw.vault.unreadableItem','That item can’t be read.'));}
  },
  connectionSet(profileId,input){
   const provider=clean(input.provider,32,'Service',{required:true}),key=clean(input.key,LIMITS.key,'Key',{required:true,trim:true});
   const state=load(profileId),existing=[...indexOf(profileId).values()].find(e=>e.kind==='connection');
   const id=existing?existing.id:randomBytes(16).toString('hex');
   if(!existing&&state.records.size>=MAX_RECORDS)fail('full',tr('pw.vault.full','This vault is full.'));
   state.records.set(id,seal(profileId,id,{kind:'connection',provider,key,offer:input.offer!==false,note:input.note!==false,createdAt:now()}));state.index=null;persist(profileId,state);return {id};
  },
  /** Drops the connection and every mask record of this profile (the masks at the service are not touched). */
  connectionRemove(profileId){
   const state=load(profileId);let any=false;
   for(const entry of indexOf(profileId).values())if(entry.kind==='connection'||entry.kind==='mask'){state.records.delete(entry.id);any=true;}
   if(any){state.index=null;persist(profileId,state);}return any;
  },
  // --- sync (desktop/sync/sections/passwords.cjs) ---------------------------------------------------------------------
  // The account copy of the saved logins (kind `login` only: never masks, the connection or the "never save" rows). The vault's own files and records are unchanged; these only read and write whole logins by id, keep an item's id, and
  // write the file ONCE per batch. A failure carries a code and fixed text, never a site, username or password.
  /** Every login with its secrets, as the sync section carries it: {id, origin, username, password, note, createdAt, updatedAt}. */
  syncRead(profileId){return api.all(profileId).map(e=>({id:e.id,origin:e.origin,username:e.username,password:e.password,note:e.note||'',createdAt:e.createdAt,updatedAt:e.updatedAt}));},
  /** put: logins to write under THEIR ids (a login already here is replaced; the same site and username under another id is one login, the newer content stays under the account's id); remove: ids of logins to delete. -> {skipped: ids that were refused} */
  syncApply(profileId,{put=[],remove=[]}={}){
   const state=load(profileId),index=indexOf(profileId),skipped=[];let changed=false;
   for(const id of remove){const entry=index.get(String(id));if(entry&&entry.kind==='login'){state.records.delete(entry.id);index.delete(entry.id);changed=true;}}
   for(const item of put){
    try{
     if(!item||typeof item.id!=='string'||!SAFE_RECORD.test(item.id))throw new Error('id');
     const next=fields(item),createdAt=Number.isFinite(item.createdAt)?item.createdAt:now(),updatedAt=Number.isFinite(item.updatedAt)?item.updatedAt:createdAt;
     const own=index.get(item.id);if(own&&own.kind!=='login')throw new Error('kind');
     const twin=[...index.values()].find(e=>e.kind==='login'&&e.id!==item.id&&e.origin===next.origin&&e.username===next.username);
     let payload={kind:'login',...next,createdAt,updatedAt};
     if(twin){const old=api.get(profileId,twin.id);if(old.updatedAt>updatedAt)payload={kind:'login',origin:old.origin,username:old.username,password:old.password,note:old.note,createdAt:old.createdAt,updatedAt:old.updatedAt};state.records.delete(twin.id);index.delete(twin.id);}
     if(!own&&!twin&&state.records.size>=MAX_RECORDS)throw new Error('full');
     state.records.set(item.id,seal(profileId,item.id,payload));index.set(item.id,{id:item.id,kind:'login',origin:payload.origin,username:payload.username,createdAt:payload.createdAt,updatedAt:payload.updatedAt});changed=true;
    }catch{skipped.push(item&&typeof item.id==='string'?item.id:'');}
   }
   if(changed){state.index=null;persist(profileId,state);}
   return {skipped};
  },
  /** First sync: a login here that means the same as one on the account takes the account's id (the record is sealed again under it). map: Map(oldId -> newId). */
  syncRekey(profileId,map){
   const state=load(profileId),index=indexOf(profileId);let changed=false;
   for(const [from,to] of map){
    const entry=index.get(String(from));if(!entry||entry.kind!=='login'||typeof to!=='string'||!SAFE_RECORD.test(to)||state.records.has(to))continue;
    const old=api.get(profileId,entry.id);state.records.delete(entry.id);
    state.records.set(to,seal(profileId,to,{kind:'login',origin:old.origin,username:old.username,password:old.password,note:old.note,createdAt:old.createdAt,updatedAt:old.updatedAt}));changed=true;
   }
   if(changed){state.index=null;persist(profileId,state);}
  },
  /** Text kept beside the vault that must not be plain (the sync base copy of the logins): sealed with its own key made from the vault's master key (AES-256-GCM, HKDF-SHA256), base64 of iv + tag + ciphertext. */
  sealText(profileId,text){
   profileCheck(profileId);const key=Buffer.from(crypto.hkdfSync('sha256',loadMaster(true),Buffer.from(profileId,'utf8'),Buffer.from('acira-passwords/sync-base/v1'),32)),iv=randomBytes(12);
   const cipher=crypto.createCipheriv('aes-256-gcm',key,iv,{authTagLength:16});const ct=Buffer.concat([cipher.update(String(text),'utf8'),cipher.final()]);
   return Buffer.concat([iv,cipher.getAuthTag(),ct]).toString('base64');
  },
  openText(profileId,sealed){
   profileCheck(profileId);const bytes=Buffer.from(String(sealed),'base64');if(bytes.length<28)throw new Error('bad text');
   const key=Buffer.from(crypto.hkdfSync('sha256',loadMaster(true),Buffer.from(profileId,'utf8'),Buffer.from('acira-passwords/sync-base/v1'),32));
   const decipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16});decipher.setAuthTag(bytes.subarray(12,28));
   return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8');
  },
  cards(profileId){return [...indexOf(profileId).values()].filter(e=>e.kind==='card').map(e=>({...e,expired:e.expiryYear<new Date(now()).getUTCFullYear()||e.expiryYear===new Date(now()).getUTCFullYear()&&e.expiryMonth<new Date(now()).getUTCMonth()+1})).sort((a,b)=>a.nickname.localeCompare(b.nickname)||a.network.localeCompare(b.network)||a.last4.localeCompare(b.last4));},
  cardMetadata(profileId,id){return cardMetadata(String(id),cardRecord(profileId,id),now());},
  saveCard(profileId,input){
   const next=cardFields(input),state=load(profileId);
   for(const entry of indexOf(profileId).values())if(entry.kind==='card'){
    const current=cardRecord(profileId,entry.id);if(current.number!==next.number)continue;
    if(['cardholder','nickname','expiryMonth','expiryYear'].every(key=>current[key]===next[key]))return {card:cardMetadata(current.id,current,now()),status:'unchanged'};
    fail('conflict','This card is already saved with different details. Edit the existing card.');
   }
   if(state.records.size>=MAX_RECORDS)fail('full','This vault is full.');
   const id=randomBytes(16).toString('hex');if(state.records.has(id))fail('conflict','A saved item identifier collided. Nothing was changed.');
   const payload={kind:'card',revision:1,card:next,createdAt:now(),updatedAt:now()};
   const records=new Map(state.records);records.set(id,seal(profileId,id,payload));commitCards(profileId,state,records);
   return {card:cardMetadata(id,{...next,revision:1,createdAt:payload.createdAt,updatedAt:payload.updatedAt},now()),status:'saved'};
  },
  updateCard(profileId,id,expected,patch){
   if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!['number','cardholder','expiryMonth','expiryYear','nickname'].includes(key)))fail('invalid-card','Enter valid card details. Security codes cannot be saved.');
   const current=cardRecord(profileId,id);expectRevision(current,expected);
   const next=cardFields(Object.fromEntries(['number','cardholder','expiryMonth','expiryYear','nickname'].map(key=>[key,patch[key]===undefined?current[key]:patch[key]])));
   if(['number','cardholder','nickname','expiryMonth','expiryYear'].every(key=>current[key]===next[key]))return {card:cardMetadata(current.id,current,now()),status:'unchanged'};
   for(const entry of indexOf(profileId).values())if(entry.kind==='card'&&entry.id!==current.id&&cardRecord(profileId,entry.id).number===next.number)fail('conflict','This card is already saved.');
   const state=load(profileId),revision=nextRevision(current),payload={kind:'card',revision,card:next,createdAt:current.createdAt,updatedAt:now()};
   const records=new Map(state.records);records.set(current.id,seal(profileId,current.id,payload));commitCards(profileId,state,records);
   return {card:cardMetadata(current.id,{...next,revision,createdAt:current.createdAt,updatedAt:payload.updatedAt},now()),status:'updated'};
  },
  removeCard(profileId,id,expected){const current=cardRecord(profileId,id);expectRevision(current,expected);const state=load(profileId),records=new Map(state.records);records.delete(current.id);commitCards(profileId,state,records);return true;},
  cardSecret(profileId,id,expected){const current=cardRecord(profileId,id);expectRevision(current,expected);return {...cardMetadata(current.id,current,now()),number:current.number};},
  itemMetadata(profileId,id){
   profileCheck(profileId);const entry=indexOf(profileId).get(String(id));if(!entry||!['login','card'].includes(entry.kind))fail('missing','That saved item no longer exists.');
   const card=entry.kind==='card'?api.cardMetadata(profileId,id):null;
   const descriptor=entry.kind==='login'?{origin:entry.origin,username:entry.username}:Object.fromEntries(['nickname','network','last4','cardholder','expiryMonth','expiryYear','expired'].map(key=>[key,card[key]]));
   return {itemRef:{id:entry.id,revision:entry.revision,kind:entry.kind},profileId,descriptor};
  },
  captureItemStamp(profileId,id,expectedRevision){
   const metadata=api.itemMetadata(profileId,id);if(metadata.itemRef.revision!==expectedRevision)fail('conflict','This saved item changed.');
   if(!mutationTokens.has(profileId))invalidate(profileId);
   const stamp=Object.freeze({});retainedStamps.set(stamp,{profileId,token:mutationTokens.get(profileId)});return stamp;
  },
  itemStampCurrent(stamp){const retained=stamp&&retainedStamps.get(stamp);return Boolean(retained&&mutationTokens.get(retained.profileId)===retained.token);},
  closeItemUse(stamp){
   // Only a successful original native one-item use transfers its opaque stamp
   // across key-cache closure. Ordinary Lock invalidates every existing stamp.
   if(!api.itemStampCurrent(stamp))fail('conflict','This saved item changed.');
   const {profileId}=retainedStamps.get(stamp);api.lock();
   const next=Object.freeze({});retainedStamps.set(next,{profileId,token:mutationTokens.get(profileId)});return next;
  },
  removeProfile(profileId){profileCheck(profileId);invalidate(profileId);profiles.delete(profileId);for(const name of [fileOf(profileId),`${fileOf(profileId)}.bak`])try{fs.rmSync(name,{force:true});}catch{}return true;},
  removeAll(profileId){
   if(!enforced)return api.removeProfile(profileId);
   const state=load(profileId),index=indexOf(profileId);
   if(state.broken)fail('corrupt','This vault contains an unreadable item. Nothing was changed.');
   const records=new Map(state.records);let removed=0;
   for(const entry of index.values())if(entry.kind==='login'){records.delete(entry.id);removed++;}
   if(removed)commitRecords(profileId,state,records);return removed;
  },
  lock(){locked=true;for(const profileId of mutationTokens.keys())invalidate(profileId);profiles.clear();master?.fill(0);master=null;},
  unlock(){locked=false;},
  get locked(){return isLocked();},
  /** Agent layer hook: false = the lock is not enforced (the agent is OFF, upstream behaviour); true = it is. Turning it on does NOT unlock or lock by itself: pair it with lock(). */
  setLockEnforced(on){enforced=on!==false;},
  get lockEnforced(){return enforced;},
  available:()=>usable(),
 };
 return api;
}
/** Production key wrapper over Electron's safeStorage (DPAPI on Windows). */
function safeStorageKeys(safeStorage,{platform=process.platform}={}){
 return {
  available:()=>{try{return Boolean(safeStorage?.isEncryptionAvailable());}catch{return false;}},
  strong:()=>{try{return platform!=='linux'||typeof safeStorage.getSelectedStorageBackend==='function'&&['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(safeStorage.getSelectedStorageBackend());}catch{return false;}},
  wrap:buffer=>safeStorage.encryptString(buffer.toString('base64')),
  unwrap:blob=>Buffer.from(safeStorage.decryptString(blob),'base64'),
 };
}
module.exports={createVault,safeStorageKeys,VaultError,LIMITS,MAX_RECORDS,MAX_MASKS};
