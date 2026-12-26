'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Every wait on the person becomes an OS notification that says WHAT is waiting (AP-7, HUM-2, AC-14): an approval ("Approve purchase of $12.99 on example.com"),
// the permission card, a sign-in / 2FA / CAPTCHA hand-off, a request to use another account, a connected agent's lease, and a run that finished or failed.
// It listens to the same RunEvent stream the panel gets, so it needs nothing from the panel being open, and it works for runs the panel never saw (a schedule at 3 am).
//
// Text is built from fixed templates plus a host name taken from a parsed URL (always ASCII), a short amount that must look like money, and a person's own chat
// title: never a page's text, a button name or anything the model wrote. A notification is not shown while the panel of that run's window is on screen, focused
// and showing that very chat. A burst (ten approvals) becomes one notification that counts ("3 things need you"). A click opens the panel of the window the run lives in,
// on that chat. waits.onWait(listener) lets another channel (the phone relay) mirror the same texts.

const AMOUNT=/^[A-Z$€£¥]{0,3}\s?\d[\d.,\s]{0,14}\s?[A-Z$€£¥]{0,3}$/;
const MONEY_CLASSES=new Set(['purchase','subscribe','transfer']);
const NOUN={ // "Approve <noun> on <site>"
 purchase:'a purchase',subscribe:'a subscription',transfer:'a transfer',send_message:'sending a message',post_public:'a public post',delete:'deleting something',
 account_change:'an account change',oauth_consent:'giving an app access',file_upload:'an upload',file_download:'a download',credential_fill:'filling in your saved login',
 card_fill:'filling in your saved card',credential_entry:'typing a login',payment_entry:'typing payment details',submit_form:'submitting a form',dialog_accept:'a page dialog',
 connector_write:'an action in a connected app',account_switch:'switching account',nav_with_data:'sending data to a site',
};
const MONEY_NOUN={purchase:'purchase',subscribe:'subscription',transfer:'transfer'};

/** Plain, short, single-line text. */
function clean(value,max){
 return typeof value==='string'?Array.from(value,ch=>{const c=ch.charCodeAt(0);return c<32||c===127||(c>=0x200b&&c<=0x200f)||(c>=0x2028&&c<=0x202e)||(c>=0x2066&&c<=0x2069)||c===0xfeff?' ':ch;}).join('').replace(/\s+/g,' ').trim().slice(0,max):'';
}
/** The ASCII host of a URL or origin ("www." dropped), or ''. */
function hostOf(url){try{const u=new URL(String(url));return /^https?:$/.test(u.protocol)?u.hostname.replace(/^www\./,'').slice(0,60):'';}catch{return '';}}
const moneyOf=value=>{const text=typeof value==='number'?String(value):typeof value==='string'?value.trim():'';return AMOUNT.test(text)?text:'';};
const sitesText=hosts=>{const list=[...new Set(hosts.filter(Boolean))].slice(0,2);return list.length?list.join(' and '):'';};
const accountLabel=name=>{const text=clean(name,30);return !text||text.includes('@')?'':text;};

/**
 * Pure: the wait a run event starts, or null. {id, kind, title, body, runId, chatId}. `lookup.tabHost(tabId)` gives the host of a tab. Nothing here touches Electron.
 */
