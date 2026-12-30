'use strict';
// Tab sleep: hidden tabs are first frozen (no timers or scripts, memory kept) and, after a longer idle time, discarded
// (the native page is closed; URL, title, icon and history stay in the tab list and the page reloads when it is opened).
// This module decides; desktop/main.cjs supplies the adapter that actually touches pages.
// 14.7: pinned tabs and Favorites are never frozen, nor a tab with an upload under way or a media card showing. When a tab is unloaded is as before.
// Freezing and unloading are separate questions, and one class is newly frozen: a tab that is only held from UNLOADING (UNLOAD_ONLY: an editable box, a canvas, a typed
// form; it never froze before). Such a tab is frozen only when BOTH hold: it kept working while hidden (a quiet one is left exactly as before: Chromium's own slowing of
// hidden pages is enough), and it has opened no WebSocket or EventSource since its last navigation (a page that misses its own heartbeats would reconnect at every
// thaw). It is left running again as soon as freezing it stops saving anything. Every other tab of the class stays running exactly as before.
// Only that newly frozen class runs again for a few seconds about once a minute, so its changed title or icon (an unread count) shows within about a minute. A tab
// frozen as before 14.7 stays frozen until it is opened or unloaded: the thaw would spend about as much as freezing it saves (measured: 0.74 to 0.81 million
// instructions a second for each tab, against 0.003 frozen).
// The protections mirror Chromium's performance manager (BSD-3-Clause, see THIRD_PARTY_NOTICES.md): chrome/browser/performance_manager/policies/
// discard_eligibility_policy.cc (visible, recently audible 1 min, audible, picture-in-picture, PDF, non-web, notifications, capture, active, pinned,
// DevTools, background title/icon updates, form interactions and edits) and components/performance_manager/freezing/{freezing_policy,cannot_freeze_reason}.cc.
// Chromium's Memory Saver waits 2, 4 or 6 hours (memory_saver_mode_policy.cc); Acira offers 5 minutes to 4 hours.
// 14.7: with no time chosen, hidden tabs are unloaded 5 to 13 minutes after being left on every computer (a Mac already did: its memory reading counts only free pages,
// so it reads short nearly always): once frozen long enough, oldest first, two a sweep; the 15 minute default then only bounds those still waiting their turn.
const DEFAULTS=Object.freeze({enabled:true,idleMinutes:15,neverSleep:[]});
const IDLE_CHOICES=[5,15,30,60,120];

/** Did the person choose the sleep time themselves? `picked` is the mark the list in Settings sets (settings.memorySaverChosen, kept OUTSIDE settings.memorySaver, so that an
 *  older build can still save that setting). Without it, a stored time other than the default can only be theirs. The default alone is no choice: the whole setting is stored
 *  as soon as anything in its panel is changed. The panel shows by the same rule (memory-saver.tsx). */
function sleepTimeChosen(value,picked){
 return picked===true||Boolean(value&&typeof value==='object')&&value.idleMinutes!==DEFAULTS.idleMinutes&&memorySaverChoice(value).idleMinutes===value.idleMinutes;
}

