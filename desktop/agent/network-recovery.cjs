'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// R101 DEMO-E, reworked in R101 NETRECOVER: what the agent layer does when Chromium's NETWORK SERVICE crashes and restarts (a real run: "Utility (Network Service): crashed (exit -2147483645)", then a `tabs open` that never came back;
// about 0.7% of runs see this crash: it is Chromium's, not ours; docs/agent/KNOWN-LIMITS.md KL-11). The browser's own handler for the same event (main.cjs child-process-gone) only writes main.log; this one listens next to it and never replaces it.
//
// WHY IT EXISTS (the intent, unchanged): the safety layer HOLDS and JUDGES requests of the pages the agent acts on (the session's webRequest listeners, owned by request-pipeline.cjs; the sentinel and the trial hold in quarantine-trial.cjs). After the
// service restarts it must be PROVEN, not assumed, that this interception still sees requests before the agent goes on. Listeners live in the browser process and (measured, DEMO-E) keep firing after a restart, but "still registered" is never the proof.
//
// WHAT HAPPENS, in order:
//  1. SYNCHRONOUS, in the crash event: every request the layer HELD (a quarantine trial, a sentinel hold) is failed at once (the dead service cannot answer them; nothing is released, nothing is judged "allowed"), and the runtime is told
//     (host.networkRestarted -> BrowserHost.onNetworkRestart('restarted')): every live run PAUSES at once (packages/agent-core runtime/network-hold.ts: no tool call starts, no approval is consumed, a write in flight becomes "unknown"),
//     and each run's tabs get a fresh look before the next change.
//  2. the proof, with patience: a canary request goes out on each browser session an agent tab uses and the shell's request pipeline must RECORD it. A request that cannot leave yet (the new service is still coming up: fetch rejects) is "not yet",
//     tried again with back-off for up to about 8 s in all. PROVEN = a canary completed and the pipeline recorded it. FAILED = a canary completed and the pipeline did NOT record it, or nothing completed within the limit.
//     The canary's address is made of 16 random bytes per try (crypto), matched exactly, and never read from anything a page can write. A second crash while proving starts the proof again: a proof is only ever taken from the latest restart.
//  3. proven -> host.networkProven(): the paused runs go on from the exact step, each says so once. not proven -> host.networkUnproven(): every run is stopped with its own reason ('network_restart', not the person's Stop) and says why.
// Stop is never delayed by any of this: step 1 is synchronous and nothing here waits on a run.
const crypto=require('node:crypto');

const ABNORMAL_STOP=reason=>reason!=='clean-exit';
/** The whole proof may take this long (a fetch that cannot leave yet is retried inside it). */
const PROOF_MS=8000;
/** Waits between tries: the new service needs time to come up. */
const BACKOFF_MS=[250,500,1000,1500,2000];
/** One try gives the request this long to complete. */
const TRY_MS=2500;
/** Crashes that keep coming (each starts the proof again) never hold the runs longer than this: after it the proof counts as failed. */
const EPISODE_MS=30000;

/** Electron's child-process-gone details for the network service: {type:'Utility', name:'Network Service', serviceName, reason}. */
function isNetworkService(details){
 if(!details||typeof details!=='object')return false;
 if(!ABNORMAL_STOP(details.reason))return false;
 return /^utility$/i.test(String(details.type||''))&&/network/i.test(String(details.name||details.serviceName||''));
}

/** One line with everything Electron says about the process that went (the next real crash is read from it). */
function describeGone(details){
 const d=details&&typeof details==='object'?details:{};
 return ['type','reason','exitCode','serviceName','name'].map(key=>key+'='+(d[key]===undefined?'-':String(d[key]))).join(' ');
}

/**
 * The canary: a loopback server of ours and one request per try on a browser session. attempt(session) resolves one of
 *  'seen'        a canary request completed and the session's request pipeline recorded it (the proof),
 *  'unseen'      a canary request completed and the pipeline did NOT record it (the guard cannot see this session),
 *  'not_yet'     the request could not leave: fetch rejected and our server never saw it (the new service is not up yet),
 *  'timeout'     nothing completed within `timeoutMs`,
 *  'no_pipeline' nothing is intercepted on this session (nothing to lose).
 */
function createCanary({timeoutMs=TRY_MS,permit=null}={}){
 let server=null,starting=null;
 const hits=new Set();
 async function ensure(){
  if(server)return;
  if(!starting){
   const http=require('node:http');
   starting=(async()=>{
    const made=http.createServer((request,response)=>{hits.add(String(request.url||''));response.writeHead(204);response.end();});
    await new Promise((resolve,reject)=>{made.once('error',reject);made.listen(0,'127.0.0.1',resolve);});
    server=made;
   })();
  }
  await starting;
 }
 return{
  async attempt(session){
   const {pipelineOf,observeRequests}=require('../request-pipeline.cjs');
   if(!pipelineOf(session))return 'no_pipeline';
   await ensure();
   const path='/acira-network-canary-'+crypto.randomBytes(16).toString('hex');
   const url='http://127.0.0.1:'+server.address().port+path;
   let seen=false,completed=false,rejected=false,timer;
   const watch=observeRequests(session,{phases:['before'],notify:(_phase,details)=>{if(details&&details.url===url)seen=true;}});
   const abort=new AbortController();
   // fix 6: while the agent's sessions are closed, exactly this one unguessable address may travel (the gate lifts the refusal for it alone and puts it back afterwards)
   let unpermit=()=>{};
   try{unpermit=typeof permit==='function'?(permit(session,url)||unpermit):unpermit;}catch{/* the gate cannot permit: the try fails as "not yet" */}
   try{
    const sent=Promise.resolve().then(()=>session.fetch(url,{signal:abort.signal})).then(()=>{completed=true;},()=>{rejected=true;});
    await Promise.race([sent,new Promise(resolve=>{timer=setTimeout(resolve,timeoutMs);timer.unref?.();})]);
    if(!completed&&!rejected)abort.abort();
    // a request our own server answered has completed from the network's side whatever fetch reported
    if(hits.has(path))completed=true;
    if(completed)return seen?'seen':'unseen';
    return rejected?'not_yet':'timeout';
   }finally{clearTimeout(timer);try{unpermit();}catch{/* gone */}try{watch.dispose();}catch{/* gone */}hits.delete(path);}
  },
  close(){const made=server;server=null;starting=null;hits.clear();try{if(made)made.close();}catch{/* gone */}},
 };
}

/** Compatibility: one proof of one session with the default patience; true = proven. */
async function canaryProbe(session,{timeoutMs=TRY_MS,totalMs=PROOF_MS,sleep}={}){
 const canary=createCanary({timeoutMs});
 try{
  const result=await proveSession(session,{canary,totalMs,sleep:sleep||(ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();}))});
  return result.ok;
 }finally{canary.close();}
}