function describeWait(event,lookup={}){
 if(!event||typeof event!=='object'||typeof event.type!=='string')return null;
 const base={runId:event.runId,chatId:event.chatId};
 switch(event.type){
  case 'approval.requested':{
   const a=event.approval;if(!a||typeof a.id!=='string')return null;
   const site=hostOf(a.origin),cls=a.actionClass,amount=MONEY_CLASSES.has(cls)?moneyOf(a.values&&a.values.amount):'';
   const where=site?` on ${site}`:'';
   const body=amount&&MONEY_NOUN[cls]?`Approve ${MONEY_NOUN[cls]} of ${amount}${where}`:`Approve ${NOUN[cls]||'an action'}${where}`;
   return{...base,id:'approval:'+a.id,kind:'approval',title:'The agent needs your OK',body};
  }
  case 'card':{
   const c=event.card;if(!c||c.target==='saved'||c.state!=='draft'||typeof c.cardId!=='string')return null;
   const where=sitesText((Array.isArray(c.sites)?c.sites:[]).map(hostOf));
   return{...base,id:'card:'+c.cardId,kind:'card',title:'Review before the agent starts',body:where?`Check what the agent may do on ${where}, then press Run`:'Check what the agent may do, then press Run'};
  }
  case 'takeover':{
   if(event.state!=='requested')return null;
   if(event.auto)return null; // AUTO1: the countdown to an automatic continue is not a new wait: the person was asked when the hand-over began, and the bar and the panel show the countdown
   const site=hostOf(lookup.tabHost?lookup.tabHost(event.tabId):''),where=site?` on ${site}`:'';
   if(event.ready===true)return{...base,id:'takeover:'+event.tabId+':ready',kind:'takeover',title:'Looks done',body:`Give back to the agent to continue${where}`,replaces:'takeover:'+event.tabId};
   const body=event.reason==='login'?`Sign in${site?` to ${site}`:''} to continue`:event.reason==='two_factor'?`Enter your verification code${where}`:event.reason==='captcha'?`Complete the check${where}`:`The agent needs your help${where}`;
   return{...base,id:'takeover:'+event.tabId,kind:'takeover',title:'The agent is paused and needs you',body};
  }
  case 'grant.requested':{
   const r=event.request;if(!r||typeof r.requestId!=='string')return null;
   const account=accountLabel(r.target&&r.target.name),where=sitesText((Array.isArray(r.sites)?r.sites:[]).map(hostOf));
   return{...base,id:'grant:'+r.requestId,kind:'grant',title:'The agent needs your OK',body:`Allow the agent to use ${account?`your ${account} account`:'another of your accounts'}${where?` on ${where}`:''}`};
  }
  case 'lease.requested':{
   const client=clean(event.client,40)||'An agent',where=sitesText((Array.isArray(event.origins)?event.origins:[]).map(hostOf));
   return{...base,id:'lease:'+event.pairingId+':'+(typeof event.requestId==='string'&&event.requestId?event.requestId:Number(event.at)||Number(event.seq)||0),pairing:event.pairingId,kind:'lease',oneShot:true,title:'A connected agent wants access',body:`${client} wants to use Acira${where?` on ${where}`:''}${event.allowActions?' and take actions':''}`};
  }
  // NG-10: a proposal from the agent waits for the person (Save / Skip, turn on / dismiss). It is answered over IPC, so no event ends it: announced once, never counted.
  // The text is fixed: what the agent wants to remember or schedule is the model's own wording and never goes into a notification.
  case 'memory.proposed':{
   if(typeof event.id!=='string')return null;
   return{...base,id:'memory:'+event.id,kind:'memory',oneShot:true,title:'The agent wants to remember something',body:event.tainted===true?'It came from a web page, so check it before you save it':'Save it or skip it'};
  }
  case 'schedule.proposed':{
   const s=event.schedule;if(!s||typeof s.id!=='string')return null;
   return{...base,id:'schedule:'+s.id,kind:'schedule',oneShot:true,title:'The agent suggests a schedule',body:'Look it over, then turn it on or dismiss it'};
  }
  // Q-REL: a scheduled run waited for a free run slot (three tasks running or waiting on the person) and gave up, or came due with no browser window to work in: said once, fixed text
  // (a schedule's title can be the model's wording). A run missed because Acira was closed is shown in the panel at launch, not here.
  case 'schedule.missed':{
   const why=event.reason==='busy'?'Three other tasks were running or waiting for you':event.reason==='no_window'?'No browser window was open':null;
   if(!why||typeof event.scheduleId!=='string')return null;
   return{...base,id:'schedule-missed:'+event.scheduleId+':'+(Number(event.at)||0),kind:'schedule',oneShot:true,title:'A scheduled task did not run',body:why+'. Open Schedules to run it now'};
  }
  default:return null;
 }
}

/** Which event ends which wait: returns the wait ids it settles (an id prefix ends with ':' = every wait that starts with it). */
function settles(event){
 if(!event||typeof event.type!=='string')return[];
 switch(event.type){
  case 'approval.resolved':return typeof event.id==='string'?['approval:'+event.id]:[];
  case 'card':return event.card&&event.card.state!=='draft'&&typeof event.card.cardId==='string'?['card:'+event.card.cardId]:[];
  case 'takeover':return event.state==='handed_back'?['takeover:'+event.tabId,'takeover:'+event.tabId+':ready']:[];
  case 'grant.changed':return['grant:']; // any change of a grant of this run (created, used, revoked) means the request was answered
  // 14.12 clarity (FIX 4): the core now records the answer to a schedule / memory card in the run's log
  case 'schedule.answered':return typeof event.proposalId==='string'?['schedule:'+event.proposalId]:[];
  case 'memory.answered':return typeof event.id==='string'?['memory:'+event.id]:[];
  default:return[];
 }
}