/** Validated memory saver settings; anything malformed falls back to the defaults. */
function memorySaverChoice(value){
 const source=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
 const idleMinutes=Number.isInteger(source.idleMinutes)&&source.idleMinutes>=1&&source.idleMinutes<=720?source.idleMinutes:DEFAULTS.idleMinutes;
 const neverSleep=Array.isArray(source.neverSleep)?[...new Set(source.neverSleep.filter(item=>typeof item==='string').map(normalizeSite).filter(Boolean))].slice(0,100):[];
 return {enabled:source.enabled!==false,idleMinutes,neverSleep};
}
/** "https://Mail.Example.com/inbox", "mail.example.com" and "*.example.com" all name a host. */
function normalizeSite(value){
 const text=String(value||'').trim().toLowerCase();if(!text||text.length>253)return null;
 const bare=text.replace(/^https?:\/\//,'').replace(/^\*\./,'').replace(/[/?#].*$/,'').replace(/:\d+$/,'').replace(/\.$/,'');
 return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(bare)?bare:null;
}
// Calls, chat and music keep running in the background by design (Dia ships a similar keep-alive list, see docs/launch/research/DIA_PACKAGE_STUDY.md).
const KEEP_ALIVE=Object.freeze(['meet.google.com','zoom.us','zoom.com','teams.microsoft.com','teams.live.com','discord.com','slack.com','webex.com','whereby.com','skype.com','open.spotify.com','music.youtube.com','music.apple.com','soundcloud.com','deezer.com','tidal.com','pandora.com','web.whatsapp.com','web.telegram.org','messenger.com','twitch.tv']);
function neverSleeps(url,list){
 let host;try{host=new URL(url).hostname.toLowerCase();}catch{return false;}
 return [...KEEP_ALIVE,...list].some(site=>host===site||host.endsWith('.'+site));
}

/** Real memory pressure: less than 12% of the machine's memory free, and never less than 1 GB (so a 4 GB laptop acts at 1 GB, a 32 GB desktop at 3.8 GB). */
function underPressure({free,total}){return Number.isFinite(free)&&Number.isFinite(total)&&total>0&&free<Math.max(1024*1024*1024,total*.12);}
/** What the computer can really hand out (15.1). A Mac keeps nearly all its memory in use: `free` counts only the untouched pages, a few hundred MB on an ordinary day, while the files it has cached
 *  and what programs marked purgeable are given back at once. Read by `free` alone a Mac looked short of memory nearly always, so a tab the person had told to sleep after 4 hours went after 5
 *  minutes. `info` is Electron's process.getSystemMemoryInfo() (KB; `fileBacked` and `purgeable` are there on a Mac only). */
function roomNow(info){const kb=value=>Number.isFinite(value)?value:0;return {free:(kb(info?.free)+kb(info?.fileBacked)+kb(info?.purgeable))*1024,total:kb(info?.total)*1024};}
// Under pressure, and always while no time has been chosen, a hidden tab that has been frozen long enough is discarded without waiting for the idle time, oldest first, a
// couple per sweep so the machine gets room without every background tab vanishing at once. The same protections apply: nothing audible, edited, pinned or kept awake is
// touched. A pinned tab loses its protection under real pressure only.
const PRESSURE_BUDGET=2;
// What stops only the UNLOAD (14.7): a page with an editable box, a canvas or a typed form (closing it could lose something; freezing it loses nothing). Every other
// reason, one added later included, also keeps the page running (never frozen). What keeps a page running without touching its unload (a pinned tab, a Favorite, a media
// card, an upload, a title that changes in the thaws) is the adapter's keepsRunning.
const UNLOAD_ONLY=Object.freeze(['editable-or-canvas-content','edited-form']);
function blocksFreeze(reason){return Boolean(reason)&&!UNLOAD_ONLY.includes(reason);}
// The short thaw of a newly frozen page: THAW_EVERY_MS after it froze it runs for THAW_FOR_MS, then goes through the same checks as before any freeze, and the next one is set.
// Together they are a little over a minute on purpose: Chromium runs the timers of a long-hidden page no sooner than a minute after they last ran, so on a cycle just over
// a minute they are due as soon as the thaw begins (measured: on a cycle of exactly 60 s a page's timer could fall after the 5 s and wait for the next thaw, 90 s).
// The tabs frozen in one pass share a timer; the 30 s sweep has its own pace, which this does not touch.
const THAW_EVERY_MS=57*1000,THAW_FOR_MS=5*1000;
// What "keeps working" means: the page's own process used at least BUSY_SHARE of one core, measured from sweep to sweep over BUSY_WINDOW_MS (at least BUSY_MIN_SPAN_MS,
// to take in the once-a-minute timers of a hidden page), before the 5 minutes are up. Measured on 28 Nov: a quiet hidden page reads 0.01 to 0.03 % of a core, two
// pages kept busy by a worker and by server pushes 1.5 to 1.9 %, and a frozen page's short thaw costs about what 0.01 % does. 0.3 % is ten times the busiest quiet one.
const BUSY_SHARE=.003,BUSY_WINDOW_MS=2*60*1000,BUSY_MIN_SPAN_MS=90*1000;
// Each short thaw is judged: it must have cost under THAW_PAYS of what the page used before in the same time (a page fed by server pushes works through everything that
// arrived, in its thaw: freezing it saves nothing), or the tab is left running until it has been shown again.
const THAW_PAYS=.25;
// A title or icon change that a short thaw brings out keeps that page running for as long as such changes keep coming: until it has had none for this long. It does not
// keep it from being unloaded (it would have been frozen, and unloaded in its time).
const BACKGROUND_LIVE_MS=5*60*1000;
const laterDefault=(run,ms)=>{const timer=setTimeout(run,ms);timer.unref?.();return()=>clearTimeout(timer);};
function createTabSleep({adapter,settings,timePicked=()=>false,now=Date.now,freezeAfterMs=5*60*1000,discardAfterMs,retryMs=10*60*1000,memory=()=>({free:require('node:os').freemem(),total:require('node:os').totalmem()}),room=memory,thawEveryMs=THAW_EVERY_MS,thawForMs=THAW_FOR_MS,later=laterDefault,onThawPass=null,busyShare=BUSY_SHARE,busyWindowMs=BUSY_WINDOW_MS,busyMinSpanMs=BUSY_MIN_SPAN_MS,thawPays=THAW_PAYS}){
 const records=new Map();
 // frozen: the page is stopped, since frozenAt. held: it is of the new class (held from unloading, stopped because it kept working). hold: what its own check found when it
 // froze (a stopped page cannot change it). thawing: it was let run for its short thaw and has not been dealt with since; thawedUntil: its few seconds are not over;
 // judged: a held tab's thaw is to be weighed (thawFrom: its CPU time as it began). samples: its process's CPU time at the last sweeps; rate: the share of a core it used
 // when it was found working. noSaving: freezing it saved nothing, so it is not frozen again until it has been shown. touches: counts the tab being shown.
 const record=id=>{let value=records.get(id);if(!value){value={lastVisible:now(),frozen:false,held:false,frozenAt:0,hold:null,thawing:false,thawedUntil:0,judged:false,thawFrom:null,samples:[],rate:0,noSaving:false,retryAfter:0,touches:0};records.set(id,value);}return value;};
 const thaw=async(id,item)=>{item.frozen=false;item.hold=null;try{await adapter.unfreeze(id);return true;}catch{return false;}};
 /** The share of a core the tab's process used over the samples held, or null while they are too few to say. */
 const share=item=>{const first=item.samples[0],last=item.samples[item.samples.length-1];if(!first||last.at-first.at<busyMinSpanMs)return null;return (last.seconds-first.seconds)/((last.at-first.at)/1000);};
 /** What a short thaw that has ended showed: 'working' (freeze it again), 'quiet' (it has stopped working: left running, as before) or 'no-saving'. `spent`: CPU seconds
  *  of the thaw, or null when it cannot be told (then it is left running, as before). */
 const weigh=(item,spent)=>{
  if(spent===null||spent<busyShare*thawForMs/1000)return 'quiet';
  return item.rate&&spent>item.rate*thawPays*(thawEveryMs+thawForMs)/1000?'no-saving':'working';
 };
 // One pass at a time: the sweep's own and those of the short thaw must not look at the same tab together.
 let queue=Promise.resolve(),stopped=false;const timers=new Set();
 const queued=(only,thawing)=>{const next=queue.then(()=>pass(only,thawing));queue=next.catch(()=>{});return next;};
 /** One pass over the tabs that have a native page. Returns what it did, for tests and the task view. */
 const sweep=()=>queued(null);
 /** Runs `work` after `ms`, unless stop() came first. */
 function plan(work,ms){
  if(stopped)return;let cancel=null;
  cancel=later(()=>{timers.delete(cancel);return stopped?undefined:work();},ms);
  if(cancel)timers.add(cancel);
 }
 /** The passes of the short thaw: the first (`thawing`) lets the tabs that are due run; `thawForMs` later the second ends it. */
 const thawPass=(ids,thawing)=>queued(ids,thawing).then(result=>{onThawPass?.(result);return result;}).catch(()=>undefined);
 const planThaw=ids=>plan(()=>thawPass(ids,true),thawEveryMs);
 // The clock may not read a whole thawForMs later when the timer fires: the pass that ends the thaw ends it for each of these tabs whatever the clock says.
 const planEnd=ids=>plan(()=>{for(const id of ids){const item=records.get(id);if(item)item.thawedUntil=0;}return thawPass(ids,false);},thawForMs);
 /** `only`: the pass of a short thaw, over those tabs alone. It unloads nothing, so unloading keeps the sweep's own pace. */
 async function pass(only,thawing=false){
  const choice=memorySaverChoice(settings()),report={frozen:[],woke:[],slept:[],thawed:[],protected:{}};
  const tabs=adapter.tabs(),live=new Set(tabs.map(tab=>tab.id));
  for(const id of records.keys())if(!live.has(id))records.delete(id);
  const discardMs=discardAfterMs??choice.idleMinutes*60*1000,time=now();
  // A time the person chose holds until the computer is really short (`room`). With none chosen nothing changes: `memory`, the older and stricter reading.
  let pressure=false;try{pressure=choice.enabled&&underPressure(sleepTimeChosen(settings(),timePicked())?room():memory());}catch{}
  // `sooner` is about when; `pressure` stays the memory reading, which is also what lets a pinned tab go. An explicit discardAfterMs (the test knob) is a chosen time.
  const sooner=pressure||(choice.enabled&&discardAfterMs===undefined&&!sleepTimeChosen(settings(),timePicked()));
  let budget=PRESSURE_BUDGET;if(sooner)tabs.sort((a,b)=>(records.get(a.id)?.lastVisible??time)-(records.get(b.id)?.lastVisible??time));
  report.pressure=pressure;
  const wake=async(id,item)=>{item.held=false;item.thawing=false;if(await thaw(id,item))report.woke.push(id);};
  // The processes' CPU times, read once a pass and only when a tab asks: {key, seconds} for a tab's own process, null when it cannot be told apart from others.
  let meter;const cpuOf=id=>{try{if(meter===undefined)meter=adapter.meter?.()||null;return meter?meter(id)||null:null;}catch{return null;}};
  /** The short thaw's pass: a frozen tab whose time has come runs again (a little early counts; a timer set for an earlier freeze does not). */
  const shortThaw=async(id,item)=>{if(!thawing||time-item.frozenAt<thawEveryMs-1000)return;const from=item.held?cpuOf(id):null;if(await thaw(id,item)){item.thawing=true;item.thawedUntil=time+thawForMs;item.judged=item.held;item.thawFrom=from;report.thawed.push(id);}};
  for(const tab of tabs){
   if(only&&!only.has(tab.id))continue;
   const item=record(tab.id);
   // The page's own state is the truth: main thaws a page itself before it needs it (it is shown or closed, or asked about unsaved work), and a debugger that goes takes the freeze with it.
   if(adapter.isFrozen){const is=Boolean(adapter.isFrozen(tab.id));if(is!==item.frozen){item.frozen=is;item.hold=null;item.held=false;if(is)item.frozenAt=time;}}
   if(adapter.isVisible(tab.id)){item.lastVisible=time;item.thawedUntil=0;item.judged=false;item.noSaving=false;item.samples=[];if(item.frozen)await wake(tab.id,item);item.thawing=false;continue;}
   if(!choice.enabled){item.thawedUntil=0;item.judged=false;if(item.frozen)await wake(tab.id,item);item.thawing=false;continue;}
   const idle=time-item.lastVisible,early=sooner&&budget>0&&idle>=freezeAfterMs&&idle<discardMs,limit=early?freezeAfterMs:discardMs;
   // Whether it keeps working while hidden, from the sweeps of the last minutes (never from a thaw's few seconds).
   if(!only&&!item.frozen&&!item.thawing&&idle>=freezeAfterMs-busyWindowMs){
    const got=cpuOf(tab.id);
    if(!got)item.samples=[];else{if(item.samples.length&&item.samples[0].key!==got.key)item.samples=[];item.samples.push({at:time,key:got.key,seconds:got.seconds});while(item.samples.length>2&&time-item.samples[1].at>=busyWindowMs)item.samples.shift();}
   }
   if(idle<Math.min(freezeAfterMs,discardMs))continue;
   if(item.frozen&&!item.held){
    // Frozen as before 14.7 (a page that may be unloaded): not woken to be asked, and left until it is old enough to go. What must run wakes it (a pin, a Favorite).
    const running=adapter.keepsRunning?.(tab);if(running){report.protected[tab.id]=running;await wake(tab.id,item);continue;}
    if(only||idle<limit||time<item.retryAfter)continue;
    await thaw(tab.id,item);
   }else if(item.frozen){
    // A tab of the new class. It is not woken to be asked again: what its own check found cannot have changed. What main knows itself can (a download, a permission, the never-sleep list, an unpin, memory running short) and is asked without waking it.
    const outside=await adapter.protectedReason(tab,choice,{pressure,sweep:true,frozen:true});
    const running=blocksFreeze(outside)?outside:adapter.keepsRunning?.(tab);
    if(running){report.protected[tab.id]=running;await wake(tab.id,item);continue;}
    const held=outside||item.hold;
    if(held)report.protected[tab.id]=held;
    if(only){await shortThaw(tab.id,item);continue;}
    if(held||idle<limit||time<item.retryAfter)continue;
    item.held=false;await thaw(tab.id,item);
   }
   // Running its few seconds: left alone until they are over. The sweep cuts them short only for a tab it is due to let go, which one of the new class never is.
   if(item.thawedUntil){if(time<item.thawedUntil&&(idle<limit||item.judged))continue;item.thawedUntil=0;}
   // A page with a connection of its own that pushes to it is never newly frozen.
   const pushed=Boolean(adapter.pushes?.(tab));
   let working=false;
   if(item.judged){
    item.judged=false;
    const at=cpuOf(tab.id),verdict=weigh(item,at&&item.thawFrom&&at.key===item.thawFrom.key?at.seconds-item.thawFrom.seconds:null);
    if(verdict==='working'&&!pushed)working=true;else{item.held=false;item.thawing=false;item.samples=[];if(verdict==='no-saving'){item.noSaving=true;report.protected[tab.id]='freezing-saves-nothing';}}
   }
   if(!working&&!item.noSaving&&!pushed){const used=share(item);if(used!==null&&used>=busyShare){working=true;item.rate=used;}}
   // A tab that is not working is asked exactly as before 14.7 (its first reason ends it: held, nothing more is run in its page). For one that keeps working the adapter is
   // asked for everything that keeps a page running first, so that what is left holds only its unload. `pressure`: a pinned tab keeps its page only while there is none.
   const context=working?{pressure,sweep:true}:{pressure};
   const touches=item.touches,reason=await adapter.protectedReason(tab,choice,context);
   // The check waits on the page: the person may have come to this tab meanwhile.
   if(item.touches!==touches||adapter.isVisible(tab.id))continue;
   if(reason){report.protected[tab.id]=item.noSaving?'freezing-saves-nothing':reason;if(!working||blocksFreeze(reason)){item.thawing=false;continue;}}
   else if(!only&&idle>=limit&&time>=item.retryAfter){
    const result=await adapter.sleep(tab.id);
    if(result?.slept){report.slept.push(tab.id);records.delete(tab.id);if(early)budget--;continue;}
    item.retryAfter=time+retryMs;report.protected[tab.id]=result?.reason||'not-safe';
   }
   if(!item.frozen&&idle>=freezeAfterMs){
    // Pinned tabs and Favorites are never frozen, and what the person can still work from outside the page (the sidebar's Play, an upload) keeps it running; when it unloads is not touched.
    const running=adapter.keepsRunning?.(tab);if(running){report.protected[tab.id]??=running;item.thawing=false;continue;}
    // A frozen page keeps its Web Locks, so a tab that 14.7 newly stops is asked for one.
    if(reason&&await adapter.locked?.(tab)){report.protected[tab.id]='holding-lock';item.thawing=false;continue;}
    try{if(await adapter.freeze(tab.id)){item.frozen=true;item.held=Boolean(reason);item.frozenAt=now();item.hold=reason||null;item.samples=[];report.frozen.push(tab.id);}}catch{}
    item.thawing=false;
   }
  }
  if(report.thawed.length)planEnd(new Set(report.thawed));
  // Only what 14.7 newly stops gets the short thaw; a tab frozen as before 14.7 stays frozen until it is opened or unloaded.
  const newly=report.frozen.filter(id=>records.get(id)?.held);
  if(newly.length&&thawEveryMs>0)planThaw(new Set(newly));
  return report;
 }
 /** The window is going away: no short thaw is ended after this. */
 function stop(){stopped=true;for(const cancel of timers)try{cancel();}catch{}timers.clear();}
 /** Call when a tab is shown or touched so the idle clock restarts. */
 function touch(id){const item=record(id);item.lastVisible=now();item.retryAfter=0;item.thawedUntil=0;item.thawing=false;item.judged=false;item.noSaving=false;item.samples=[];item.touches++;}
 /** The user's own "Unload tab" (a tab's menu, a group's, a workspace's; named Put to sleep up to 13.9): the same adapter.sleep as the sweep, none of the waiting.
  *  `explicit` (13.10) is the person's request itself: it also unloads a pinned tab and skips the sweep's own keep-awake reasons (the never-sleep list, notification sites, recent sound, background title changes); sound, camera, typed input and downloads still keep a tab.
  *  The tab on screen, anything protectedReason names (audio, capture, edits, ...) and a page that asks to stay all stay awake, each with its reason.
  *  The Memory Saver switch does not matter: it governs the automatic sleep, this is a request. A tab with no native page is already asleep (or gone) and is listed apart.
  *  Returns {slept: ids, stayed: {id: reason}, asleep: ids}. */
 async function sleepNow(ids,options){
  const choice=memorySaverChoice(settings()),report={slept:[],stayed:{},asleep:[]},context=options?.explicit?{explicit:true}:undefined;
  const byId=new Map(adapter.tabs().map(tab=>[tab.id,tab]));
  const one=async id=>{
   const tab=byId.get(id);
   if(!tab){report.asleep.push(id);return;}
   if(adapter.isVisible(id)){report.stayed[id]='visible';return;}
   // A frozen page cannot run the safety check (the sweep wakes it before an unload too); the next sweep freezes it again if it stays.
   await wakeForCheck(id);
   const reason=await adapter.protectedReason(tab,choice,context);
   if(reason){report.stayed[id]=reason;return;}
   const result=await adapter.sleep(id);
   if(result?.slept){report.slept.push(id);records.delete(id);}else report.stayed[id]=result?.reason||'not-safe';
  };
  const wanted=[...new Set((Array.isArray(ids)?ids:[]).filter(id=>typeof id==='string'))];
  // A few at a time: each check may wait on its page for a moment, and a workspace can hold dozens of tabs.
  for(let at=0;at<wanted.length;at+=SLEEP_NOW_BATCH)await Promise.all(wanted.slice(at,at+SLEEP_NOW_BATCH).map(id=>one(id).catch(()=>{report.stayed[id]='not-safe';})));
  return report;
 }
 /** Would `id` stay awake if it were unloaded now (13.10: asked of the tab on screen before the person is moved off it)? Null when it may go, else the reason. Changes nothing but a frozen page, woken for the check as sleepNow does. */
 async function check(id,options){
  const choice=memorySaverChoice(settings()),tab=adapter.tabs().find(item=>item.id===id);
  if(!tab)return 'gone';
  await wakeForCheck(id);
  return await adapter.protectedReason(tab,choice,options?.explicit?{explicit:true}:undefined)||null;
 }
 async function wakeForCheck(id){const item=records.get(id);if(item?.frozen||adapter.isFrozen?.(id))await thaw(id,item||record(id));}
 /** Whether `id` is running only for its short thaw: what its page does now it would not have done before 14.7. */
 return {sweep,sleepNow,touch,check,stop,frozen:id=>!!records.get(id)?.frozen,thawing:id=>!!records.get(id)?.thawing};
}
const SLEEP_NOW_BATCH=4;
/** Why a tab stayed awake, in the few kinds the toast can say plainly: 'screen' (it is the tab on screen), 'media' (sound, camera, microphone, screen, video, picture-in-picture),
 *  'edits' (typed form input, a password, a chosen file, an editable page or canvas), or 'other'. */
function stayAwakeKind(reason){
 if(reason==='visible')return 'screen';
 if(['audio','recently-audible','capturing','playing-media-or-live-stream','picture-in-picture'].includes(reason))return 'media';
 if(['edited-form','credential-or-file-input','editable-or-canvas-content'].includes(reason))return 'edits';
 return 'other';
}
/** Runs inside the page (serialised with toString): is it safe to close? Edited fields, credentials, editable/canvas pages and live media are not.
 *  skipSelects (13.5): true leaves the drop-downs out. A select that differs from its default is reported with select:true so the caller can ask whether the PERSON ever touched one (inspectLive). */
function inspectPage(skipSelects){
 const controls=document.querySelectorAll('input,textarea,select');if(controls.length>5000||document.getElementsByTagName('*').length>50000)return {safe:false,reason:'page-too-large'};
 // A looping video with its sound off (a page's background or hero clip) has no place to lose and nothing to hear: it starts again when the page wakes. Anything else that plays, and any live stream, keeps the tab awake.
 const ambient=media=>media.tagName==='VIDEO'&&media.loop===true&&(media.muted===true||media.volume===0)&&!(media.srcObject instanceof MediaStream);
 const playing=()=>{for(const media of document.querySelectorAll('audio,video'))if(!media.paused&&!media.ended&&!ambient(media)||media.srcObject instanceof MediaStream&&media.srcObject.getTracks().some(track=>track.readyState==='live'))return true;return false;};
 const secret=element=>element.tagName==='INPUT'&&Boolean(element.type==='password'&&element.value||element.type==='file'&&element.files.length);
 // An editable box, a canvas or a typed form stops only the unload (UNLOAD_ONLY). What is also true of such a page and keeps it RUNNING is said beside the reason, in `live`: the first reason found would hide it.
 const held=found=>{const live=[...controls].some(secret)?'credential-or-file-input':playing()?'playing-media-or-live-stream':null;return live?{...found,live}:found;};
 if(document.designMode==='on'||document.querySelector('[contenteditable]:not([contenteditable="false"]),canvas'))return held({safe:false,reason:'editable-or-canvas-content'});
 for(const element of controls){
  if(element.tagName==='INPUT'){if(secret(element))return {safe:false,reason:'credential-or-file-input'};if(['checkbox','radio'].includes(element.type)){if(element.checked!==element.defaultChecked)return held({safe:false,reason:'edited-form'});}else if(!['hidden','button','submit','reset','image','file'].includes(element.type)){const baseline=document.createElement('input');for(const name of ['type','min','max','step','value'])if(element.hasAttribute(name))baseline.setAttribute(name,element.getAttribute(name));if(element.value!==baseline.value)return held({safe:false,reason:'edited-form'});}}
  else if(element.tagName==='TEXTAREA'&&element.value!==element.defaultValue)return held({safe:false,reason:'edited-form'});
  else if(element.tagName==='SELECT'){if(skipSelects===true)continue;const options=[...element.options],selected=options.filter(option=>option.selected).map(option=>option.index),defaults=options.filter(option=>option.defaultSelected).map(option=>option.index);if(!element.multiple&&!defaults.length&&options.length)defaults.push(0);if(JSON.stringify(selected)!==JSON.stringify(defaults))return held({safe:false,reason:'edited-form',select:true});}
 }
 if(playing())return {safe:false,reason:'playing-media-or-live-stream'};
 return {safe:true};
}
// What the page check runs in the page: picture-in-picture and PDF (Chromium's discard_eligibility_policy.cc) on top of inspectPage. skipSelects: see inspectPage.
function sleepProbe(skipSelects){return `(()=>{if(document.pictureInPictureElement)return {safe:false,reason:'picture-in-picture'};if(document.contentType==='application/pdf')return {safe:false,reason:'pdf'};return (${inspectPage.toString()})(${skipSelects===true});})()`;}
// 13.5: the page preload (desktop/page-input-preload.cjs) records whether the person ever touched a drop-down in this document. It lives in Electron's isolated world 999 (the
// world of contextIsolation preloads), out of reach of the page's scripts. Anything but a clear {touched:false} (no preload, a page that never ran it, an error, a slow page) is "unknown".
const SELECT_WORLD=999;
const SELECT_RECORD="(()=>{const record=window.__aciraSelectRecord;return record&&record.v===1&&typeof record.touched==='boolean'?{touched:record.touched,nav:String(record.nav||''),baseline:record.baseline===true}:null;})()";
/** The page check for a live page (webContents): inspectPage in the page itself, and, only when a drop-down differs from its default, whether the page's own script put it there.
 *  A select the person never touched (no trusted change, key, pointer or click on a select since the document began) is not an edit: the check runs again without the selects.
 *  The document must have been reached by an ordinary navigation, or by Back / Forward when it is the page Acira restored itself on waking a tab (appRestored): after a person's own Back, Reload or
 *  anything unknown Chromium may have put an earlier choice of theirs back into a drop-down. Everything else is as before, and every doubt keeps the tab awake: the record unreadable, touched or of
 *  an unknown kind, or any other reason found. Rejects when the page does not answer in `ms`. */
async function inspectLive(wc,ms=1500,appRestored=false){
 const within=promise=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('slow')),ms);})]).finally(()=>clearTimeout(timer));};
 const untouched=()=>within(Promise.resolve().then(()=>wc.executeJavaScriptInIsolatedWorld(SELECT_WORLD,[{code:SELECT_RECORD}]))).then(value=>Boolean(value)&&value.touched===false&&(value.nav==='navigate'||appRestored===true&&value.nav==='back_forward'),()=>false);
 let found=await within(Promise.resolve(wc.executeJavaScript(sleepProbe(false))));
 // Only a drop-down that differs from its default asks about the record (every other page costs nothing extra). The second pass leaves the drop-downs out, so the record is read again
 // alongside it: if the document was replaced in between, the new one must be trusted too.
 if(found&&found.safe===false&&found.select===true&&await untouched()){const [second,again]=await Promise.all([within(Promise.resolve(wc.executeJavaScript(sleepProbe(true)))),untouched()]);if(again)found=second;}
 return found;
}
// A frozen page keeps its Web Locks, and another tab of the same site then waits for them with no end: a visible tab could hang behind a hidden one. Chromium's freezing
// policy keeps such a page running (cannot_freeze_reason.cc, held Web Lock). Asked only before a freeze that 14.7 adds (a page held from unloading). The page asks for a
// lock of its own to learn which of the origin's holders it is.
const LOCK_PROBE="(async()=>{if(!navigator.locks)return false;const name='acira-sleep-check-'+Math.random().toString(36).slice(2);return navigator.locks.request(name,async()=>{const {held}=await navigator.locks.query(),mine=held.find(lock=>lock.name===name)?.clientId;return held.some(lock=>lock.name!==name&&lock.clientId===mine);});})()";
/** Whether the page holds a Web Lock. Anything but a clear no (an error, a slow page, another shape of answer) counts as yes. */
async function holdsLock(wc,ms=1500){
 let timer;
 try{return await Promise.race([Promise.resolve(wc.executeJavaScript(LOCK_PROBE)),new Promise(resolve=>{timer=setTimeout(()=>resolve(true),ms);})])!==false;}
 catch{return true;}finally{clearTimeout(timer);}
}
/** The page's own part of the answer about a tab that keeps working (main's protectedReason, after everything main knows itself): `found` is inspectLive's. What keeps
 *  the page running comes first, then what holds it from unloading. null: it may be unloaded. (Every other caller, the sweep for a quiet tab included, answers with the
 *  first reason found, as before 14.7.) */
