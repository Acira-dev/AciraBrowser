'use strict';
// Main-process side of in-page passwords: what the page preload reports, what Acira offers, what gets filled and saved.
// Every message is validated; the page origin and the tab always come from the browser process (`ownerOf`), never from the
// message. Secrets travel main -> page preload only on an explicit choice in Acira's own list. See PASSWORDS_SECURITY.md.
const {classify,displayHost,normalizeOrigin}=require('./origin-match.cjs');
const {generate}=require('./generator.cjs');
const {tr}=require('./text.cjs');

const CHANNELS=new Set(['acira:pw-focus','acira:pw-dismiss','acira:pw-key','acira:pw-submit','acira:pw-ready','acira:pw-form-gone','acira:pw-form-stays','acira:pw-username']);
const FIELD=/^f\d{1,6}$/,KINDS=new Set(['login','signup','change']),ROLES=new Set(['username','password','new-password','email']);
const PENDING_MS=15000,USERNAME_MS=5*60*1000,PROMPT_MS=30000,PROBE_MS=450,MAX_ITEMS=6,RATE_PER_SECOND=40;
const finite=n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<1e6;

/** FRAMES (14.9): a sign-in inside a frame of the page (Apple's on icloud.com is in a frame from idmsa.apple.com) is served by the frame's OWN address: `owner.frame` is
 *  that frame (never set for the page itself), `owner.url` its address. The rule, all of it:
 *   - which frames: an https frame directly inside the page, whose engine origin is the origin of its address (a sandboxed frame has none), inside a top page that is http or
 *     https (`page.frameOk(tabId, frame)`, against the tab's CURRENT main frame, asked again when a choice is made);
 *   - it is listed only logins saved for EXACTLY the frame's address (or saved on http for the same host, the https upgrade): never a "same site" row, since the person cannot
 *     see a frame's address; never the page's own logins; never a login of the page on top;
 *   - only after the person's own trusted click or key press in that frame (the page script does that), never because a script focused a field;
 *   - the list is drawn inside the frame's own box: `page.frameBox(tabId, frame)` asks the page around it by the engine's frame identity (never the frame's src); it is asked after
 *     every such announcement, saved login or not, so the page around cannot tell; the reported field must lie inside that box, else no list;
 *   - the list closes with the page around it (scroll, press outside, resize: the page script gets a passive "open" flag), with a tab switch and with the vault locking;
 *   - a choice is re-checked against the frame's address and the rules above, and is sent to that frame only (`page.sendFrame`);
 *   - a frame never saves, captures a user name, offers a strong password or an email mask.
 *  ui: {show(spec), hide(), focusPrompt()} (the native frame view); page: {send(tabId,channel,payload), sendFrame(frame,channel,payload), frameBox(tabId,frame), frameOk(tabId,frame), url(tabId), focus(tabId)}.
 *  `agentHolds(tabId)` (R101 W-GAPS-A): true while an agent run holds that tab. The browser's own saved-login list is the PERSON's door: CDP key events are
 *  `isTrusted`, so an agent that focused a password field and pressed ArrowDown + Enter would otherwise fill a real login with no vault card. While a run holds
 *  the tab the list is never offered, never moves and never fills; the agent's only way to a saved login is the vault tool with its per-use confirmation.
 *  Nothing changes for the person typing in their own tabs, and the tab gets the list back the moment the run lets go of it. */
/** `unlock(profileId)` (optional, Acira Agentic MVP): opens the vault with the OS check (Windows Hello / password) and resolves true when it is open.
 *  With it, a sign-in on a site still offers "Save password?" while the vault is locked; the OS check comes with the person's Save. */