/**
 * Tries the canary on one session until it is seen (proven), completes unseen (failed at once), or `totalMs` has passed without any request completing (failed).
 * deps: {canary:{attempt}, totalMs, sleep(ms), now?, isCurrent?(), log?}. Resolves {ok, outcome, superseded?, tries}.
 */
async function proveSession(session,deps){
 const {canary,totalMs=PROOF_MS,sleep,now=Date.now,isCurrent=()=>true,log=()=>{},label='session'}=deps;
 const t0=now();
 let tries=0;
 for(;;){
  if(!isCurrent())return{ok:false,outcome:'superseded',superseded:true,tries};
  tries++;
  const at=now()-t0;
  let outcome;
  try{outcome=await canary.attempt(session);}catch(error){outcome='not_yet';log('network recovery: canary try '+tries+' on '+label+' threw',error&&error.message);}
  log('network recovery: canary try '+tries+' on '+label+' at +'+at+' ms: '+outcome);
  if(!isCurrent())return{ok:false,outcome:'superseded',superseded:true,tries};
  if(outcome==='seen'||outcome==='no_pipeline')return{ok:true,outcome,tries};
  if(outcome==='unseen')return{ok:false,outcome,tries};
  const elapsed=now()-t0;
  if(elapsed>=totalMs)return{ok:false,outcome:'nothing_completed',tries};
  await sleep(Math.min(BACKOFF_MS[Math.min(tries-1,BACKOFF_MS.length-1)],totalMs-elapsed));
 }
}