function sweepReason(found){
 if(found?.live)return found.live;
 return found?.safe?null:(found?.reason||'unsafe');
}
// What main learns from the requests it already sees (14.7; request-pipeline.cjs observers: no new Electron listener, nothing is changed or held).
// Pushes: a WebSocket (resourceType 'webSocket') or an EventSource (a request asking for text/event-stream) opened by a page, one of its frames or its dedicated worker
// names that page (checked in Electron 45.2.1). A shared or service worker's socket does not name a page (a WebSocket of theirs is not seen at all): such a worker is not
// stopped with the page, so the page's heartbeats do not depend on it.
function asksForEventStream(headers){for(const name in headers||{})if(name.toLowerCase()==='accept')return String(headers[name]).includes('text/event-stream');return false;}
// Uploads: a page with an upload under way is not frozen, since the page's own script usually feeds it (the next part, the next file). An upload is a POST, PUT or PATCH that carries a file from the disk, or
// UPLOAD_MIN_BYTES of data, or a blob (its size is not told) for as long as it is in the air; a beacon is none. After one that was large, or took UPLOAD_LONG_MS, the
// page is left running UPLOAD_GRACE_MS more, for the gap before the next part.
const UPLOAD_MIN_BYTES=1024*1024,UPLOAD_LONG_MS=3000,UPLOAD_GRACE_MS=30*1000;
/** 'large', 'blob' or null: what kind of upload a request's details (onBeforeRequest) are. */
function uploadKind(details){
 if(!details||!['POST','PUT','PATCH'].includes(details.method)||details.resourceType==='ping'||!Array.isArray(details.uploadData))return null;
 let bytes=0,blob=false;
 for(const part of details.uploadData){if(part?.file)return 'large';if(part?.blobUUID)blob=true;bytes+=part?.bytes?.length||0;}
 return bytes>=UPLOAD_MIN_BYTES?'large':blob?'blob':null;
}
/** `observe(session, observer)` is request-pipeline.cjs observeRequests. uploading(webContentsId): that page has an upload under way, or had one a moment ago.
 *  pushes(webContentsId): it has opened a WebSocket or an EventSource since the document on screen began. navigated(webContentsId, since): a new document was committed,
 *  whose navigation began at `since`: what was opened before that went with the old one. */