function createPageBridge({service,ownerOf,ui,page,frameSlowMs=200,frameSettleMs=600,notify=()=>{},filled=()=>{},unlock=null,agentHolds=()=>false,now=Date.now,timers={setTimeout,clearTimeout}}){
 const vault=service.vault;
 const heldByAgent=tabId=>{try{return agentHolds(tabId)===true;}catch{return true;}};// a gate that broke is "held": the list stays closed
 let shown=null;// {tabId,docId,profileId,origin,mode:'suggest'|'save',items,index,info,pending}
 const pending=new Map();// tabId -> {docId,origin,profileId,url,kind,username,password,hadPrevious,at,timer}
 const usernames=new Map();// tabId -> {origin,username,at}: the username typed on a username-first page, in memory only, never saved by itself
 const buckets=new Map();

 function allowed(tabId){
  const t=now(),bucket=buckets.get(tabId)||{start:t,count:0};
  if(t-bucket.start>1000){bucket.start=t;bucket.count=0;}bucket.count++;buckets.set(tabId,bucket);
  if(buckets.size>200)for(const [key,value] of buckets)if(t-value.start>5000)buckets.delete(key);
  return bucket.count<=RATE_PER_SECOND;
 }
 /** While a list is shown or being placed, a press anywhere else that reaches the page's own contents (another frame of it) or the interface's (sidebar, toolbar, address field) closes it. Presses on the list's own view are not among them. */
 let stopWatch=null;
 function unwatch(){const stop=stopWatch;stopWatch=null;try{if(stop)stop();}catch{}}
 /** A press closes a suggest list or cancels a list being placed, and nothing else (a Save / Update prompt is never closed by it); no watch stays armed when there is neither. */
 function onPress(){if(shown&&shown.mode!=='suggest'){settle();return;}focusSeq++;pendingFrame=null;hide();}
 function settle(){if(!(shown&&shown.mode==='suggest')&&!pendingFrame)unwatch();}
 function watch(tabId){unwatch();try{stopWatch=page.watchPresses?page.watchPresses(tabId,onPress)||null:null;}catch{stopWatch=null;}}
 function hide(){
  focusSeq++;pendingFrame=null;// a list still being placed is cancelled by anything that closes
  unwatch();
  const was=shown;shown=null;if(!was)return;
  timers.clearTimeout(was.timer);
  try{ui.hide();}catch{}
  if(was.mode==='suggest'){deliver(was,'acira:pw-open',{docId:was.docId,open:false});if(was.frame)try{page.send(was.tabId,'acira:pw-open',{passive:true,open:false});}catch{}}
 }
 /** To the page's main frame, or to the very frame the list belongs to. */
 function deliver(target,channel,payload){if(target.frame){try{page.sendFrame(target.frame,channel,payload);}catch{}}else page.send(target.tabId,channel,payload);}
 /** The username from the previous step of this tab, only for the same exact origin and only while it is fresh. */
 function rememberedUsername(owner){
  const entry=usernames.get(owner.tabId);if(!entry)return '';
  if(now()-entry.at>USERNAME_MS||entry.origin!==normalizeOrigin(owner.url)||entry.profileId!==owner.profileId){usernames.delete(owner.tabId);return '';}
  return entry.username;
 }
 function usernameStep(owner,payload){
  const username=typeof payload.username==='string'?payload.username.trim():'';
  const origin=normalizeOrigin(owner.url);if(!origin||!username||username.length>512)return;
  usernames.set(owner.tabId,{origin,profileId:owner.profileId,username,at:now()});
 }
 function drop(tabId){const entry=pending.get(tabId);if(entry){timers.clearTimeout(entry.timer);timers.clearTimeout(entry.probe);pending.delete(tabId);}}

 // --- suggestions -----------------------------------------------------------------------------------------------------
 let focusSeq=0,pendingFrame=null,activeTab;
 const FRAME_KINDS=new Set(['exact','upgrade']);
 /** The field (in the frame's own coordinates) lying inside the frame's content box and the visible part of it: its place in the window, else null. */
 function placeIn(box,rect){
  if(!box||![box.x,box.y,box.width,box.height].every(finite)||!box.clip||![box.clip.x,box.clip.y,box.clip.width,box.clip.height].every(finite))return null;
  const slack=0.5;
  if(rect.x<-slack||rect.y<-slack||rect.x+rect.width>box.width+slack||rect.y+rect.height>box.height+slack)return null;
  const abs={x:box.x+rect.x,y:box.y+rect.y,width:rect.width,height:rect.height};
  if(abs.x<box.clip.x-slack||abs.y<box.clip.y-slack||abs.x+abs.width>box.clip.x+box.clip.width+slack||abs.y+abs.height>box.clip.y+box.clip.height+slack)return null;
  return abs;
 }
 function focus(owner,payload){
  const info=validInfo(payload);if(!info)return;
  if(owner.frame)return focusFrame(owner,payload,info);
  if(heldByAgent(owner.tabId)){if(shown?.tabId===owner.tabId)hide();return;}// an agent run holds this tab: no list, so no key of the agent can fill from it
  if(vault.status(owner.profileId).ok!==true)return;
  const items=[];
  if(info.role==='new-password')items.push({kind:'generate',label:tr('pw.bridge.strong','Use a strong password'),secondary:''});
  else if(info.kind!=='signup'){
   let matches=vault.match(owner.profileId,owner.url);
   if(info.identifier)matches=matches.filter(match=>match.username);// the user-name step has nothing to fill from a login saved without one
   const typed=info.usernameId?'':rememberedUsername(owner);// a password page without a username field: prefer the account just typed
   if(typed&&matches.some(m=>m.username===typed))matches=matches.filter(m=>m.username===typed);
   for(const match of matches.slice(0,MAX_ITEMS))items.push({kind:'login',id:match.id,label:match.username||tr('pw.frame.noUsername','No username'),secondary:match.match==='site'?displayHost(match.origin):''});
  }
  items.push(...maskRows(owner,info));
  if(!items.length){if(shown?.mode==='suggest'&&shown.tabId===owner.tabId)hide();return;}
  hide();
  shown={tabId:owner.tabId,docId:payload.docId,profileId:owner.profileId,private:Boolean(owner.private),origin:normalizeOrigin(owner.url),mode:'suggest',items,index:-1,info,rect:info.rect,frame:null};
  ui.show({mode:'suggest',tabId:owner.tabId,rect:info.rect,items:frameItems(items),index:-1});
  page.send(owner.tabId,'acira:pw-open',{docId:payload.docId,open:true});
  watch(owner.tabId);
 }
 /** A person-driven announcement from a frame inside the page. Where the frame sits is asked FIRST and always (saved login or not); everything else is judged when the answer is in. */
 function focusFrame(owner,payload,info){
  const seq=++focusSeq;pendingFrame={tabId:owner.tabId,frame:owner.frame};
  watch(owner.tabId);// a press elsewhere while the answer is awaited cancels the list as well
  let asked;try{asked=Promise.resolve(page.frameBox(owner.tabId,owner.frame));}catch{pendingFrame=null;settle();return;}
  const decide=box=>{
   if(seq!==focusSeq)return false;pendingFrame=null;
   if(!owner.active||(activeTab!==undefined&&activeTab!==owner.tabId))return false;// the tab was left meanwhile
   if(heldByAgent(owner.tabId)||vault.status(owner.profileId).ok!==true)return false;
   let allowed=false;try{allowed=page.frameOk(owner.tabId,owner.frame)===true;}catch{}
   const url=frameUrl(owner.frame);
   if(!allowed||!normalizeOrigin(url)||normalizeOrigin(url)!==normalizeOrigin(owner.url))return false;// not an https frame of the rules, or it moved
   if(info.kind==='signup'||info.role==='new-password'||info.role==='email'||(info.role!=='username'&&info.role!=='password'))return false;
   const rect=placeIn(box,info.rect);if(!rect)return false;
   let matches=vault.match(owner.profileId,url).filter(match=>FRAME_KINDS.has(match.match));// the frame's own address, exactly
   if(info.identifier)matches=matches.filter(match=>match.username);
   const typed=info.usernameId?'':rememberedUsername({...owner,url});
   if(typed&&matches.some(m=>m.username===typed))matches=matches.filter(m=>m.username===typed);
   const items=matches.slice(0,MAX_ITEMS).map(match=>({kind:'login',id:match.id,label:match.username||tr('pw.frame.noUsername','No username'),secondary:''}));
   if(!items.length)return false;
   hide();
   // the whole list must fit inside the frame's visible box (below the field, else above it); when it cannot, the view says so and nothing is shown
   const placed=ui.show({mode:'suggest',tabId:owner.tabId,rect,clip:box.clip,items:frameItems(items),index:-1});
   if(placed===false)return false;
   shown={tabId:owner.tabId,docId:payload.docId,profileId:owner.profileId,private:Boolean(owner.private),origin:normalizeOrigin(url),mode:'suggest',items,index:-1,info,rect,clip:box.clip,frame:owner.frame};
   deliver(shown,'acira:pw-open',{docId:payload.docId,open:true});
   try{page.send(owner.tabId,'acira:pw-open',{passive:true,open:true});}catch{}// the page around it closes the list on scroll, a press outside or a resize
   watch(owner.tabId);
   return true;
  };
  // A page that answers late is a page that was busy, and a scroll or press it was too busy to report reaches it a moment AFTER its answer. So when the answer took longer than frameSlowMs
  // the list waits a settle (frameSettleMs) in which any dismiss, press, resize or typing cancels it, and a list never flashes up for a page that is already moving. A page that answers at
  // once gets its list at once.
  const askedAt=Date.now();
  const finish=box=>{let shownNow=false;try{shownNow=decide(box);}finally{if(!shownNow&&seq===focusSeq)settle();}};// a page's own list that is still on screen keeps its watch
  asked.then(box=>{const late=Date.now()-askedAt>frameSlowMs;if(!late||!(frameSettleMs>0))return finish(box);setTimeout(()=>{if(seq===focusSeq)finish(box);},frameSettleMs);},()=>{if(seq===focusSeq){pendingFrame=null;settle();}});
 }
 /** The frame draws rows from {kind,label,secondary}; every mask row (new, earlier, waiting) shares the envelope icon. */
 const frameItems=items=>items.map(({kind,label,secondary})=>({kind:/^(mask|wait)/.test(kind)?'mask':kind,label,secondary}));
 /** Mask rows for an email field (or the email-like username of a sign-up form): earlier masks made for this site, then "Use an email mask". Only with a connected service and the offer on. */
 function maskRows(owner,info){
  if(!(info.role==='email'||(info.role==='username'&&info.kind==='signup'&&info.email)))return [];
  let offer=null;try{offer=service.masks?.offerFor(owner.profileId,owner.url)||null;}catch{offer=null;}
  if(!offer)return [];
  return [...offer.existing.map(({id,address})=>({kind:'mask-use',maskId:id,label:address,secondary:tr('pw.mask.usedHere','Made for this site')})),{kind:'mask-new',label:tr('pw.mask.use','Use an email mask'),secondary:offer.name}];
 }
 const frameUrl=frame=>{try{return String(frame.url||'');}catch{return '';}};
 function validInfo(p){
  if(!ROLES.has(p.role)||!KINDS.has(p.kind)||!FIELD.test(String(p.fieldId))||!p.rect||![p.rect.x,p.rect.y,p.rect.width,p.rect.height].every(finite))return null;
  const ids=list=>Array.isArray(list)&&list.length<=4&&list.every(id=>FIELD.test(String(id)));
  if(!ids(p.passwordIds)||!ids(p.freshIds)||(p.usernameId&&!FIELD.test(String(p.usernameId))))return null;
  return {role:p.role,kind:p.kind,email:p.email===true,identifier:p.identifier===true&&p.role==='username'&&p.kind==='login'&&p.passwordIds.length===0,fieldId:p.fieldId,usernameId:p.usernameId||'',passwordIds:p.passwordIds,freshIds:p.freshIds,rect:{x:p.rect.x,y:p.rect.y,width:Math.max(0,p.rect.width),height:Math.max(0,p.rect.height)}};
 }
 function choose(index){
  const current=shown;if(!current||current.mode!=='suggest'||!Number.isInteger(index)||index<0||index>=current.items.length)return;
  const item=current.items[index],tabId=current.tabId,url=current.frame?frameUrl(current.frame):page.url(tabId);// a frame's list is judged by the frame's own address
  if(heldByAgent(tabId)){hide();return;}// a run took the tab while the list was open: nothing is chosen from it any more
  if(current.waiting)return;// a mask is being made: the list shows "Making a mask…" until it is ready
  if(item.kind==='mask-new'&&url&&normalizeOrigin(url)===current.origin)return makeMask(current,tabId,url);
  hide();
  if(!url||normalizeOrigin(url)!==current.origin)return;// the tab moved on while the list was open
  if(current.frame){let allowed=false;try{allowed=page.frameOk(current.tabId,current.frame)===true;}catch{}if(!allowed)return;}// still an https frame of the rules, with an origin of its own
  if(item.kind==='mask-use'){
   const mask=service.masks?.find(current.profileId,item.maskId);
   if(!mask||!mask.enabled||!['exact','upgrade'].includes(classify(mask.origin,url)))return;// only a mask made for this very site, and only while it is on
   page.send(tabId,'acira:pw-fill',{docId:current.docId,usernameId:current.info.fieldId,username:mask.address});page.focus(tabId);return;
  }
  if(item.kind==='generate'){
   const password=generate();
   page.send(tabId,'acira:pw-fill',{docId:current.docId,passwordIds:current.info.freshIds,password});
   page.focus(tabId);return;
  }
  // The user-name page of a two-page sign-in has no password field: the page gets the user name and nothing else (the password never leaves the vault for this step),
  // and the next page, on the same site, offers the account just chosen first.
  const step=current.info.identifier===true;
  let secret;try{secret=vault.secret(current.profileId,item.id,undefined,step?{identifier:true}:undefined);}catch{return;}
  const kind=classify(secret.origin,url);
  if(!kind||(current.frame&&!FRAME_KINDS.has(kind)))return;// never fill a login the page isn't entitled to (also re-checked in main, not trusted from the list); in a frame only the frame's own address, never "same site"
  if(step){
   if(typeof secret.username!=='string'||!secret.username)return;
   deliver(current,'acira:pw-fill',{docId:current.docId,usernameId:current.info.usernameId,username:secret.username});
   usernameStep({tabId,profileId:current.profileId,url},{username:secret.username});
   page.focus(tabId);return;
  }
  deliver(current,'acira:pw-fill',{docId:current.docId,usernameId:current.info.usernameId,username:secret.username,passwordIds:current.info.passwordIds.slice(0,1),password:secret.password});
  /* Beta 14 (B4): one saved login filled is one use, counted by the fact only (never which site or account), and not from a private tab */
  if(!current.private)try{filled();}catch{}
  page.focus(tabId);
 }
 /** One new mask: the service is asked in the main process, once, after this click. The page learns only the address that goes into its field. */
 async function makeMask(current,tabId,url){
  current.items=[{kind:'wait',label:tr('pw.mask.making','Making a mask…'),secondary:''}];current.index=-1;current.waiting=true;
  ui.show({mode:'suggest',tabId,rect:current.rect,items:frameItems(current.items),index:-1});
  let made;
  try{made=await service.masks.create(current.profileId,{url});}
  catch(error){if(shown===current)hide();notify(error?.name==='MaskError'&&typeof error.message==='string'&&error.message?error.message:tr('pw.mask.err.generic','Something went wrong, and nothing was changed. Try again.'));return;}// only a MaskError's own calm words are shown: a disk or vault error's text (a path, an errno) never is
  if(shown===current)hide();
  const here=page.url(tabId);// the field is filled only if this very page is still showing
  if(here&&normalizeOrigin(here)===current.origin)page.send(tabId,'acira:pw-fill',{docId:current.docId,usernameId:current.info.fieldId,username:made.address});
  notify(tr('pw.mask.made','Email mask ready: {address}',{address:made.address}));
 }
 function key(owner,name){
  if(!shown||shown.mode!=='suggest'||shown.tabId!==owner.tabId||(shown.frame||null)!==(owner.frame||null))return;
  if(heldByAgent(owner.tabId)){hide();return;}// the arrow keys and Enter of an agent run never move or pick a row
  const count=shown.items.length;
  if(name==='Escape'){hide();return;}
  if(name==='ArrowDown')shown.index=(shown.index+1)%count;
  else if(name==='ArrowUp')shown.index=shown.index<=0?count-1:shown.index-1;
  else if(name==='Enter'){if(shown.index>=0)choose(shown.index);else hide();return;}
  ui.show({mode:'suggest',tabId:shown.tabId,rect:shown.rect,...(shown.clip?{clip:shown.clip}:{}),items:frameItems(shown.items),index:shown.index});
 }

 // --- sign-in submitted -----------------------------------------------------------------------------------------------
 function submit(owner,payload){
  if(!KINDS.has(payload.kind)||typeof payload.username!=='string'||payload.username.length>512||typeof payload.password!=='string'||!payload.password||payload.password.length>1024)return;
  const origin=normalizeOrigin(owner.url);if(!origin)return;
  hide();drop(owner.tabId);
  const entry={docId:payload.docId,origin,profileId:owner.profileId,url:owner.url,kind:payload.kind,username:payload.username.trim()||rememberedUsername(owner),password:payload.password,hadPrevious:payload.hadPrevious===true,at:now()};
  entry.timer=timers.setTimeout(()=>drop(owner.tabId),PENDING_MS);entry.timer?.unref?.();
  pending.set(owner.tabId,entry);
  probe(owner.tabId,entry);
 }
 /** Ask the tab's current document whether a sign-in form is showing; repeated until the attempt settles or expires. */
 function probe(tabId,entry){
  entry.probe=timers.setTimeout(()=>{if(pending.get(tabId)!==entry)return;page.send(tabId,'acira:pw-probe',{});probe(tabId,entry);},PROBE_MS);entry.probe?.unref?.();
 }
 /** The sign-in worked (the form is gone or the next page has none): decide whether to ask. */
 function succeeded(tabId,typing){
  const entry=pending.get(tabId);if(!entry)return;drop(tabId);usernames.delete(tabId);
  const status=vault.status(entry.profileId);
  if(status.ok!==true){
   // Acira Agentic MVP: the vault is locked until the OS unlock. Offer to save anyway (as a new login: what is saved cannot be read while locked);
   // Save asks for the unlock first, then saves (action below). Without an unlock path the offer stays off, as before.
   if(status.locked!==true||typeof unlock!=='function')return;
   hide();// a list that is still open closes first: its document must stop taking the arrow keys
   shown={tabId,docId:entry.docId,profileId:entry.profileId,origin:entry.origin,mode:'save',kind:'save',locked:true,username:entry.username||'',password:entry.password,items:[],index:-1};
   ui.show({mode:'save',tabId,kind:'save',host:displayHost(entry.origin),username:entry.username||'',masked:'•'.repeat(Math.min(12,entry.password.length)),focus:typing!==true,reveal:()=>entry.password});
   shown.timer=timers.setTimeout(()=>{if(shown?.mode==='save'&&shown.tabId===tabId)hide();},PROMPT_MS);shown.timer?.unref?.();
   return;
  }
  if(vault.isNever(entry.profileId,entry.origin))return;
  const same=vault.list(entry.profileId).filter(item=>item.origin===entry.origin);
  let target=entry.username?same.find(item=>item.username===entry.username):(same.length===1?same[0]:null);
  if(target){let current;try{current=vault.get(entry.profileId,target.id);}catch{return;}if(current.password===entry.password)return;}
  const kind=target?'update':'save',username=entry.username||target?.username||'';
  hide();// a list that is still open closes first: its document must stop taking the arrow keys
  shown={tabId,docId:entry.docId,profileId:entry.profileId,origin:entry.origin,mode:'save',kind,username,password:entry.password,items:[],index:-1};
  ui.show({mode:'save',tabId,kind,host:displayHost(entry.origin),username,masked:'•'.repeat(Math.min(12,entry.password.length)),focus:typing!==true,reveal:()=>entry.password});
  shown.timer=timers.setTimeout(()=>{if(shown?.mode==='save'&&shown.tabId===tabId)hide();},PROMPT_MS);shown.timer?.unref?.();
 }
 function ready(owner,payload){
  const entry=pending.get(owner.tabId);
  if(!entry||payload.docId===entry.docId||now()-entry.at>PENDING_MS)return;// same document: the form-gone/stays signals decide
  if(!Number.isInteger(payload.passwordFields)||payload.passwordFields<0)return;// -1: still loading, ask again
  if(payload.passwordFields===0)succeeded(owner.tabId,payload.typing===true);else drop(owner.tabId);
 }
 /** The frame's buttons: save/update, never for this site, or just close. */
 function action(name){
  const current=shown;if(!current||current.mode!=='save')return;
  hide();page.focus(current.tabId);
  if(current.locked&&(name==='save'||name==='never')){
   // Acira Agentic MVP: the OS unlock first (the person just chose), then the same save / never as below; a refused unlock saves nothing and says so.
   Promise.resolve().then(()=>unlock(current.profileId)).then(open=>{
    if(open!==true){notify(tr('pw.bridge.unlockToSave','Unlock your saved passwords to save this one'));return;}
    if(name==='never'){vault.addNever(current.profileId,current.origin);notify(tr('pw.bridge.never','Acira won’t offer to save passwords for {host}',{host:displayHost(current.origin)}));return;}
    vault.save(current.profileId,{origin:current.origin,username:current.username,password:current.password});notify(tr('pw.bridge.saved','Password saved'));
   }).catch(()=>notify(tr('pw.bridge.saveFailed','Couldn’t save that password')));
   return;
  }
  try{
   if(name==='save'){vault.save(current.profileId,{origin:current.origin,username:current.username,password:current.password});notify(current.kind==='update'?tr('pw.bridge.updated','Password updated'):tr('pw.bridge.saved','Password saved'));}
   else if(name==='never'){vault.addNever(current.profileId,current.origin);notify(tr('pw.bridge.never','Acira won’t offer to save passwords for {host}',{host:displayHost(current.origin)}));}
  }catch{notify(tr('pw.bridge.saveFailed','Couldn’t save that password'));}
 }

 /* A password manager extension that set chrome.privacy.services.passwordSavingEnabled to false has switched this built-in offer off for the profile. */
 const offByExtension=profileId=>{try{return require('../browser-services/extension-chrome-settings.cjs').passwordSavingOffByExtension(profileId);}catch{return false;}};
 function message(channel,event,payload){
  if(!CHANNELS.has(channel))return;
  const owner=ownerOf(event);
  const saveOffer=channel==='acira:pw-submit'||channel==='acira:pw-ready'||channel==='acira:pw-form-gone'||channel==='acira:pw-form-stays';
  if(!owner||owner.private||!service.enabled||service.locked===true&&!(saveOffer&&typeof unlock==='function')||offByExtension(owner.profileId)||!payload||typeof payload!=='object'||typeof payload.docId!=='string'||payload.docId.length>64)return;
  if(!normalizeOrigin(owner.url)||!allowed(owner.tabId))return;
  if(owner.frame&&!['acira:pw-focus','acira:pw-dismiss','acira:pw-key'].includes(channel))return;// a frame inside the page only works the saved-login list
  switch(channel){
   case 'acira:pw-focus':return owner.active?focus(owner,payload):undefined;
   case 'acira:pw-dismiss':
    if(pendingFrame&&pendingFrame.tabId===owner.tabId&&(!owner.frame||pendingFrame.frame===owner.frame)){focusSeq++;pendingFrame=null;}// a list still being placed does not open after this
    if(shown?.tabId===owner.tabId&&shown.mode==='suggest'&&(!owner.frame||shown.frame===owner.frame))hide();// the page around the list always closes it; a frame closes only its own
    settle();
    return;
   case 'acira:pw-key':return typeof payload.key==='string'&&owner.active?key(owner,payload.key):undefined;
   case 'acira:pw-submit':return submit(owner,payload);
   case 'acira:pw-username':return usernameStep(owner,payload);
   case 'acira:pw-ready':return ready(owner,payload);
   case 'acira:pw-form-gone':{const entry=pending.get(owner.tabId);if(entry&&entry.docId===payload.docId)succeeded(owner.tabId,false);return;}
   case 'acira:pw-form-stays':{const entry=pending.get(owner.tabId);if(entry&&entry.docId===payload.docId)drop(owner.tabId);return;}
  }
 }
 /** After every committed action of the window: a list or prompt belongs to its tab. */
 function onState(state){
  activeTab=state.activeTabId;if(pendingFrame&&state.activeTabId!==pendingFrame.tabId){focusSeq++;pendingFrame=null;}
  if(shown&&(state.activeTabId!==shown.tabId||state.activeBrowserProfileId&&state.activeBrowserProfileId!==shown.profileId))hide();
  for(const [tabId,entry]of pending)if(!state.tabs.some(tab=>tab.id===tabId&&(!tab.browserProfileId||tab.browserProfileId===entry.profileId)))drop(tabId);
  for(const tabId of [...usernames.keys()])if(!state.tabs.some(tab=>tab.id===tabId))usernames.delete(tabId);
  settle();
 }
 const locked=()=>{hide();for(const tabId of [...pending.keys()])drop(tabId);usernames.clear();};
 const unsubscribe=service.onLock?.(locked);
 return {message,choose,action,hide,onState,dispose(){locked();unsubscribe?.();},get shown(){return shown;},pendingFor:tabId=>pending.get(tabId)||null};
}
module.exports={createPageBridge,CHANNELS};