/**
 * R101 NETRECOVER fix 6 (D7): from the crash until a proof succeeds, the pages of the agent's tabs must not send anything the pipeline cannot see. Two layers, both ours, both in this process:
 *  - a participant in the session's request pipeline (request-pipeline.cjs useBefore) cancels every http(s)/ws request of the agent's tabs except the canary's exact address. A page cannot take it off: it lives in the browser process,
 *    the page has no handle on it, and it is lifted only by open() (a proven restart). It is NOT a defence against a blind pipeline (a blind pipeline sees nothing), so:
 *  - when the session serves ONLY the agent's tabs, the session itself goes offline (session.enableNetworkEmulation({offline:true}), Electron 45 Session API, enforced by the network service independently of webRequest): this is what holds even when the
 *    pipeline is blind. The canary lifts it for the length of ONE loopback request to its own address and puts it back at once (permit()); the pipeline participant is in force during that moment.
 *  - when the session also serves the PERSON's tabs (the usual case: the person's profile session), it is never put offline (rule zero: the person's browsing is untouched): only the agent's tabs are refused (participant, matched by web contents id)
 *    and their loads are stopped (webContents.stop()) at the crash. For such a session a blind pipeline is not closed for the agent's pages: stated in KNOWN-LIMITS KL-11.
 * Kept closed on a failed proof; lifted only when a proof succeeds.
 */
function createGate({host,log=()=>{}}){
 const states=new Map();
 const call=(name,...args)=>{try{return typeof host[name]==='function'?host[name](...args):undefined;}catch(error){log('network gate: '+name+' failed',error&&error.message);return undefined;}};
 const setOffline=(session,offline)=>{
  try{
   if(offline&&typeof session.enableNetworkEmulation==='function')session.enableNetworkEmulation({offline:true});
   else if(!offline&&typeof session.disableNetworkEmulation==='function')session.disableNetworkEmulation();
   else if(!offline&&typeof session.enableNetworkEmulation==='function')session.enableNetworkEmulation({offline:false});
  }catch(error){log('network gate: offline '+offline+' failed',error&&error.message);}
 };
 return{
  /** Closes one session (idempotent). */
  close(session){
   if(!session||states.has(session))return;
   const shared=call('sessionShared',session)===true;
   const state={shared,permitted:new Set(),offline:false,unuse:null};
   states.set(session,state);
   try{
    const pipeline=require('../request-pipeline.cjs').pipelineOf(session);
    if(pipeline&&typeof pipeline.useBefore==='function')state.unuse=pipeline.useBefore(details=>{
     if(!details||!/^(?:https?|wss?):/i.test(String(details.url)))return undefined;
     if(state.permitted.has(details.url))return undefined;
     if(state.shared){const ids=call('agentContentsIds');if(!ids||!ids.has(details.webContentsId))return undefined;}
     return{cancel:true};
    });
   }catch(error){log('network gate: participant failed',error&&error.message);}
   if(!shared){state.offline=true;setOffline(session,true);}
  },
  /** The canary's exact address may travel: returns the function that puts the refusal back. */
  permit(session,url){
   const state=states.get(session);
   if(!state)return()=>{};
   state.permitted.add(url);
   if(state.offline)setOffline(session,false);
   return()=>{state.permitted.delete(url);if(state.offline&&states.get(session)===state)setOffline(session,true);};
  },
  /** A proof succeeded: every session is let go. */
  open(){
   for(const [session,state] of states){try{if(state.unuse)state.unuse();}catch{/* gone */}if(state.offline)setOffline(session,false);}
   states.clear();
  },
  closed:()=>states.size,
 };
}

/**
 * deps: {app, host: {networkRestarted(), networkProven(), networkUnproven(), agentSessions()}, trial: {networkRestarted(reason)} | null,
 *        stopAll?(): Promise (only when the host cannot stop the runs itself), canary?: {attempt(session), close()}, sleep?(ms), now?(), totalMs?, log}
 * install() listens on app 'child-process-gone'; the returned object's dispose() takes the listener off again.
 */