/** RULED 25 Dec 2026 (R3): the words of a scheduled run that needs the person: the action's kind and the host, both from closed values. */
function needsBody(name,step){
 const site=hostOf(step.origin),where=site?` on ${site}`:'',noun=Object.hasOwn(NOUN,String(step.actionClass))?NOUN[step.actionClass]:'';
 if((step.ruleIds||[]).some(id=>typeof id==='string'&&id.startsWith('help.')&&id!=='help.plan'))return`${name} stopped at a step only you can do${where}.`;
 return noun?`${name} stopped: ${noun}${where} needs your OK.`:`${name} stopped: a step${where} needs your OK.`;
}

const TERMINAL=new Set(['done','error','interrupted','stopped','idle']);

/**
 * createWaits({notifier, titleOf(chatId), tabHost(tabId), viewing(runId, chatId) -> Promise<boolean>, flash(runId), onShown?, log?, now?, focused?})
 *   NOTIF1 (RULED 16 Dec 2026, founder: "it keeps spamming notifications randomly"): a wait is announced ONCE per question (told until it is settled); a task that is finished is announced only
 *   when it worked at least 60 s, or had needed the person, or the person left Acira while it ran and it took at least 20 s; a scheduled task's result once; a helper (worker.state) never.
 *   `focused()` says whether one of Acira's windows is in front (the notifier shows nothing while it is); focusChanged(bool) tells the change.
 *   onEvent(event)   feed every RunEvent
 *   onWait(listener) listener({kind, title, body, runId, chatId, count}) for every wait that is announced (the phone relay can mirror it)
 *   pending(runId)   how many waits of a run are open
 */