function createRequestWatch({observe,now=Date.now}){
 const watched=new WeakSet(),flying=new Map(),ended=new Map(),pushed=new Map();   // flying: webContentsId -> Map(request -> {at, large}); pushed: webContentsId -> when the last connection was opened
 function notify(session,phase,details){
  const page=details?.webContentsId;if(!(page>0))return;
  if(phase==='sendHeaders'){if(asksForEventStream(details.requestHeaders))pushed.set(page,now());return;}
  if(phase==='before'&&details.resourceType==='webSocket'){pushed.set(page,now());return;}
  const key=session+':'+details.id;
  if(phase==='before'){const kind=uploadKind(details);if(!kind)return;let list=flying.get(page);if(!list)flying.set(page,list=new Map());list.set(key,{at:now(),large:kind==='large'});return;}
  const list=flying.get(page),item=list?.get(key);if(!item)return;
  list.delete(key);if(!list.size)flying.delete(page);
  if(item.large||now()-item.at>=UPLOAD_LONG_MS)ended.set(page,now());
 }
 let sessions=0;
 return {
  watch(session){if(!session||watched.has(session))return;watched.add(session);const number=++sessions;observe(session,{phases:['before','sendHeaders','completed','error'],notify:(phase,details)=>notify(number,phase,details)});},
  pushes:page=>pushed.has(page),
  navigated(page,since){const at=pushed.get(page);if(at!==undefined&&at<since)pushed.delete(page);},
  uploading(page){if(flying.has(page))return true;const at=ended.get(page);if(at===undefined)return false;if(now()-at<UPLOAD_GRACE_MS)return true;ended.delete(page);return false;},
 };
}
/** Stops and restarts a page (Page.setWebLifecycleState over a lease on the page's shared debugger, page-debugger.cjs). `entryOf(id)` is main's record of the page,
 *  `shown(id)` whether it is on screen. A freeze takes a moment to land: if the tab is shown, closed or asked for in that moment, the page is thawed again at once. */