function createNetworkRecovery(deps){
 const {app,host,trial=null,stopAll=()=>Promise.resolve(),log=()=>{},now=Date.now,totalMs=PROOF_MS,episodeMs=EPISODE_MS}=deps;
 const sleep=deps.sleep||(ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();}));
 let disposed=false,verifying=null,off=null,gen=0,episodeStart=0,canary=null,reproving=null;
 // fix 1: the proof FAILED and no later one has succeeded: the pipeline may be blind. It lives here (one object per process): a freshly started app has a new pipeline and starts clean (agent-main.cjs creates this object once per launch).
 let unproven=false;
 const stats={restarts:0,failedHolds:0,unproven:0,proven:0};
 const gate=deps.gate||createGate({host,log});
 const getCanary=()=>deps.canary||(canary||(canary=createCanary({permit:(session,url)=>gate.permit(session,url)})));

 /** One proof of every session an agent tab uses, for restart number `g`. Resolves {ok, superseded?, outcome}. */
 async function verify(g=gen){
  const t0=now(),done=new Set();
  // a session is told apart by identity (Electron's session objects are stable) or, when it carries one, by its id
  const keyOf=session=>session&&(typeof session.id==='string'||typeof session.id==='number')?'id:'+session.id:session;
  let index=0,seen=0;
  // fixes 2-4: a throw is a failure; no agent session at the crash (a run between tabs) is proven on the sessions its next tab will use; the list is read again until every session in it has been tested (a popup or a new partition during the proof)
  const read=name=>{if(typeof host[name]!=='function')return[];return host[name]();};
  for(let round=0;round<6;round++){
   let sessions;
   try{
    sessions=read('agentSessions');
    if(!sessions.length&&!done.size)sessions=read('provingSessions');
   }catch(error){log('network recovery: sessions unavailable, counted as failed',error&&error.message);return{ok:false,outcome:'sessions_unavailable'};}
   const fresh=sessions.filter(session=>!done.has(keyOf(session)));
   if(!fresh.length){
    if(!done.size)return{ok:false,outcome:'no_session'};
    return{ok:true,outcome:'proven',seen:seen>0};
   }
   for(const session of fresh){
    index++;
    if(disposed||gen!==g)return{ok:false,outcome:'superseded',superseded:true}; // disposed: the agent was switched off mid-proof; closing a session again would leave it offline with nobody to open it
    gate.close(session);
    const left=Math.max(0,totalMs-(now()-t0));
    const result=await proveSession(session,{canary:getCanary(),totalMs:left,sleep,now,isCurrent:()=>gen===g,log,label:'session '+index});
    if(result.superseded)return result;
    if(!result.ok)return result;
    if(result.outcome==='seen')seen++;
    done.add(keyOf(session));
   }
  }
  return{ok:false,outcome:'sessions_unstable'};
 }

 /** The agent's sessions are refused until a proof succeeds (fix 6); sessions of tabs claimed or opened later are closed by the proof. */
 function closeGate(){
  try{const sessions=typeof host.agentSessions==='function'?host.agentSessions():[];for(const session of sessions)gate.close(session);}catch(error){log('network recovery: closing the agent sessions failed',error&&error.message);}
  try{if(typeof host.stopAgentLoads==='function')host.stopAgentLoads();}catch(error){log('network recovery: stopping the agent tabs failed',error&&error.message);}
 }

 /** The restart is settled: carry on, or stop. Exactly one of the two, for the latest restart only. */
 async function conclude(result){
  if(result.ok){
   stats.proven++;
   unproven=false;
   gate.open();
   log('network recovery: interception proven after the network service restarted; the runs go on'+(result.seen?'':' (no canary was seen: nothing was intercepted on the sessions tested; no line is shown)'));
   try{host.networkProven({quiet:result.seen!==true});}catch(error){log('network recovery: host proven notice failed',error&&error.message);}
   return;
  }
  stats.unproven++;
  unproven=true; // the gate stays closed too: lifted only by a later successful proof (reprove)
  log('network recovery: interception not proven after the network service restarted ('+result.outcome+'); every run is stopped');
  if(typeof host.networkUnproven==='function'){
   try{host.networkUnproven();}catch(error){log('network recovery: host unproven notice failed',error&&error.message);}
  }else{
   try{await stopAll();}catch(error){log('network recovery: stopAll failed',error&&error.message);}
  }
 }

 async function proofLoop(){
  for(;;){
   let result,g;
   for(;;){
    g=gen;
    result=await verify(g);
    if(disposed)return; // switched off during the proof: dispose already opened the gate; nothing is concluded on a disposed host
    if(gen===g)break; // no newer crash: this result belongs to the latest restart
    if(now()-episodeStart>episodeMs){result={ok:false,outcome:'crash_loop'};g=gen;break;}
   }
   await conclude(result);
   if(gen===g)return; // a crash during the (rare, asynchronous) conclusion starts the proof again
  }
 }

 function onGone(_event,details){
  if(!isNetworkService(details))return;
  stats.restarts++;
  gen++;
  if(!verifying)episodeStart=now();
  log('network service gone: '+describeGone(details)+' (restart '+stats.restarts+'): failing held requests, pausing the runs, proving the guard');
  // 1. synchronous: whatever the agent layer held is gone with the service (failed, never released)
  try{stats.failedHolds+=trial&&typeof trial.networkRestarted==='function'?trial.networkRestarted('network_restart'):0;}catch(error){log('network recovery: failing held requests failed',error&&error.message);}
  // 2. synchronous: every live run pauses, its tabs are marked for a fresh look, the model is told
  try{host.networkRestarted();}catch(error){log('network recovery: host notice failed',error&&error.message);}
  // 2b. synchronous: the agent's tabs can send nothing the pipeline cannot see until the proof (fix 6)
  closeGate();
  // 3. prove the guard (one proof at a time; a restart while proving makes the running proof start again, see proofLoop)
  if(verifying)return;
  verifying=proofLoop().catch(error=>log('network recovery failed',error&&error.message)).finally(()=>{verifying=null;if(canary&&!deps.canary){canary.close();canary=null;}});
 }

 return{
  install(){
   if(off||!app||typeof app.on!=='function')return false;
   app.on('child-process-gone',onGone);
   off=()=>{try{app.removeListener('child-process-gone',onGone);}catch{/* app gone */}};
   return true;
  },
  dispose(){disposed=true;gen++;if(off){off();off=null;}if(canary){canary.close();canary=null;}try{if(deps.canary&&typeof deps.canary.close==='function')deps.canary.close();}catch{/* gone */}try{gate.open();}catch{/* gone */}},
  stats:()=>({...stats}),
  /** Fix 1: true while the last proof failed and none has succeeded since. */
  isUnproven:()=>unproven,
  /**
   * Fix 1: every attempt to start work while unproven runs the proof again first (same canary rule, same limit, one at a time: callers share it). Resolves true when it succeeded (host.networkProven fires, the state clears).
   * A failed re-proof does not stop anything again: the dispatcher door simply keeps refusing.
   */
  reprove(){
   if(!unproven)return Promise.resolve(true);
   if(reproving)return reproving;
   if(verifying)return verifying.then(()=>!unproven);
   reproving=(async()=>{
    const g=++gen;
    episodeStart=now();
    closeGate();
    let result;
    try{result=await verify(g);}catch(error){log('network recovery: re-proof threw, counted as failed',error&&error.message);result={ok:false,outcome:'threw'};}
    if(gen!==g)return false;
    if(result.ok){await conclude(result);return true;}
    log('network recovery: re-proof failed ('+result.outcome+'); the door stays closed');
    return false;
   })().finally(()=>{reproving=null;if(canary&&!deps.canary){canary.close();canary=null;}});
   return reproving;
  },
  gate,
  /** Tests: one pass of the proof, and the whole reaction to one event. */
  verify,
  handle:onGone,
  idle:()=>verifying||Promise.resolve(),
 };
}

module.exports={createGate,createNetworkRecovery,isNetworkService,canaryProbe,createCanary,proveSession,describeGone,PROOF_MS};