const WORKED_MS=60000,LEFT_MS=20000,KEEP=500,LEASE_GAP_MS=5*60000;
function createWaits({notifier,titleOf=()=>'',tabHost=()=>'',viewing=async()=>false,flash=()=>{},onShown=()=>{},log=()=>{},now=Date.now,focused=()=>false}){
 const open=new Map();       // runId -> Map(waitId -> wait)
 const unknown=new Map();    // runId -> unknown outcomes from the receipt
 const listeners=new Set();
 const told=new Set();       // wait ids that were announced and are not settled yet (NOTIF1: one notice per question)
 const startedAt=new Map();  // runId -> when it began to work
 const needed=new Set();     // runs that had needed the person
 const left=new Set();       // runs that worked while the person was away from Acira
 const scheduled=new Set();  // runs a schedule started
 const finishedTold=new Set(); // runs whose result was announced (once)
 const stopStep=new Map();   // RULED 25 Dec 2026 (R3): runId -> the step a scheduled run stopped at. How a run ended (needs you, a limit, the check away) stands on its last state event (review round, finding 8: decided once, in the core)
 const leaseAt=new Map();    // pairingId -> when a request of it was last announced (NOTIF1/SEC-R89: one notice per pairing per 5 minutes; the panel card shows every request)
 const keep=set=>{while(set.size>KEEP)set.delete(set.keys().next().value);};
 const isFocused=()=>{try{return Boolean(focused());}catch{return false;}};
 const tagFor=runId=>'wait:'+runId;
 // 14.10 (architecture review): a one-shot wait (a lease, a memory, a schedule) has no 'answered' event, so its notification stayed in the system's list after the
 // person answered. Each run's one-shot tags are kept; they end when the answer comes through answered(), or when the run stops or ends.
 const shots=new Map(); // runId -> Set(one-shot notification tag)
 const closeTag=tag=>{try{notifier.close&&notifier.close(tag);}catch{/* already gone */}};
 // 14.10: a run that ended while a one-shot's announce was still asking whether the person looks at it: its notification is not shown (nothing would close it); the last 200 runs
 const ended=new Set();const endRun=runId=>{if(!runId)return;ended.add(runId);if(ended.size>200)ended.delete(ended.values().next().value);};
 const closeShots=runId=>{endRun(runId);const tags=shots.get(runId);if(!tags)return;shots.delete(runId);for(const tag of tags)closeTag(tag);};
 const drop=(runId,ids)=>{
  const waits=open.get(runId);if(!waits)return;
  for(const id of ids){
   if(id.endsWith(':')){for(const key of [...waits.keys()])if(key.startsWith(id)){waits.delete(key);told.delete(key);}}
   else{waits.delete(id);told.delete(id);}
  }
  if(!waits.size){open.delete(runId);try{notifier.close&&notifier.close(tagFor(runId));}catch{/* already gone */}}
 };
 async function announce(wait){
  if(told.has(wait.id))return false; // NOTIF1: this question was announced already: once, no repeats
  // 17 Dec: a run has ONE task card at a time: a revised card (the AI check adds its rows under a new card id) takes the open one's place and is not a new question ("2 things need you" for one card)
  if(wait.kind==='card'){const mine=open.get(wait.runId);const earlier=mine?[...mine.keys()].filter(key=>key.startsWith('card:')&&key!==wait.id):[];if(earlier.length){for(const key of earlier){mine.delete(key);told.delete(key);}mine.set(wait.id,wait);told.add(wait.id);keep(told);return false;}}
  if(wait.kind==='lease'&&typeof wait.pairing==='string'){const last=leaseAt.get(wait.pairing);if(last!==undefined&&now()-last<LEASE_GAP_MS)return false;leaseAt.set(wait.pairing,now());keep(leaseAt);}
  told.add(wait.id);keep(told);
  if(!wait.oneShot)needed.add(wait.runId);
  const waits=open.get(wait.runId)||new Map();
  if(wait.replaces)waits.delete(wait.replaces);
  // a one-shot (a connected agent's lease request has no matching "answered" event) is announced but never counted
  if(!wait.oneShot){waits.set(wait.id,wait);open.set(wait.runId,waits);}
  const count=wait.oneShot?1:waits.size;
  const info={kind:wait.kind,title:count>1?`${count} things need you`:wait.title,body:count>1?`${wait.body} (and ${count-1} more)`:wait.body,runId:wait.runId,chatId:wait.chatId,count};
  for(const fn of [...listeners]){try{fn(info);}catch(error){log('wait listener failed',error&&error.message);}}
  let seen=false;try{seen=await viewing(wait.runId,wait.chatId);}catch{seen=false;}
  if(wait.oneShot&&wait.runId&&ended.has(wait.runId))return false;
  if(seen||(!wait.oneShot&&(!open.get(wait.runId)||!open.get(wait.runId).has(wait.id))))return false; // the person is looking at it, or it was settled meanwhile
  try{flash(wait.runId);}catch{/* no window */}
  const shown=notifier.notify({title:info.title,body:info.body,tag:wait.oneShot?'wait:'+wait.id:tagFor(wait.runId),sticky:!wait.oneShot,chatId:wait.chatId,runId:wait.runId});
  if(wait.oneShot){const tags=shots.get(wait.runId)||new Set();tags.add('wait:'+wait.id);shots.set(wait.runId,tags);}
  try{onShown({...info,shown});}catch{/* a test hook */}
  return shown;
 }
 async function finished(event){
  const runId=event.runId,state=event.state;
  const had=open.has(runId);if(had){for(const id of open.get(runId).keys())told.delete(id);}open.delete(runId);if(had){try{notifier.close&&notifier.close(tagFor(runId));}catch{/* gone */}}
  closeShots(runId);
  const unsure=unknown.get(runId)||0;unknown.delete(runId);
  const began=startedAt.get(runId),took=began===undefined?0:Math.max(0,now()-began),hadNeed=needed.has(runId),wasAway=left.has(runId),byTimer=scheduled.has(runId);
  const how=event.ended&&typeof event.ended==='object'?event.ended:{};
  const stoppedAt=how.as==='needs_you'?stopStep.get(runId)||{}:undefined,atLimit=how.as==='limit'&&(state==='done'||byTimer),stuck=atLimit&&how.limit==='stuck',noCheck=how.as==='away';
  stopStep.delete(runId);
  startedAt.delete(runId);needed.delete(runId);left.delete(runId);scheduled.delete(runId);
  if(state!=='done'&&state!=='error'&&!stoppedAt&&!atLimit&&!noCheck)return false;  // stopped by the person or interrupted by quitting: nothing to announce
  // NOTIF1: a result is news only when it took a while (60 s), or the task had needed the person, or the person left Acira meanwhile and it took 20 s; a scheduled task's result comes once
  if(finishedTold.has(runId))return false;
  const worth=byTimer||took>=WORKED_MS||hadNeed||(wasAway&&took>=LEFT_MS); // (the phone relay below keeps its own rule: it hears every result)
  finishedTold.add(runId);keep(finishedTold);
  let seen=false;try{seen=await viewing(runId,event.chatId);}catch{seen=false;}
  if(seen)return false;
  const title=clean(titleOf(event.chatId),60),name=title?`"${title}"`:'Your task';
  // RULED 25 Dec 2026 (R3): "needs you" names the step (its class and host, never a page's text) and is a notice of the "needs me" kind; a limit is said as a limit
  // (review round, findings 8 and 11): cut short after failed steps, and stopped because the safety check was away, have their own words
  const body=stoppedAt?needsBody(name,stoppedAt):noCheck?`${name} stopped: Acira's safety check could not be reached.`:stuck?`${name} stopped early because its steps kept failing. Open it to check.`:atLimit?`${name} paused at a limit. Open it to check.`:state==='error'?`${name} stopped with a problem.`:unsure>0?`${name} finished, but one result isn't confirmed. Open it to check.`:`${name} is done.`;
  const info={kind:stoppedAt?'schedule':'finished',title:stoppedAt?'A scheduled task needs you':noCheck?'A scheduled task did not finish':stuck?'The agent stopped early':atLimit?'The agent paused at a limit':state==='error'?'The agent hit a problem':'The agent finished',body,runId,chatId:event.chatId,count:1};
  for(const fn of [...listeners]){try{fn(info);}catch(error){log('wait listener failed',error&&error.message);}}
  if(!worth)return false;
  const shown=notifier.notify({title:info.title,body,tag:(stoppedAt?'needs-you:':'finished:')+runId,chatId:event.chatId,runId});
  try{onShown({...info,shown});}catch{/* a test hook */}
  return shown;
 }
 return{
  onEvent(event){
   try{
    if(!event||typeof event.type!=='string')return undefined;
    // RULED 25 Dec 2026 (R1): Run now is the person's own run (`attended`): its result is told by the ordinary rule, as a chat's
    if(event.type==='step'&&event.step&&Array.isArray(event.step.ruleIds)&&event.step.ruleIds.includes('unattended.no_person')){stopStep.set(event.runId,event.step);if(stopStep.size>KEEP)stopStep.delete(stopStep.keys().next().value);}
    if(event.type==='schedule.fired'&&event.attended!==true&&typeof event.runId==='string'&&event.runId){scheduled.add(event.runId);keep(scheduled);}
    if(event.type==='run.state'&&!TERMINAL.has(event.state)&&!startedAt.has(event.runId)){startedAt.set(event.runId,now());if(!isFocused())left.add(event.runId);}
    const done=settles(event);if(done.length)drop(event.runId,done);
    if(event.type==='receipt'&&event.receipt&&Number(event.receipt.unknownOutcomes)>0)unknown.set(event.runId,Number(event.receipt.unknownOutcomes));
    if(event.type==='run.state'&&TERMINAL.has(event.state))return finished(event);
    if(event.type==='run.state'&&event.state==='stopping'){drop(event.runId,['approval:','card:','takeover:','grant:','lease:']);closeShots(event.runId);return undefined;}
    // the person pressed Run (or Allow, or handed back): the run is going again, so a permission card that is no longer awaiting is not a wait any more (card.apply may not send a card event)
    if(event.type==='run.state'&&(event.state==='running'||event.state==='planning'))drop(event.runId,['card:']);
    const wait=describeWait(event,{tabHost});
    return wait?announce(wait):undefined;
   }catch(error){log('wait notification failed',error&&error.message);return undefined;}
  },
  onWait(listener){listeners.add(listener);return()=>listeners.delete(listener);},
  /** The person answered a one-shot wait (memory.answer, schedules.answer, mcp.leaseAnswer, taken by the core): its notification ends. `ids`: the ids the answer named. */
  answered(kind,ids){
   const want=new Set((Array.isArray(ids)?ids:[]).filter(id=>typeof id==='string'&&id).map(id=>'wait:'+kind+':'+id));
   if(!want.size)return 0;
   let n=0;for(const [runId,tags] of [...shots])for(const tag of [...tags])if(want.has(tag)){tags.delete(tag);closeTag(tag);n++;if(!tags.size)shots.delete(runId);}
   return n;
  },
  pending:runId=>(open.get(runId)||new Map()).size,
  /** NOTIF1: Acira's windows gained or lost the front: a task that works while the person is away counts as one they left. */
  focusChanged(inFront){if(!inFront)for(const runId of startedAt.keys())left.add(runId);},
  /** For tests: forget everything. */
  reset(){open.clear();unknown.clear();shots.clear();told.clear();leaseAt.clear();startedAt.clear();needed.clear();left.clear();scheduled.clear();finishedTold.clear();},
  now,
 };
}

module.exports={createWaits,describeWait,settles,hostOf,moneyOf,clean};