function createFreezer({entryOf,acquire,shown}){
 const send=(lease,state)=>lease.sendCommand('Page.setWebLifecycleState',{state});
 async function freeze(id){
  const entry=entryOf(id),wc=entry?.view.webContents;
  if(!wc||wc.isDestroyed()||entry.frozen||entry.freezing)return false;
  const lease=acquire(wc,'sleep');if(!lease)return false;
  entry.thawWanted=false;
  entry.freezing=(async()=>{
   try{await send(lease,'frozen');}catch{lease.release();return false;}
   if(entry.thawWanted||entry.closing||shown(id)||entryOf(id)!==entry){try{await send(lease,'active');}catch{}lease.release();return false;}
   entry.frozen=true;entry.freezeLease=lease;lease.quiet=true;
   lease.onDetach?.(()=>{if(entry.freezeLease===lease){entry.frozen=false;entry.freezeLease=null;}});
   return true;
  })();
  try{return await entry.freezing;}finally{entry.freezing=null;}
 }
 async function thaw(id){
  const entry=entryOf(id),wc=entry?.view.webContents;
  if(!wc||wc.isDestroyed())return false;
  if(entry.freezing){entry.thawWanted=true;await entry.freezing;}
  if(!entry.frozen)return true;
  entry.frozen=false;const lease=entry.freezeLease;entry.freezeLease=null;if(lease)lease.quiet=false;
  try{if(lease)await send(lease,'active');}catch{}
  lease?.release();return true;
 }
 return {set:(id,frozen)=>frozen?freeze(id):thaw(id),isFrozen:id=>Boolean(entryOf(id)?.frozen)};
}
// A page whose title or icon changes while it is in the background is kept awake (Chromium's rule: chat and mail unread counts). The change counts
// only for a hidden page that has finished loading and has been left alone for BACKGROUND_UPDATE_GRACE_MS: since it was last on screen, since it
// was opened, and since its page last finished loading. Up to 14.0 the clock was "last on screen" alone, which is nothing for a tab opened in the
// background and never looked at: the first title it set while loading marked it for good, so the sweep and every bulk Unload skipped it until
// somebody looked at it once.
const BACKGROUND_UPDATE_GRACE_MS=10000;
function countsAsBackgroundUpdate({visible,discarding,loading,shownAt,openedAt,loadedAt,now}){
 if(visible||discarding||loading)return false;
 const since=Math.max(Number(shownAt)||0,Number(openedAt)||0,Number(loadedAt)||0);
 return since>0&&now-since>BACKGROUND_UPDATE_GRACE_MS;
}
module.exports={roomNow,sleepTimeChosen,BUSY_SHARE,BUSY_WINDOW_MS,BUSY_MIN_SPAN_MS,THAW_PAYS,THAW_EVERY_MS,THAW_FOR_MS,BACKGROUND_LIVE_MS,UPLOAD_MIN_BYTES,UPLOAD_LONG_MS,UPLOAD_GRACE_MS,uploadKind,createRequestWatch,asksForEventStream,UNLOAD_ONLY,blocksFreeze,holdsLock,sweepReason,createFreezer,LOCK_PROBE,underPressure,inspectPage,sleepProbe,inspectLive,SELECT_WORLD,SELECT_RECORD,createTabSleep,memorySaverChoice,normalizeSite,neverSleeps,stayAwakeKind,countsAsBackgroundUpdate,BACKGROUND_UPDATE_GRACE_MS,KEEP_ALIVE,DEFAULTS,IDLE_CHOICES};
