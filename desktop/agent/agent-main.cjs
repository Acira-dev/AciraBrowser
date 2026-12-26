'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Composition root of the v2 agent stack inside the Electron main process (one per process, started lazily by the first panel use,
// or at once when ACIRA_AGENT_TEST=1). It builds the pieces that need Electron (browser host, store, SecretBox, notifier, bridge),
// loads the esbuild bundle desktop/agent/agent-core.cjs, wires the side services other streams ship as files in this folder, and hands
// everything to the core. Until the core exports a composition entry, a small echo runtime answers so the panel, IPC and store can be exercised.
//
// Core entry points, in order of preference (all optional):
//   core.createAgentApp(deps)      -> {invoke(name, payload, ctx), dispose?()}          the lead's full composition (every IPC channel)
//   core.createAgentRuntime(deps)  -> AgentRuntime (R), composed here on core.createStubGate() with core.browserTools / createAciraAgent / buildSystemPrompt;
//                                     providers.* / settings.* / chats.* / tabs.list / replay.get are answered from the store (store-ipc.cjs)
// `deps` = {host, store, secrets, secretBox, emit(event), emitChunk(chunk), paths, services, notifier, appInfo, env, onError, log,
//           isCaptureWithheld(tabId), openLink(url), createVaultFill(hooks), loginItem(enabled)}
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createBridge}=require('./bridge.cjs');
/** The panel's answers to the one-shot waits (waits.cjs describeWait: lease, memory, schedule): the channel and the wait kind it ends. */
const ONE_SHOT_ANSWERS={'mcp.leaseAnswer':'lease','memory.answer':'memory','schedules.answer':'schedule'};
const quickControl=require('./quick-ask-control.cjs');
const {createBrowserHost}=require('./browser-host.cjs');
const {createNotifier,windowInFront,panelNotice}=require('./notify.cjs');
const {createSecretBox}=require('./secret-box.cjs');
const agentProtocol=require('./protocol.cjs');
const {CORE}=require('./channels.cjs');
const {createStoreHandlers}=require('./store-ipc.cjs');

const {createAgentLifecycle}=require('./agent-lifecycle.cjs');

const agentLog=require('./agent-log.cjs'),{log}=agentLog;
const id=prefix=>prefix+'-'+crypto.randomUUID();

/**
 * Q-UX: open browser Settings on its Passwords section (or one control there) in the panel's window, the way the browser's own
 * "Change it in Settings" links do: a settings target for a NEW Settings tab id (settingsView.ts requestSettingsTarget), then tab.new.
 * The target is one of two fixed objects (never page or model text). Returns false when the window's chrome is not reachable.
 */
// UX calibration (98 D12/D13): Settings > Acira is the one settings destination. `section` may also be the id of one of its pages (BrowserSettings' arrive() resolves it with aciraSettingsPageFor).
const SETTINGS_PAGE_IDS=['behaviour','model','plans','rules','activity','auditlog','backtest','accounts','vault','connectors','schedules','skills','memory','phone','privacy','import','help'];
/* 14.12 clarity (C5): Settings › Your AI at the agent's own switch (its row, a registered control: src/features/settings/entries/agent-switch.ts), for the panel's Settings with no page named */
const SETTINGS_ROOT={setting:'agent-switch-row'};
const SETTINGS_TARGETS=new Set(['{"section":"Passwords"}','{"setting":"passwords-cards"}',JSON.stringify(SETTINGS_ROOT),...SETTINGS_PAGE_IDS.map(id=>JSON.stringify({section:id}))]);
async function openPasswordSettings(panel,target){
 const json=JSON.stringify(target);
 if(!SETTINGS_TARGETS.has(json))return false;
 try{
  const win=panel&&(typeof panel.window==='function'?panel.window():panel.window);
  if(!win||win.isDestroyed()||!win.contentView)return false;
  const chrome=win.contentView.children.map(v=>v&&v.webContents).find(wc=>wc&&!wc.isDestroyed()&&/^acira-browser-ui:\/\/ui\/index\.html(?:[#]|$)/.test(wc.getURL()));
  if(!chrome)return false;
  // Like the browser's openSettings(): this profile's Settings tab is reused (selected), else a new one opens.
  return (await chrome.executeJavaScript(`(async()=>{const a=window.acira;const w=a&&a.initialSnapshot&&a.initialSnapshot.windowId;if(!w||typeof a.dispatch!=='function')return false;let s=null;try{s=typeof a.getSnapshot==='function'?await a.getSnapshot():null;}catch{s=null;}const tabs=(s&&Array.isArray(s.tabs))?s.tabs:[];const act=tabs.find(t=>t.id===s.activeTabId);const prof=(act&&act.browserProfileId)||(s&&s.activeBrowserProfileId);const ex=tabs.find(t=>t.url==='acira://settings'&&t.browserProfileId===prof);const id=ex?ex.id:'tab-'+crypto.randomUUID();try{localStorage.setItem('acira-settings-target:'+encodeURIComponent(w)+':'+encodeURIComponent(id),JSON.stringify(Object.assign(${json},{at:Date.now()})));}catch{return false;}if(ex)a.dispatch({type:'tab.select',id});else a.dispatch({type:'tab.new',url:'acira://settings',id});try{window.dispatchEvent(new Event('acira:settings-target'));}catch{}/* 99 SET-4: Settings already open on another page switches to this one (the tab is already selected, so nothing else would wake it) */return true;})()`))===true;
 }catch(error){log('open settings failed:',error&&error.message);return false;}
}

/* `load` is a function with a literal require inside: the release bundler (scripts/desktop-bundle.mjs) can only follow literal names, and in a release these modules are not files of their own. */
function loadModule(load){
 try{return{module:load()};}catch(error){return{error};}
}
function loadStoreFactory(core){
 if(core&&typeof core.createStore==='function')return{createStore:core.createStore,from:'agent-core'};
 const own=loadModule(()=>require('./agent-store.cjs'));
 if(own.module&&typeof own.module.createStore==='function')return{createStore:own.module.createStore,from:'agent-store'};
 const error=new Error('The agent store is not built. Run: node scripts/agent-dev.mjs');
 error.cause=own.error;throw error;
}

/** Side services other streams ship as files next to this one. A file that is absent is simply skipped. */
function loadSideServices(ctx){
 const out={probe:null,profileHost:null,phoneServer:null,trackerMatcher:null};
 const files={probe:['quarantine-probe.cjs',()=>require('./quarantine-probe.cjs')],profileHost:['profile-host.cjs',()=>require('./profile-host.cjs')],phoneServer:['phone-server.cjs',()=>require('./phone-server.cjs')],trackerMatcher:['tracker-matcher.cjs',()=>require('./tracker-matcher.cjs')]};
 for(const [key,[file,load]] of Object.entries(files)){
  const loaded=loadModule(load);
  if(!loaded.module){log('side service failed to load',file,loaded.error&&loaded.error.message);continue;}
  const factoryName=Object.keys(loaded.module).find(name=>/^create[A-Z]/.test(name)&&typeof loaded.module[name]==='function');
  try{out[key]=factoryName?loaded.module[factoryName](ctx):loaded.module;}
  catch(error){log('side service failed to start',file,error&&error.message);}
 }
 return out;
}

/** Echo runtime: proves docking, IPC, push and the store before the real runtime is composed. Replaced as soon as the core can compose a runtime. */
function createEchoRuntime({store,emit,emitChunk,now=Date.now}){
 const seqByRun=new Map();
 const nextSeq=runId=>{const n=(seqByRun.get(runId)||0)+1;seqByRun.set(runId,n);return n;};
 const eventBase=(runId,chatId)=>({runId,chatId,seq:nextSeq(runId),at:now()});
 const chats=store.repo('chats'),messages=store.repo('messages');
 return{
  echo:true,
  async invoke(name,payload){
   const p=payload&&typeof payload==='object'?payload:{};
   switch(name){
    case 'send':{
     const text=String(p.text||'').slice(0,4000);
     if(!text.trim())throw new Error('Type something to send.');
     const chatId=typeof p.chatId==='string'&&p.chatId?p.chatId:id('chat'),runId=id('run');
     const known=chats.get(chatId);
     if(known&&known.readOnly===true){const error=new Error('This chat was imported from another app and is read-only. Start a new chat to ask Acira.');error.code='read_only';throw error;} // I5-B: an imported chat is an archive
     if(!known)chats.put({id:chatId,title:text.slice(0,60),createdAt:now()});
     messages.put({id:id('msg'),chatId,role:'user',text,createdAt:now()});
     emit({...eventBase(runId,chatId),type:'run.state',state:'running'});
     setTimeout(()=>{
      const reply='Echo: '+text;
      let seq=0;const chunk=part=>emitChunk({chatId,runId,seq:++seq,chunk:part});
      chunk({type:'start'});chunk({type:'start-step'});chunk({type:'text-start',id:'t1'});chunk({type:'text-delta',id:'t1',delta:reply});chunk({type:'text-end',id:'t1'});chunk({type:'finish-step'});chunk({type:'finish'});
      messages.put({id:id('msg'),chatId,role:'assistant',text:reply,createdAt:now()});
      emit({...eventBase(runId,chatId),type:'run.state',state:'done'});
     },30);
     return{runId,chatId,queued:false};
    }
    case 'stop':case 'stopAll':return{ok:true};
    default:{
     if(/\.list$/.test(name))return[]; // every list channel answers an empty list until the real composition is in
     const error=new Error('Not available yet: '+name);error.code='not_implemented';throw error;
    }
   }
  },
 };
}

/** The IPC channels the AgentRuntime itself answers; the store-level channels are in store-ipc.cjs. */
function runtimeInvoker(runtime){
 return async(name,payload)=>{
  const p=payload&&typeof payload==='object'?payload:{};
  switch(name){
   case 'send':return runtime.send({chatId:typeof p.chatId==='string'&&p.chatId?p.chatId:id('chat'),text:String(p.text||''),attachments:Array.isArray(p.attachments)?p.attachments:undefined,posture:p.posture,providerId:p.providerId});
   case 'stop':{ const stopped=p.runId?runtime.stop(String(p.runId),'user'):undefined; if(stopped)return stopped; /* MOTION-A5: no run yet (the pending start): stop the starts of this chat */ if(typeof p.chatId==='string'&&p.chatId&&typeof runtime.stopStartsOfChat==='function'){const r=runtime.stopStartsOfChat(p.chatId,'user'); if(r.length)return r[0]} return p.runId?stopped:runtime.stop('','user')}
   case 'stopAll':return runtime.stopAll('user');
   case 'approval.answer':return runtime.answerApproval(p);
   case 'takeover.handback':return runtime.handback(String(p.runId||''),typeof p.tabId==='string'?p.tabId:undefined,typeof p.note==='string'?p.note:undefined,p.declined===true); // SHOP2: declined = "Answer without <site>" (the run goes on without it; nothing is lifted)
   default:{const error=new Error('Not available yet: '+name);error.code='not_implemented';throw error;}
  }
 };
}

/** The core channels first-run setup may call with the panel's authority (agent.invokeSetup): connecting an AI, nothing else. */
/** R101 N8: the compact sign-in window of first-run setup belongs to the setup window that asks (panel.cjs registers it before `subscriptions.signIn {via:'window'}`); the core calls it through this holder, and with none registered it fails, so the sign-in falls back to the system browser. */
const signInWindowHolder={impl:null};
const signInWindowPort={open:url=>signInWindowHolder.impl?signInWindowHolder.impl.open(url):Promise.reject(new Error('No setup window is open.')),close:id=>signInWindowHolder.impl?signInWindowHolder.impl.close(id):Promise.resolve(),onClosed:(id,cb)=>signInWindowHolder.impl?signInWindowHolder.impl.onClosed(id,cb):()=>undefined};

/* R101 W-UX: + acp.setup, the panel's own "Set up" of a found coding agent (after the person's confirm in the same sheet): first run listed Claude Code and Codex as "needs a one-time setup" and had no way to do it */
const SETUP_CHANNELS=new Set(['subscriptions.list','subscriptions.signIn','subscriptions.paste','subscriptions.cancel','acp.status','acp.select','acp.setup','providers.detectAll','providers.presets','providers.useEnvKey','providers.test','providers.save']);

/** R's runtime on the stub gate (policy/guard/quarantine/grants stand-ins) until C, D and E are composed by the core. Needs these core exports. */
function composeDefaultRuntime(core,deps){
 const need=['createAgentRuntime','createStubGate','browserTools','createAciraAgent','buildSystemPrompt'].filter(name=>!core||core[name]===undefined);
 if(need.length)throw new Error('the core does not export: '+need.join(', '));
 const gate=core.createStubGate();
 return core.createAgentRuntime({
  host:deps.host,store:deps.store,secrets:deps.secrets,providers:deps.providers,
  ...gate,
  tools:[...core.browserTools],
  agent:{createAciraAgent:core.createAciraAgent,buildSystemPrompt:core.buildSystemPrompt},
  emit:deps.emit,emitChunk:deps.emitChunk,
  settings:{recordingEnabled:()=>deps.store.settings.get('recordingEnabled',false)===true},
  isCaptureWithheld:tabId=>deps.isCaptureWithheld(tabId),
  onError:deps.onError,
 });
}

async function start(electron,options={}){
 const {app,ipcMain,safeStorage}=electron;
 const env=options.env||process.env;
 const dir=path.join(app.getPath('userData'),'acira-agent');
 agentLog.configure({dir:path.join(app.getPath('userData'),'logs')}); // the agent's own rotating log (agent-log.cjs); lines logged before this one wait in memory
 fs.mkdirSync(dir,{recursive:true});

 // Development only: ACIRA_AGENT_CORE_FILE points at another core bundle (for example one with more exports than the lead's index.ts has).
 // The core (9 MB) loads here, on first use, never at browser start. A V8 code cache next to the agent's data skips most of the compile (code-cache.cjs: ~220 ms -> ~90 ms from the second start on).
 const coreFile=!app.isPackaged&&env.ACIRA_AGENT_CORE_FILE?path.resolve(env.ACIRA_AGENT_CORE_FILE):path.join(__dirname,'agent-core.cjs');
 const coreStarted=Date.now();
 let coreCache='off';
 const loadedCore=(()=>{try{const loaded=require('./code-cache.cjs').loadCached(coreFile,{cacheDir:path.join(dir,'code-cache'),log});coreCache=loaded.cache;return{module:loaded.exports};}catch(error){return{error};}})();
 if(loadedCore.module)log('agent core loaded in',Date.now()-coreStarted,'ms (code cache:',coreCache+')');
 const core=loadedCore.module||null;
 if(!core)log('agent-core bundle not loaded:',loadedCore.error&&loadedCore.error.message);

 // C: the test-only payment-host allowance keys off Electron's real packaged flag, not process.defaultApp (a core that does not export this yet is fine)
 try{if(core&&typeof core.configurePaymentFrames==='function')core.configurePaymentFrames({packaged:app.isPackaged});}catch(error){log('configurePaymentFrames failed:',error&&error.message);}
 // premium pass: the sentences the core writes name the AI the person connected (the browser window tells main: panel.cjs `ai-name`; a core that does not export this yet is fine)
 let offSayAi=null;try{if(core&&typeof core.setSayAi==='function')offSayAi=require('./host-ai.cjs').onChange(name=>{try{core.setSayAi(name);}catch(error){log('setSayAi failed:',error&&error.message);}});}catch(error){log('host-ai failed:',error&&error.message);}

 const {createStore}=loadStoreFactory(core);
 // R101 SEC-L2b: the SecretBox exists before the store so the store can keep the latest state of the history's hash chain outside its database (audit/seal.ts) and notice a removed tail
 const secretBox=createSecretBox({safeStorage});
 const store=createStore({dir,auditSeal:secretBox,log:(message)=>log(message)});
 if(store.recoveredFrom)log('the agent database was unreadable and has been replaced; the old file was kept');
 // PL-15 (packages/agent-core/src/store/backup.ts): a schema migration copies the database first (the last 3 copies are kept in acira-agent/backups); an OLDER build that finds a database a newer
 // one wrote opens the newest copy it can read instead of refusing, keeps the newer file aside, and says so once, in plain words.
 if(store.migrated)log('the agent database moved from schema',store.migrated.from,'to',store.migrated.to,store.migrated.backup?'(copy kept: '+path.basename(store.migrated.backup.file)+')':'(NO copy could be written)');
 if(store.downgraded){
  const d=store.downgraded,when=String(d.backup.at).slice(0,16).replace('T',' ');
  log('an older build opened the agent database backup of',d.backup.at,'because schema',d.found,'is newer than',d.known,'; the newer file is kept as',path.basename(d.keptNewer));
  if(env.ACIRA_AGENT_TEST!=='1'){
   try{void electron.dialog.showMessageBox({type:'info',title:'Your data was opened as it was before the last update',buttons:['OK'],defaultId:0,noLink:true,
    message:'This version of Acira is older than the one that last used your data.',
    detail:'It opened your data as it was on '+when+' UTC, before that update. Chats and settings changed since then are kept aside and come back if you update again. Nothing was deleted.'}).catch(()=>{});}catch{/* no dialog at this point: the log line above says it */}
  }
 }
 const interrupted=store.markInterruptedRuns();
 if(interrupted)log('runs interrupted by the last shutdown:',interrupted);

 // RP-2: replay frames are encrypted at rest with a key wrapped by the OS (frame-crypto.cjs); the panel gets them back through the frames protocol, which decrypts in memory
 const frameCrypto=require('./frame-crypto.cjs').createFrameCrypto({dir,secretBox,log});
 // RP-2 (17 Nov 2026): pages of sensitive sites are recorded as PROTECTED frames, sealed by the core (replay/protected.ts) to a key pair whose private half
 // is wrapped by the OS and unwrapped only after the person verifies with the vault's own gate (Windows Hello / PIN / Windows password, passwords/gate.cjs).
 // A sealed frame is stored as it is (never through the ordinary frame key) and the ordinary paths refuse it (frame-crypto.cjs decrypt).
 let protectedReplay=null;
 try{
  if(core&&typeof core.createProtectedReplay==='function'){
   protectedReplay=core.createProtectedReplay({dir,secretBox,onError:(where,error)=>log('protected frames:',where,error&&error.message),
    // always a FRESH prompt (ensureFresh): an earlier vault unlock never opens protected screenshots; scope 'replay' (Q-SEC2, board #6): this prompt
    // answers only the replay, so it never opens the vault's cached window (reveal / copy / export / delete passwords, cards, Tor items)
    verify:async purpose=>{
     const adapter=host&&host.activeAdapter&&host.activeAdapter();
     const gate=adapter&&typeof adapter.passwords==='function'?adapter.passwords().gate:null;
     if(!gate||typeof gate.ensureFresh!=='function')return{ok:false,code:'unavailable'};
     const result=await gate.ensureFresh(purpose==='export'?'replay-export':'replay',undefined,{scope:'replay'});
     return result&&result.ok===true?{ok:true,method:typeof result.method==='string'?result.method:undefined}:{ok:false,code:result&&result.code||'failed'};
    }});
  }
 }catch(error){log('protected frames unavailable:',error&&error.message);protectedReplay=null;}
 try{
  const plainSave=store.saveFrame.bind(store);
  store.saveFrame=(runId,seq,jpeg)=>plainSave(runId,seq,protectedReplay&&protectedReplay.isSealed(jpeg)?jpeg:frameCrypto.encrypt(jpeg));
 }catch(error){log('frame encryption not applied:',error&&error.message);}
 // The panel's frames protocol: an ordinary frame is decrypted in memory; a protected one is served ONLY while it is the picture of an approval that waits for the person
 const decryptFrameFor=(bytes,ref)=>{
  if(protectedReplay&&protectedReplay.isSealed(bytes)){
   const live=ref&&protectedReplay.approvalFrame(ref.runId,ref.seq);
   if(!live)throw new Error('protected frame');
   return Buffer.from(live);
  }
  return frameCrypto.decrypt(bytes);
 };
 // Acira Cloud accounts (stream P): config from the environment, a dev-only .env.local, or desktop/agent/cloud-config.json (never shipped with real values);
 // with none of them every method still answers as offline Free and nothing touches the network.
 let cloudAuth=null;
 try{
  cloudAuth=require('./cloud-auth.cjs').createCloudAuth({
   core,userDataDir:app.getPath('userData'),secretBox,shell:electron.shell,env,
   /* INS1: the Insider allowance. Only reads what the browser keeps for the profile the account signs in from (insider-proof.cjs); without a key or a certificate nothing is ever sent. */
   insiderProof:(()=>{try{const made=require('./insider-proof.cjs').createInsiderProof({userDataDir:app.getPath('userData'),keys:electron.safeStorage?require('../passwords/vault.cjs').safeStorageKeys(electron.safeStorage):null,env});const fn=made.proof;fn.holds=made.holds;return fn;}catch{return null;}})(),
   /* INS6: OAuth sign-in opens in an ordinary tab of the person's own window (the browser host's personTabs: no claim, no lease, nothing injected); lazy because the host is built after the accounts. */
   signInTab:{current:()=>host.personTabs.current(),open:a=>host.personTabs.open(a),select:id=>host.personTabs.select(id),close:id=>host.personTabs.close(id),onClosed:(id,cb)=>host.personTabs.onClosed(id,cb),/* GH1: where the sign-in tab is (address, loading) and the one resume of the authorize step */state:id=>host.personTabs.state(id),probe:id=>host.personTabs.probe(id),navigate:(id,url)=>host.personTabs.navigate(id,url)},
   devEnvFile:app.isPackaged?null:path.resolve(__dirname,'..','..','.env.local'),
   configFile:path.join(__dirname,'cloud-config.json'),
   onChange:(_snapshot,profileId)=>{try{accountPush(profileId);}catch{/* the panel may be closed */}}, /* ACCT4: bridge.pushUi never existed; the real push reaches only that profile's panels */
   /* ACCT3: the agent's account belongs to a browser profile: the one that is active when this build first starts adopts the older app-wide sign-in, once (cloud-auth.cjs adoptLegacy). */
   activeProfile:()=>host.activeProfileId(),
   /* ACCT-ID: the sign-in provider's picture is re-encoded by the browser's own image routine (Electron nativeImage: a small square PNG, 64 KB at most) and, where the browser profile has none, shown there. */
   imageEncoder:(bytes)=>{try{const img=electron.nativeImage.createFromBuffer(bytes);if(img.isEmpty())return null;const s=img.getSize();const side=Math.min(256,Math.max(1,Math.min(s.width,s.height)));const crop=img.crop({x:Math.floor((s.width-Math.min(s.width,s.height))/2),y:Math.floor((s.height-Math.min(s.width,s.height))/2),width:Math.min(s.width,s.height),height:Math.min(s.width,s.height)});for(const px of [Math.min(128,side),96,64]){const out=crop.resize({width:px,height:px,quality:'best'}).toPNG();if(out.length<=60*1024)return{mime:'image/png',bytes:out};}return null;}catch{return null;}},
   fillProfile:(id,details)=>{try{return services&&services.profileHost&&typeof services.profileHost.fillProfile==='function'?services.profileHost.fillProfile(id,details):null;}catch{return null;}},
   clearProfile:(id,set)=>{try{return services&&services.profileHost&&typeof services.profileHost.clearFilled==='function'?services.profileHost.clearFilled(id,set):null;}catch{return null;}},
   log:{warn:(...args)=>log(...args)},
  });
 }catch(error){log('cloud accounts unavailable:',error&&error.message);}
 const panels=new Set();
 const asking=new Map(); // chatId -> the words its question card asks (panelExpand {asking})
 const accountPush=require('./account-push.cjs').createAccountPush({panels:()=>panels,profileOf:panel=>{try{return panel&&typeof panel.profileId==='function'?panel.profileId():undefined;}catch{return undefined;}},bridge:()=>bridge});
 const testEvents=[],testChunks=[],runStates=new Map(),takenOverTabs=new Set(),holdingTab=new Map();let labelSubmitsRef=null;/* agent review round 2: tabs the person ever took over count as their own tab for the site labels (site-labels.cjs isAgentTab) */
 let frontTimer=null,notifier=null,runtime=null,app_=null,bridge=null,keepAlive=null,waits=null,keepAlivePaused=false;

 const updateBadge=()=>{
  if(keepAlive){try{keepAlive.refresh();}catch(error){log('keep-alive refresh failed',error&&error.message);}} // a run started or ended: the sleep blocker, the tray, a hidden app that is done quits
  if(!notifier)return;
  let running=0,awaiting=0;
  for(const state of runStates.values()){if(state==='awaiting_approval'||state==='awaiting_rules'||state==='user_control')awaiting++;else if(state==='running'||state==='planning'||state==='quarantined'||state==='stopping')running++;}
  notifier.setState({running,awaiting});
  pushBadges(); // the per-window counts change even when the total does not (a run moved between windows) and when a panel is new
 };
 const emit=event=>{
  try{
   /* C6 (14.12 clarity): which chats the person holds the tab of right now (a take-over until it is handed back or its run ends): their notice and their Chats row say "You have the tab" */
   if(event&&event.type==='takeover'&&typeof event.runId==='string'){try{const row=store.repo('runs').get(event.runId),chat=row&&typeof row.chatId==='string'?row.chatId:'';if(chat){if(event.state==='handed_back')holdingTab.delete(chat);else if(!event.auto)holdingTab.set(chat,event.runId);}}catch{/* unreadable run: no mark */}}
   if(event&&event.type==='run.state'&&['done','stopped','error','interrupted','idle'].includes(event.state))for(const [chat,run] of holdingTab)if(run===event.runId)holdingTab.delete(chat);
   if(event&&event.type==='takeover'&&typeof event.tabId==='string'&&event.tabId){takenOverTabs.add(event.tabId);if(takenOverTabs.size>2000)takenOverTabs.delete(takenOverTabs.values().next().value);/* agent review round 2: the person acts in this tab (a sign-in may happen): its site is marked like a tab of the person's own (sticky, site + profile only) */try{const pid=event.profile&&typeof event.profile.profileId==='string'?event.profile.profileId:'';let site=typeof event.site==='string'?event.site:'';if(!site){const t=host.peekTab(event.tabId);site=t&&t.url?require('./site-labels.cjs').siteOfUrl(t.url):'';}if(labelSubmitsRef&&pid&&site)labelSubmitsRef.notePerson(pid,site);}catch{/* the labels are not up: the second-tab rule still sees the tab */}}
   if(event&&event.type==='run.state'){if(['done','stopped','error','interrupted','idle'].includes(event.state))runStates.delete(event.runId);else runStates.set(event.runId,event.state);if(event.state==='done'){try{for(const tabId of host.claimedTabs())if(host.claimRunId(tabId)===event.runId)doneTabs.set(tabId,{at:Date.now(),chatId:typeof event.chatId==='string'?event.chatId:undefined});setTimeout(pushBadges,4100).unref?.();}catch{/* the host is not up yet */}}updateBadge();try{host.runState(event.runId,event.state);}catch{/* the host is not up yet */}}
   else if(event&&event.type==='step')pushTabsSoon(); // a run's new tab shows its presence without waiting for a state change
   if(env.ACIRA_AGENT_TEST==='1'){testEvents.push(event);if(testEvents.length>5000)testEvents.shift();}
   bridge&&bridge.pushEvent(event,panelContentsFor(event&&event.runId,event&&event.chatId));
   if(waits)waits.onEvent(event); // AP-7: every wait on the person becomes an OS notification that says what is waiting (waits.cjs)
   if(blocksPerson(event))void autoOpenFor(event).catch(error=>log('side panel auto-open failed',error&&error.message)); // 98 §A: the one exception that may open the side panel (once per run, never elsewhere)
  }catch(error){log('emit failed',error&&error.message);}
 };
 const emitChunk=chunk=>{
  try{if(env.ACIRA_AGENT_TEST==='1'){testChunks.push(chunk);if(testChunks.length>20000)testChunks.shift();}bridge&&bridge.pushChunk(chunk,panelContentsFor(chunk&&chunk.runId,chunk&&chunk.chatId));}
  catch(error){log('emitChunk failed',error&&error.message);}
 };

 const panelFor=sender=>[...panels].find(panel=>panel.contents===sender);
 // HI-2: a run belongs to the browser profile it started in. Its events and chunks go only to the panels of windows that show that profile; a run whose profile is unknown reaches every panel.
 const homeByRun=new Map();
 const panelProfile=panel=>{try{return panel&&typeof panel.profileId==='function'?panel.profileId():undefined;}catch{return undefined;}};
 const homeOfRun=(runId,chatId)=>{
  if(typeof runId==='string'&&homeByRun.has(runId))return homeByRun.get(runId);
  let home;
  try{
   const row=typeof runId==='string'?store.repo('runs').get(runId):null;home=row&&row.homeProfileId;
   if(!home&&typeof chatId==='string'){const chat=store.repo('chats').get(chatId);home=chat&&chat.homeProfileId;}
  }catch{/* the store is closing */}
  if(home&&typeof runId==='string'){homeByRun.set(runId,home);if(homeByRun.size>500)homeByRun.delete(homeByRun.keys().next().value);}
  return home;
 };
 const panelContentsFor=(runId,chatId)=>{
  const home=homeOfRun(runId,chatId);
  return [...panels].filter(panel=>{if(!home)return true;const mine=panelProfile(panel);return !mine||mine===home;}).map(panel=>panel.contents).filter(contents=>contents&&!contents.isDestroyed());
 };
 /** The panel of the window a run lives in: the window of a tab it holds, else a panel that shows its profile (the focused one first), else any. */
 const runPanel=new Map(); // runId -> the panel it was last attributed to: a run does not hop between windows when focus moves
 const panelForRun=runId=>{
  const all=[...panels];
  try{
   for(const tabId of host.claimedTabs()){
    if(host.claimRunId(tabId)!==runId)continue;
    const win=typeof host.windowOfTab==='function'?host.windowOfTab(tabId):null;
    const hit=win&&all.find(panel=>{try{return panel.window()===win;}catch{return false;}});
    if(hit){runPanel.set(runId,hit);if(runPanel.size>500)runPanel.delete(runPanel.keys().next().value);return hit;}
   }
  }catch{/* the host is closing */}
  const remembered=runPanel.get(runId);
  if(remembered&&all.includes(remembered))return remembered;
  const home=homeOfRun(runId);
  const mine=all.filter(panel=>!home||!panelProfile(panel)||panelProfile(panel)===home);
  const pick=mine.find(panel=>{try{const win=panel.window();return win&&!win.isDestroyed()&&win.isFocused();}catch{return false;}})||mine[0]||all[0]||null;
  if(pick&&typeof runId==='string')runPanel.set(runId,pick);
  return pick;
 };
 // 98 §A: a notification click, Review, "Go to chat" and a Continue row all land on the run's home (panel.revealRun): its chat page, else the side panel it was asked in, else a new chat page.
 const revealFor=({chatId,runId,from})=>{
  const panel=(typeof runId==='string'?panelForRun(runId):null)||[...panels][0];
  if(panel&&typeof chatId==='string'&&chatId)void Promise.resolve(panel.revealRun({chatId,runId,...(from==='notification'?{from}:{})})).catch(error=>log('reveal failed:',error&&error.message));
 };
 // A run is blocked on the person: an approval, a sign-in / 2FA / CAPTCHA / help hand-off, a grant or a lease. Never the plan card (awaiting_rules) and never "Looks done".
 const blocksPerson=event=>{
  if(!event||typeof event.type!=='string'||typeof event.runId!=='string')return false;
  if(event.type==='approval.requested')return Boolean(event.approval&&typeof event.approval.id==='string');
  if(event.type==='takeover')return event.state==='requested'&&event.ready!==true;
  return event.type==='grant.requested'||event.type==='lease.requested';
 };
 // 98 ruling 1 (take-over reveal): when the core hands a tab to the person (sign-in, 2FA, CAPTCHA, "help"), browser-host selects that tab and raises its window ONLY when this answers yes: that window is
 // focused AND the person is already on that run's chat (chat page, split pane or the side panel showing it) or on a tab the run holds. Otherwise the hand-off is passive: the tab's presence,
 // the pill, the OS notification ("Acira is paused and needs you") and the phone say it; the person comes to it with Review or the tab.
 async function mayReveal({tabId,runId,window:win,activeTabId}){
  try{
   if(!win||win.isDestroyed()||!win.isFocused())return false;
   if(typeof activeTabId==='string'&&(activeTabId===tabId||host.claimRunId(activeTabId)===runId))return true;
   const panel=panelForRun(runId);
   if(!panel||typeof panel.viewing!=='function')return false;
   let chatId='';try{const row=store.repo('runs').get(runId);chatId=row&&typeof row.chatId==='string'?row.chatId:'';}catch{chatId='';}
   return chatId?await panel.viewing(chatId):false;
  }catch{return false;}
 }
 async function autoOpenFor(event){
  const panel=panelForRun(event.runId);
  if(!panel||typeof panel.autoOpen!=='function')return false;
  let chatId=typeof event.chatId==='string'?event.chatId:'';
  if(!chatId){try{const row=store.repo('runs').get(event.runId);chatId=row&&typeof row.chatId==='string'?row.chatId:'';}catch{chatId='';}}
  const tabIds=[];
  try{for(const tabId of host.claimedTabs())if(host.claimRunId(tabId)===event.runId)tabIds.push(tabId);}catch{/* the host is not up yet */}
  return panel.autoOpen({runId:event.runId,chatId,tabIds});
 }
 // toolbar badge: the state ({running, awaiting}) goes to the chrome of every window (opts.browser.chromeState of each panel)
 // ST-1: the toolbar badge and Stop show what runs or waits IN THIS WINDOW (a run belongs to the window of its tabs / its panel), not the app-wide total
 // 96 §4.7: the agent's presence on its tabs for the tab strip and the address field: {tabId: {s:'working'|'needs'|'done', c:chatId}};
 // 'done' lasts 4 s after the run ends. Only tabs of this window; states and the chat id only (never a title, a site or the task).
 const doneTabs=new Map(); // tabId -> {at, chatId}
 // 98 §B / D44: what a tab shows for the run that holds it: working (loader), checking (the quarantine trial: scan lights), needs (heartbeat: an approval, the plan card), control (the person has the tab: still lights)
 const presenceOf=state=>state==='awaiting_approval'||state==='awaiting_rules'?'needs':state==='user_control'?'control':state==='quarantined'?'checking':'working';
 const tabsFor=panel=>{
  const out={};let win=null;try{win=panel.window();}catch{win=null;}
  try{
   for(const tabId of host.claimedTabs()){
    const runId=host.claimRunId(tabId),state=runStates.get(runId);if(!state||Object.keys(out).length>=48)continue;
    try{if(win&&host.windowOfTab(tabId)!==win)continue;}catch{continue;}
    let chatId;try{const row=store.repo('runs').get(runId);chatId=row&&typeof row.chatId==='string'?row.chatId:undefined;}catch{chatId=undefined;}
    out[tabId]={s:presenceOf(state),...(chatId?{c:chatId}:{})};
   }
  }catch{/* the host is not up yet */}
  // UX pass FA (U2-16): an Acira chat page tab ('chat:<tabId>' in the map) says the state of ITS OWN chat's live run (the most urgent if a chat has more than one), never the window's: a tab whose chat finished long ago shows the idle mark.
  // The chrome used to give every chat tab the window's most urgent state, so every one of them looked busy and nobody could tell which tab was the live one.
  try{
   const pages=typeof panel.chatPages==='function'?panel.chatPages():[];
   if(pages.length){
    const rank={needs:3,control:2,checking:1,working:0},byChat=new Map();
    for(const [runId,state] of runStates){
     let chatId;try{const row=store.repo('runs').get(runId);chatId=row&&typeof row.chatId==='string'?row.chatId:undefined;}catch{chatId=undefined;}
     if(!chatId)continue;
     const s=presenceOf(state),had=byChat.get(chatId);
     if(had===undefined||rank[s]>rank[had])byChat.set(chatId,s);
    }
    for(const page of pages){
     if(Object.keys(out).length>=48)break;
     const s=byChat.get(page.chatId);
     if(s)out['chat:'+page.tabId]={s,c:page.chatId}; // keyed apart from the tabs a run holds: the address field's lights and presence menu never read it (they look a tab id up), the strip and the sidebar do (ui/agentLights.ts withAcirTabs)
    }
   }
  }catch{/* the panel has no chat pages yet */}
  const now=Date.now();
  for(const [tabId,d] of doneTabs){if(now-d.at>4000){doneTabs.delete(tabId);continue;}if(!out[tabId])out[tabId]={s:'done',...(d.chatId?{c:d.chatId}:{})};}
  return out;
 };
 let tabsPushAt=0,tabsPushTimer=null;
 const pushTabsSoon=()=>{if(tabsPushTimer)return;const wait=Math.max(0,500-(Date.now()-tabsPushAt));tabsPushTimer=setTimeout(()=>{tabsPushTimer=null;tabsPushAt=Date.now();pushBadges();},wait);if(tabsPushTimer.unref)tabsPushTimer.unref();};
 const countsFor=panel=>{
  let running=0,awaiting=0;
  for(const [runId,state] of runStates){
   let owner=null;try{owner=panelForRun(runId);}catch{/* the host is not up yet */}
   if(owner&&owner!==panel)continue;
   if(state==='awaiting_approval'||state==='awaiting_rules'||state==='user_control')awaiting++;else if(state==='running'||state==='planning'||state==='quarantined'||state==='stopping')running++;
  }
  // liveTotal: runs and waits of EVERY window (the presence menu offers "Stop all tasks" from two); the counts above are this window's
  let liveTotal=0;for(const state of runStates.values()){if(state==='awaiting_approval'||state==='awaiting_rules'||state==='user_control'||state==='running'||state==='planning'||state==='quarantined'||state==='stopping')liveTotal++;}
  return{running,awaiting,liveTotal,tabs:tabsFor(panel),behaviour:require('./behaviour.cjs').snapshot(store.settings)/* 99 B8: the Settings > Acira > Behaviour rows, for the chrome (chrome-preload.cjs keeps them) */};
 };
 const pushBadges=()=>{for(const panel of panels){try{if(typeof panel.chromeState==='function')panel.chromeState(countsFor(panel));}catch(error){log('chromeState failed',error&&error.message);}}};
 // NOTIF1: is one of Acira's windows in front? (no Windows notification then; the tab, the group and the chat list show the state)
 const acirFocused=()=>windowInFront(electron); // NOTIF2: the browser's windows are BaseWindows, which the BrowserWindow-only getter never sees
 notifier=createNotifier({electron,focused:acirFocused,iconFile:require('./app-icon.cjs').existingIcon(),onOpen:target=>revealFor({...target,from:'notification'}),pushState:()=>pushBadges(),log,behaviour:key=>require('./behaviour.cjs').read(store.settings,key)});/* 99 B10: Settings > Acira > Behaviour rows notifyNeedsMe / notifyFinished / sound, read when a notice is raised */

 // PL-14: the computer does not suspend under a run (powerSaveBlocker). Closing the last window quits like the original browser (a running task is stopped first, 3 s at most); ONLY the person's own
 // setting "Keep Acira running in the background for scheduled tasks" (behaviour.runInBackground, off by default, forced off by managed policy agent.background=false) with a schedule on hides it into
 // the tray instead. Quitting during a run asks first (keep-alive.cjs; main.cjs calls interceptWindowClose / confirmQuit through panel.cjs).
 try{
  keepAlive=require('./keep-alive.cjs').createKeepAlive({
   electron,app,runStates:()=>runStates,
   schedulesActive:()=>require('./wake.cjs').needsAgent({userData:app.getPath('userData'),argv:[]}).reasons.includes('schedules'),
   /* the person's own choice, unless the organisation forces it off (managed policy agent.background=false) */
   backgroundAllowed:()=>require('./keep-alive.cjs').backgroundAllowed({managedSnapshot:()=>require('./managed-policy.cjs').managedStatus(),managedSetting:(name)=>require('./managed-policy.cjs').managedSetting(name),personSetting:()=>require('./behaviour.cjs').enabled(store.settings,'behaviour.runInBackground')}),/* R101 smallfix: the decision is keep-alive.cjs backgroundAllowed (fail-closed on any error) */
   noticeShown:()=>store.settings.get('background.noticeShown',false)===true,markNoticeShown:()=>store.settings.set('background.noticeShown',true),
   agentTabs:()=>{const ids=[];try{for(const tabId of host.claimedTabs()){const state=runStates.get(host.claimRunId(tabId));const owned=host.isAgentOpened?host.isAgentOpened(tabId):false;/* R101 Q1: only the pages the agent opened itself are ignored by the 'Close Acira?' count; a tab the person lent counts */if(state&&owned&&require('./keep-alive.cjs').ACTIVE_STATES.has(state))ids.push(tabId);}}catch{/* the host is not up yet */}return ids;},
   stopAll:(why)=>(bridge?bridge.call('stopAll',why&&why.closing===true?{closing:true}:{}):Promise.resolve()),
   /* SEC-R110: a Stop a moment ago may still be ending its coding agent's programs (Windows needs a few hundred ms): the window does not close and the app does not restart under it */
   killsPending:()=>{try{return Boolean(core&&typeof core.pendingTreeKillCount==='function'&&core.pendingTreeKillCount()>0);}catch{return false;}},
   /* ENTERPRISE control 3a: the kill switch from the tray (a person at this computer: the tray is the app's own menu, never a page) */
   pauseAgent:()=>(bridge?bridge.call('enterprise.pause',{source:'tray'}).then(()=>{keepAlivePaused=true;}):Promise.resolve()),
   resumeAgent:()=>(invoke?invoke('enterprise.resume',{source:'tray'},{sender:null,via:'panel'}).then(()=>{keepAlivePaused=false;}):Promise.resolve()),
   agentPaused:()=>keepAlivePaused,
   iconFile:require('./app-icon.cjs').appIconFile(),log,
  });
 }catch(error){log('keep-alive unavailable:',error&&error.message);keepAlive=null;}

 const pageDebugger=options.pageDebugger||require('../page-debugger.cjs');
 // WP-A: the quarantine trial host (egress hold in the shell's RequestPipeline + always-on egress sentinel). WP-B's trial-state.cjs / trial-journal.cjs plug in when those files exist;
 // ACIRA_AGENT_TRIAL=off leaves the host without `trial` (every quarantine case then takes the existing pre-click path).
 let trial=null;
 if(env.ACIRA_AGENT_TRIAL!=='off'){
  try{
   const stateModule=require('./trial-state.cjs');
   const journal=require('./trial-journal.cjs').createTrialJournal({dir:path.join(app.getPath('userData'),'trial-journal'),secretBox});
   trial=require('./quarantine-trial.cjs').createTrialHost({electron,log,stateModule,journal,requireJournal:true});
  }catch(error){log('quarantine trial unavailable:',error&&error.message);trial=null;}
 }
 // board #4: screenshots blur every field the text snapshot hides (core's classifyField decides, in main, from the fields' attributes)
 const host=createBrowserHost({electron,pageDebugger,notifier,log,trial,quarantineRequired:env.ACIRA_AGENT_TRIAL!=='off',mayReveal:info=>mayReveal(info),overlayFactory:o=>require('./overlay.cjs').createOverlay({...o,settings:store.settings}/* 99 B7: Behaviour rows (controlledBar) */),...(env.ACIRA_AGENT_GLOW==='off'?{}:{glowFactory:o=>require('./glow-window.cjs').createGlow({...o,guard:env.ACIRA_AGENT_INPUT_GUARD!=='off',settings:store.settings}/* 99 B7: Behaviour rows (glow, pointer, holdInput, controlledBar) */)}),...(core&&typeof core.classifyField==='function'?{classifyField:core.classifyField}:{})});
 // R101 DEMO-E: Chromium's network service crashed and restarted (a real run hung 12 minutes after one): held requests are failed, the runtime told, the guard proven or every run stopped (network-recovery.cjs). Listens next to the browser's own handler.
 let networkRecovery=null;
 try{networkRecovery=require('./network-recovery.cjs').createNetworkRecovery({app,host,trial,log,stopAll:()=>(bridge?bridge.call('stopAll',{}):Promise.resolve())});networkRecovery.install();if(typeof host.setNetworkProver==='function')host.setNetworkProver(()=>networkRecovery.reprove());}catch(error){log('network recovery unavailable:',error&&error.message);networkRecovery=null;}
 const browserPrompts=require('./browser-prompts.cjs').installBrowserPrompts({app:electron&&electron.app,ipcMain:electron&&electron.ipcMain,peek:()=>({host}),log}); // W-GAPS-C: a client-certificate request in a tab the agent holds is answered with no certificate (never silently picked)
 const testNotifications=[];
 waits=require('./waits.cjs').createWaits({
  notifier,log,focused:acirFocused,
  titleOf:chatId=>{try{const chat=store.repo('chats').get(chatId);return chat&&chat.title||'';}catch{return '';}},
  tabHost:tabId=>{const peek=host.peekTab(tabId);return peek?peek.url:'';},
  viewing:async(runId,chatId)=>{const panel=panelForRun(runId);return panel&&typeof panel.viewing==='function'?panel.viewing(chatId):false;},
  flash:runId=>{const panel=panelForRun(runId);if(panel&&typeof panel.flash==='function')panel.flash();},
  onShown:info=>{if(env.ACIRA_AGENT_TEST==='1'){testNotifications.push({...info,at:Date.now()});if(testNotifications.length>200)testNotifications.shift();}},
 });
 // NOTIF1/NOTIF2: coming back to Acira clears our notice; a task that works while the person is away counts as one they left. BaseWindow focus is not forwarded to app events, so the front is read every 400 ms.
 try{let front=acirFocused();const timer=frontTimer=setInterval(()=>{try{const now=acirFocused();if(now===front)return;front=now;if(front)notifier.focusGained();waits.focusChanged(front);}catch{/* shutting down */}},400);if(timer&&typeof timer.unref==='function')timer.unref();}catch(error){log('focus watch unavailable:',error&&error.message);}

 const paths={userData:app.getPath('userData'),mainUserData:(()=>{const main=require('./data-folder.cjs').mainUserData({appData:app.getPath('appData'),appPath:app.getAppPath()});if(!main)log('discovery: main data folder unknown or redirected; no profile counts as main');return main;})(),dir,framesDir:store.paths.framesDir,dbFile:store.paths.dbFile,panelRoot:!app.isPackaged&&env.ACIRA_AGENT_PANEL_ROOT?path.resolve(env.ACIRA_AGENT_PANEL_ROOT):path.join(__dirname,'panel'),agentDir:__dirname};
 // D2: generated documents (docx / pptx / xlsx / pdf / csv / md) and reads of attached files: the core's DocumentHost (documents.cjs). Files go to <Downloads>\Acira and never replace an existing file.
 const documents=require('./documents.cjs').createDocuments({electron,app,paths,env,log,isUserPickedFile:p=>typeof host.isUserPickedFile==='function'&&host.isUserPickedFile(p),getWindow:runId=>{try{const panel=runId?panelForRun(runId):null;return panel&&typeof panel.window==='function'?panel.window():undefined;}catch{return undefined;}},
  // Settings > Files: the person's output folder (setting `documentsFolder`, '' = <Downloads>\Acira) and every folder files ever went to (`documentsFolders`, so old file cards still open)
  getFolder:()=>store.settings.get('documentsFolder',''),setFolder:value=>store.settings.set('documentsFolder',value||null),
  folders:{list:()=>{const v=store.settings.get('documentsFolders',[]);return Array.isArray(v)?v:[];},add:dir=>{const v=store.settings.get('documentsFolders',[]),list=Array.isArray(v)?v:[];if(typeof dir==='string'&&dir&&!list.includes(dir))store.settings.set('documentsFolders',[...list,dir].slice(-10));}}});
 host.documents=documents;
 // TELEM8: Acira's own version. A development launch (`electron .`) reports Electron's own number as the app's; the package's version is used then (the same rule as about.cjs)
 const productVersion=(()=>{const reported=String(app.getVersion()||'');if(reported&&reported!==String(process.versions.electron||''))return reported;try{const pkg=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','..','package.json'),'utf8'));if(pkg&&typeof pkg.version==='string'&&pkg.version)return pkg.version;}catch{/* no package file */}return reported;})();
 const appInfo={version:productVersion,packaged:app.isPackaged,platform:process.platform};
 // Q's injection-test summary for Settings > Safety (safety.report): the repository copy in development, the copy package-agent.mjs puts next to this file in an installed build.
 paths.safetyReport=(()=>{const bundled=path.join(__dirname,'safety-report.json');if(app.isPackaged)return bundled;const dev=path.resolve(__dirname,'..','..','docs','security','safety-report.json');return fs.existsSync(dev)?dev:bundled;})();
 // P: the phone relay reads {url, anonKey, pageUrl} from the same cloud configuration as the account code (null when Acira Cloud is not configured: LAN only)
 const services=loadSideServices({electron,host,store,secretBox,paths,log,env,approvalImage:require('./approval-image.cjs').createApprovalImage({nativeImage:electron.nativeImage,readFrame:(runId,seq)=>{try{return frameCrypto.decrypt(fs.readFileSync(store.framePath(runId,seq)));}catch{return undefined;}},maxWidth:720,quality:62}),cloud:()=>(cloudAuth&&typeof cloudAuth.phoneRelayConfig==='function'?cloudAuth.phoneRelayConfig():null)});
 // Phone push (P2): every wait waits.cjs announces (approval, permission card, sign-in hand-off, grant, lease, finished task) also wakes a phone that opted in to notifications, with the OS notification's text
 try{if(waits&&services.phoneServer&&typeof services.phoneServer.attachWaits==='function')services.phoneServer.attachWaits(waits);}catch(error){log('phone push waits unavailable:',error&&error.message);}
 // SEC-REAL-2 (round 2): the phone listener the person turned on comes back after a restart (only while a phone is paired; the agent being OFF means this never runs)
 let phoneRestored=null;try{if(services.phoneServer&&typeof services.phoneServer.restore==='function')phoneRestored=services.phoneServer.restore().catch(error=>log('phone listener not restored:',error&&error.message));}catch(error){log('phone listener not restored:',error&&error.message);}

 const openLink=url=>{const panel=[...panels][0];if(!panel)throw new Error('No panel');return panel.navigate(url);};
 // R101: a page in the person's SYSTEM browser (https, or http to this computer). First-run setup signs in to an AI plan there: while setup is open the browser's own pages are hidden, so a tab would load where nobody can see it.
 const openExternal=url=>{let u;try{u=new URL(String(url));}catch{throw new Error('That is not a web address.');}if(u.protocol!=='https:'&&!(u.protocol==='http:'&&(u.hostname==='127.0.0.1'||u.hostname==='localhost')))throw new Error('Only https addresses open in the system browser.');return electron.shell.openExternal(u.toString());};
 const deps={
  host,store,secrets:secretBox,secretBox,emit,emitChunk,paths,services,notifier,appInfo,env,log,openLink,openExternal,signInWindow:signInWindowPort,
  onError:(where,error)=>log('error in',where,error&&error.message?error.message:String(error)),
  // R101 (D6/C9): an AI sign-in finished, failed or was cancelled, or an AI was signed out: every window's panel reads providers and settings again (the chip, Settings and the lists show the one store; no restart)
  onConnectionsChanged:change=>{
   log('connections changed:',change&&change.id,change&&change.status);
   for(const panel of panels){try{if(typeof panel.connectionsChanged==='function')panel.connectionsChanged(change);}catch(error){log('connectionsChanged failed',error&&error.message);}}
  },
  isCaptureWithheld:()=>false,
  // the evidence file (audit.export format html) embeds a run's recorded screenshots: read through the frame decryption (frame-crypto.cjs)
  readFrame:(runId,seq)=>{try{return frameCrypto.decrypt(fs.readFileSync(store.framePath(runId,seq)));}catch{return undefined;}},
  // RP-2: protected frames, read as stored (sealed) and opened by the core only after the person verified
  ...(protectedReplay?{protectedReplay,readStoredFrame:(runId,seq)=>{try{return fs.readFileSync(store.framePath(runId,seq));}catch{return undefined;}}}:{}),
  appVersion:appInfo.version,
  // I3: public Google / Microsoft OAuth client ids (integrations-config.json, allow-listed keys only) and the highlighted approval screenshot for remote channels (opt-in per channel)
  integrationsConfig:require('./integrations-config.cjs').readIntegrationsConfig(__dirname,log),
  renderApprovalImage:require('./approval-image.cjs').createApprovalImage({nativeImage:electron.nativeImage,readFrame:(runId,seq)=>{try{return frameCrypto.decrypt(fs.readFileSync(store.framePath(runId,seq)));}catch{return undefined;}}}),
  createVaultFill:hooks=>createVault(hooks),
  pickElement:(payload,ctx)=>pickElement(payload,ctx),
  ...(cloudAuth&&cloudAuth.hasCloud()?{cloudFor:cloudAuth.cloudFor}:{}), /* ACCT3: one Cloud per browser profile */
  /* WIRE1: Acira's guard server (remote decisions, task permit and receipt): ONLY when an endpoint is configured (guard.endpoint); otherwise nothing is loaded and nothing is ever sent. guard-wiring.cjs */
  ...(()=>{try{const g=require('./guard-wiring.cjs').loadGuardWiring({core,electron,store,paths,env,log,appVersion:appInfo.version});return g?{guard:g}:{};}catch(error){log('guard wiring unavailable',error&&error.message);return{};}})(),
  confirmConfigWrite:plan=>confirmConfigWrite(plan),
  /** G: start the browser at login so schedules can run (packaged builds only). */
  loginItem:enabled=>host.setLoginItem(enabled),
 };
 /* QA only (R101 final): the real-browser campaign gives a test profile a fake coding agent for ONE agent id, so the choosing, the live lists and a first step can be driven without anyone's CLI or plan. Only with a test data folder AND a QA run, and only the file it names (JSON {agent, command, args, env}, read at each launch so a journey can change it); never set by the app. */
 if(env.ACIRA_QA_RUN==='1'&&env.ACIRA_BROWSER_TEST_DATA&&env.ACIRA_TEST_ACP_FAKE){const fakeFile=env.ACIRA_TEST_ACP_FAKE;deps.acp={launchOverride:agent=>{try{const fake=JSON.parse(fs.readFileSync(fakeFile,'utf8'));return fake&&agent===fake.agent&&typeof fake.command==='string'&&Array.isArray(fake.args)?{command:fake.command,args:fake.args.map(String),env:fake.env&&typeof fake.env==='object'?fake.env:{}}:undefined;}catch(error){log('the test coding agent could not be read',error&&error.message);return undefined;}}};}

 // C's element picker ("Never let Acira click this"): runs on the active tab of the active window, observational only.
 let testPickHooks={};
 let elementPicker=null;
 const generations=new WeakMap();
 // QA only (ACIRA_AGENT_TEST=1): __aciraAgentTest.pickElement({selector}) answers a pick as if the person had clicked that element, so no human is needed. testPick is the one-shot
 // "next pick" armed when nothing is waiting yet; waiting is the pick that is open right now (the overlay is up), which is answered and its overlay closed.
 let testPick=null,waiting=null;
 /** The pick for the first element that matches `selector` on the active tab: the same observational extractor the picker overlay uses (target-metadata.cjs) and the same normalisation, so the shape is the picker's. */
 async function pickBySelector(selector){
  if(typeof selector!=='string'||!selector||selector.length>500)throw Object.assign(new Error('A selector is required.'),{code:'invalid_args'});
  const adapter=host.activeAdapter();
  if(!adapter)throw new Error('An ordinary browser window is required.');
  const st=adapter.state(),tab=st.tabs.find(t=>t.id===st.activeTabId);
  if(!tab||!host.peekTab(tab.id))throw new Error('The active tab is not one the agent may see.');
  const entry=adapter.pages().get(tab.id),contents=entry&&entry.view&&entry.view.webContents;
  if(!contents||contents.isDestroyed())throw new Error('The active tab is not available.');
  const {inspectElement}=require('./target-metadata.cjs'),{normalizePick}=require('./element-picker.cjs');
  const target=await contents.executeJavaScript('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');return el?('+inspectElement.toString()+')(el):null;})()',false);
  if(!target)throw Object.assign(new Error('No element matches that selector.'),{code:'not_found'});
  const picked=normalizePick({source:{origin:new URL(contents.getURL()).origin,profile_id:tab.browserProfileId,tab_id:tab.id},target});
  if(!picked)throw new Error('TARGET_METADATA_UNSUPPORTED');
  return picked;
 }
 async function pickElement(_payload,ctx){
  if(env.ACIRA_AGENT_TEST==='1'&&testPick){const selector=testPick;testPick=null;return pickBySelector(selector);}
  const real=pickElementWithOverlay(ctx);
  if(env.ACIRA_AGENT_TEST!=='1')return real;
  return new Promise((resolve,reject)=>{
   const slot={resolve,reject};waiting=slot;
   real.then(value=>{if(waiting===slot){waiting=null;resolve(value);}},error=>{if(waiting===slot){waiting=null;reject(error);}});
  });
 }
 async function pickElementWithOverlay(ctx){
  const adapter=host.activeAdapter();
  if(!adapter)throw new Error('An ordinary browser window is required.');
  // 99 RUL-1: pressing Pick on Settings > Rules (the active tab is Settings, not a page) switches to the page the person was last on, runs the pick there, and brings Settings back
  const isWeb=t=>Boolean(t)&&/^https?:/i.test(String(t.url||''));
  let backTo=null;
  {
   const st0=adapter.state(),here=st0.tabs.find(t=>t.id===st0.activeTabId);
   if(!isWeb(here)){
    let panel=null;try{panel=panelFor(ctx&&ctx.sender);}catch{panel=null;}
    const lastId=panel&&typeof panel.lastWebTab==='function'?panel.lastWebTab():null,webTabs=st0.tabs.filter(isWeb),page=(lastId&&st0.tabs.find(t=>t.id===lastId&&isWeb(t)))||(webTabs.length===1?webTabs[0]:null);
    if(!page)throw Object.assign(new Error('NO_PAGE_TAB'),{code:'no_page_tab'});
    backTo=here?here.id:null;
    adapter.dispatch({type:'tab.select',id:page.id});
    const until=Date.now()+3000;
    while(Date.now()<until){const st=adapter.state();if(st.activeTabId===page.id){const seen=host.peekTab(page.id);if(seen)break;}await new Promise(r=>setTimeout(r,60));}
   }
  }
  if(!elementPicker)elementPicker=require('./element-picker.cjs').createElementPicker({WebContentsView:electron.WebContentsView,session:electron.session,getWindow:()=>host.activeWindow()});
  const resolveSource=()=>{
   const st=adapter.state(),tab=st.tabs.find(t=>t.id===st.activeTabId),seen=tab&&host.peekTab(tab.id);
   if(!seen)return null;
   const entry=adapter.pages().get(tab.id),contents=entry&&entry.view&&entry.view.webContents;
   if(!contents||contents.isDestroyed()||contents.isLoadingMainFrame())return null;
   let counter=generations.get(contents);
   if(!counter){counter={value:1};generations.set(contents,counter);contents.on('did-start-navigation',()=>{counter.value++;});}
   const bounds=entry.view.getBounds();
   if(bounds.width<=0||bounds.height<=0)return null;
   return{contents,profileId:tab.browserProfileId,tabId:tab.id,generation:counter.value,bounds};
  };
  try{return await elementPicker.pick({resolveSource,admissible:()=>true});}
  finally{if(backTo){try{adapter.dispatch({type:'tab.select',id:backTo});}catch{/* Settings was closed meanwhile */}}}
 }
 if(env.ACIRA_AGENT_TEST==='1')testPickHooks={
  async pickElement(options){
   const selector=options&&options.selector;
   const picked=await pickBySelector(selector);
   if(waiting){const slot=waiting;waiting=null;try{if(elementPicker)elementPicker.cancel('test');}catch{/* no overlay */}slot.resolve(picked);}
   else if(!options||options.arm!==false)testPick=selector; // nothing open yet: the NEXT elements.pick resolves with this element (arm:false only reads it)
   return picked;
  },
  /** Whether a pick is open (the overlay is up) or one is armed for the next elements.pick. */
  pickState:()=>({waiting:Boolean(waiting),armed:Boolean(testPick)}),
 };
 // G: connecting an external agent writes into that agent's own config file: show exactly what, and ask first.
 async function confirmConfigWrite(plan){
  const detail=[
   'File: '+plan.file,
   plan.fileExists?'The file exists and will be edited.':'The file does not exist and will be created.',
   plan.existingEntry?'An Acira entry is already there and will be replaced.':'',
   plan.rewritesFormatting?'Comments and formatting in the file will not be kept (a backup is made first).':'',
   '','This exact entry will be written:',plan.entryText,'',plan.disclosure,plan.restartHint,
  ].filter(line=>line!==''||true).join('\n');
  const result=await electron.dialog.showMessageBox(host.activeWindow()||undefined,{type:'question',title:'Connect '+plan.name,message:'Write the Acira connection into '+plan.name+'’s settings?',detail,buttons:['Cancel','Write the file'],defaultId:0,cancelId:0,noLink:true});
  return result.response===1;
 }

 // V's vault-fill plugs into the host. The composition may call deps.createVaultFill(hooks) with its guard hooks; otherwise it starts with none.
 let vault=null;
 function createVault(hooks={}){
  if(vault)return vault;
  const loaded=loadModule(()=>require('./vault-fill.cjs'));
  if(!loaded.module||typeof loaded.module.createVaultFill!=='function')return null;
  const passwords=new Proxy({},{get:(_target,prop)=>(...args)=>{const adapter=host.activeAdapter();if(!adapter||typeof adapter.passwords!=='function')throw new Error('The vault is not available.');return adapter.passwords()[prop](...args);}});
  /* I5: the window's browser importer (main.cjs hands it over as adapter.importer()); resolved at call time so it is always the active window's. */
  const importer=new Proxy({},{get:(_target,prop)=>(...args)=>{const adapter=host.activeAdapter();const found=adapter&&typeof adapter.importer==='function'?adapter.importer():null;if(!found)throw new Error('Importing browser data is not available in this window.');return found[prop](...args);}});
  /* Mail codes (Settings > Vault, default OFF): the trusted reader that finds the code a site e-mailed the person; only the vault fill ever calls it. */
  let mailCode=null;let mailLink=null;
  try{
   const {createMailCodeService}=require('./mail-code.cjs');
   const gmailReader=require('./mail-reader-gmail.cjs');
   const fixtureBase=gmailReader.fixtureBaseFrom(process.env);
   const openPage=gmailReader.createHiddenPageFactory({electron,profileSession:id=>host.profileSession(id),...(fixtureBase?{allowHosts:[new URL(fixtureBase).host]}:{})});
   const gmail=gmailReader.createGmailReader({openPage,...(fixtureBase?{baseUrl:fixtureBase}:{}),log});
   const testWait=fixtureBase&&Number(process.env.ACIRA_MAIL_WAIT_MS)>0?Number(process.env.ACIRA_MAIL_WAIT_MS):0;/* test profile only: a short wait for the fixture mail */
   mailCode=createMailCodeService({core,settings:store.settings,pickReader:()=>gmail,log,...(testWait?{waitMs:testWait,pollMs:2000}:{})});
   /* Magic links (VAULT3, Settings > Vault, default OFF, its own switch): the same reader, plus the trusted redirect follower (a private session, no cookies, only the known mail click-tracking hosts, the real link is never requested). */
   const {createMailLinkService}=require('./mail-link.cjs');
   const {createRedirectResolver,electronHop}=require('./link-resolver.cjs');
   const extraInfra=fixtureBase?['trk-fx.test']:[];/* a disposable test profile only: the fixture's own click-tracking host */
   const trackingSession=electron.session&&electron.session.fromPartition?electron.session.fromPartition('acira-mail-link-resolver'):null;
   const resolve=electron.net?createRedirectResolver({hop:electronHop(electron.net,trackingSession),isInfra:h=>core.mailLink.isLinkInfrastructureHost(h,extraInfra)}):undefined;
   mailLink=createMailLinkService({core,settings:store.settings,pickReader:()=>gmail,resolve,extraInfra,log,...(testWait?{waitMs:testWait,pollMs:2000}:{})});
  }catch(error){log('mail codes / links unavailable',error&&error.message);}
  vault=loaded.module.createVaultFill({passwords,getWindow:()=>host.activeWindow(),host,hooks,importer,mailCode,mailLink,packaged:Boolean(electron.app&&electron.app.isPackaged)/* VAULT1: tells a test-gate fill ('test') from a real OS check ('hello') */});
  host.setVault(vault);if(vault.imports)host.setImports(vault.imports);
  /* I5: "Import from your old browser" (desktop/import-hub): browsers, passwords, cookies, tabs, extensions, Safari ZIP, AI chat history, Undo. */
  try{if(typeof vault.setImportHub==='function'){const hub=require('../import-hub/index.cjs').createImportHub({host,vault:vault.imports,store,log});vault.setImportHub(hub);/* an Undo of an earlier import, the first thing after a restart, must also take back its cookies and saved logins: hook the browser's Undo now, and again while no window is open yet */let tries=0;const hook=()=>{if(hub.attachUndo()||++tries>400)return;const timer=setTimeout(hook,1500);if(timer&&timer.unref)timer.unref();};hook();}}catch(error){log('import hub unavailable',error&&error.message);}
  deps.isCaptureWithheld=tabId=>{const peek=host.peekTab(tabId);return typeof vault.isCaptureWithheld==='function'?Boolean(vault.isCaptureWithheld(tabId,{url:peek?peek.url:undefined})):false;};
  return vault;
 }

 // providers.*, settings.*, chats.*, tabs.list, replay.get answer from the store; the runtime (or the core's own composition) answers the rest.
 const {providersApi,handlers:storeHandlers}=createStoreHandlers({store,host,core,secretBox,env,log,cloudAuth,runtime:()=>runtime});
 deps.providers=providersApi.lookup;
 // Settings > "What leaves this computer" states where the updater asks (the one place those addresses live: update-hosts.cjs); unknown when it cannot be read.
 try{const hosts=require('../browser-services/update-hosts.cjs');deps.network={updateFeedHosts:[hosts.HOST_URL,hosts.GITHUB_FEED_URL,...(Array.isArray(hosts.MIRROR_FEED_URLS)?hosts.MIRROR_FEED_URLS:[])].map(u=>{try{return new URL(u).hostname;}catch{return null;}}).filter((h,i,a)=>h&&a.indexOf(h)===i)};}catch{/* the settings page says "unknown" */}

 /* R101 LABELFACTS: wired HERE, before createAgentApp reads deps. It used to sit inside createVault, which runs only after the core is composed: the core then had no desktop facts (host=no) and every page stayed unproven. */
 /* R101 SEC2: the confidentiality labels of what a run reads: what the browser holds for the page's site at read time (cookies, HTTP sign-in), and the anonymous twin of a page (a private in-memory session, no cookies). */
 let personTabs=null;try{const labels=require('./site-labels.cjs');const agentTabNow=labels.agentTabRule({toolOpenedAt:(k)=>(typeof host.toolOpenedAt==='function'?host.toolOpenedAt(k):undefined),claimRunId:(k)=>host.claimRunId(k),runLive:(run)=>runStates.has(run),takenOver:(k)=>takenOverTabs.has(k)});const labelSubmits=labels.createCredentialSubmits({listTabs:()=>host.listTabs(),onTabAddress:(h)=>(typeof host.onTabAddress==='function'?host.onTabAddress(h):undefined),isAgentTab:agentTabNow});labelSubmitsRef=labelSubmits;/* agent review round 2 (review F1, RT17): only a tab an agent run opened through its OWN open tool (never a pop-up or a tab a page opened), of a run that is still going (or opened a moment ago, before its claim), never taken over, is not a second tab of the site *//* R101 LABELTAB: a tab the PERSON opens on a site during a run feeds the same sticky flag (person-tabs.cjs: site + profile only; inert with no run; nothing with the agent off) */try{personTabs=require('./person-tabs.cjs').createPersonTabWatcher({electron,enabled:()=>{try{return require('./agent-switch.cjs').sharedSwitch(electron.app.getPath('userData')).enabled()!==false;}catch{return false;}},runActive:()=>runStates.size>0,profileOfSession:async(ses)=>{for(const p of await host.listProfiles()){if(host.profileSession(p.profileId)===ses)return p.profileId;}return undefined;},isClaimed:wc=>host.isClaimedContents(wc)||(typeof host.toolOpenedTabOf==='function'&&(id=>id!==undefined&&agentTabNow(id))(host.toolOpenedTabOf(wc))),/* RT17 (five chats): another run's tab, opened by the agent's own tool, is not the person's even before its claim */isInert:u=>require('./inert-page.cjs').isInertUrl(u),isHelper:wc=>{try{const w=electron.BrowserWindow.fromWebContents(wc);return Boolean(w&&require('./helper-windows.cjs').isHelper(w));}catch{return false;}},note:(profileId,site)=>labelSubmits.notePerson(profileId,site)});personTabs.start();}catch(error){log('person-tab watcher unavailable',error&&error.message);}deps.siteFacts=labels.createSiteFacts({host,electron,storageProbe:labels.createStorageProbe({send:async(method,params,tabId,profileId)=>{let t=null;try{let id=tabId||'';if(!id){const q0=Date.now();const viaPage=await labels.sendViaSessionPage({electron,ses:host.profileSession(profileId)},method,params);if(env.ACIRA_QA_RUN==='1')console.log('[acira-label] probe via-page ms='+(Date.now()-q0)+' got='+(viaPage!==undefined));if(viaPage!==undefined)return viaPage;}if(!id||!host.peekTab(id)){const tabs=await host.listTabs();const m=tabs.find(x=>x&&x.profileId===profileId);id=m?m.tabId:'';}const qa=env.ACIRA_QA_RUN==='1'?(w=>console.log('[acira-label] probe '+w)):()=>{};if(!id){qa('no tab of the profile: asking through a page of its session');return await labels.sendViaSessionPage({electron,ses:host.profileSession(profileId)},method,params);}const t0=Date.now();t=await host.acquireCdp(id,'acira-labels',{observeOnly:true});if(!t){qa('lease refused');return undefined;}qa('lease ms='+(Date.now()-t0));return await t.send(method,params);}catch(e){try{if(env.ACIRA_QA_RUN==='1')console.log('[acira-label] probe error '+String(e&&e.message).slice(0,60));}catch{/* log only */}return undefined;}finally{try{if(t)t.release();}catch{/* gone */}}}}),credentialSubmits:labelSubmits,hasStoredLogin:(profileId,site,origin)=>(vault&&typeof vault.hasSavedLoginForSite==='function'?vault.hasSavedLoginForSite(profileId,site,origin):undefined),authEvents:()=>(typeof browserPrompts!=='undefined'&&browserPrompts&&typeof browserPrompts.events==='function'?browserPrompts.events():[]),clientCertSeen:(site)=>(typeof browserPrompts!=='undefined'&&browserPrompts&&typeof browserPrompts.certSeen==='function'?browserPrompts.certSeen(site):undefined),log});const twin=labels.createTwinTransport(electron);if(twin)deps.twinTransport=twin;}catch(error){log('site labels unavailable',error&&error.message);}
 let invoke=null,dispose=async()=>{},echo=false;
 try{
  if(core&&typeof core.createAgentApp==='function'){
   app_=await core.createAgentApp(deps);
   invoke=(name,payload,ctx)=>app_.invoke(name,payload,ctx);
   dispose=async()=>{if(app_&&typeof app_.dispose==='function')await app_.dispose();};
  }else{
   let runtimeInvoke=null;
   try{
    runtime=await composeDefaultRuntime(core,deps);
    runtimeInvoke=runtimeInvoker(runtime);
    dispose=async()=>{if(runtime&&typeof runtime.dispose==='function')await runtime.dispose();};
    log('agent runtime composed (stub gate)');
   }catch(error){
    runtime=null;
    log('the agent runtime could not be composed, running the echo runtime:',error&&error.message);
    const echoRuntime=createEchoRuntime({store,emit,emitChunk});
    runtimeInvoke=(name,payload)=>echoRuntime.invoke(name,payload);echo=true;
   }
   invoke=(name,payload,ctx)=>storeHandlers[name]?Promise.resolve().then(()=>storeHandlers[name](payload,ctx)):runtimeInvoke(name,payload,ctx);
  }
 }catch(error){
  log('agent composition failed, running the echo runtime:',error&&error.message);
  const echoRuntime=createEchoRuntime({store,emit,emitChunk});
  invoke=(name,payload)=>storeHandlers[name]?Promise.resolve().then(()=>storeHandlers[name](payload)):echoRuntime.invoke(name,payload);echo=true;
 }
 if(!vault)createVault({});
 host.setCaptureGuard(tabId=>deps.isCaptureWithheld(tabId)); // a safety net: even a direct captureTab refuses while a secret is on screen

 // The composed core (createAgentApp) serves account.* itself from the same cloud instance (deps.cloud) and lists the included-AI provider itself: registering the account
 // handlers here as well would answer twice. They only stand in when the core could not be composed (echo runtime / default runtime).
 if(cloudAuth&&!app_){
  const base=invoke,mutating=new Set(['account.signIn','account.cancelSignIn','account.signOut','account.upgrade','account.portal']);
  invoke=(name,payload,ctx)=>{
   const own=typeof (ctx&&ctx.profileId)==='string'&&ctx.profileId?cloudAuth.profile(ctx.profileId).ipcHandlers():null,handler=own&&own[name]; /* ACCT3: the asking profile's account */
   if(!handler)return base(name,payload,ctx);
   if(mutating.has(name)&&!(ctx&&(ctx.via==='panel'||ctx.via==='test')))return Promise.reject(Object.assign(new Error('forbidden: '+name+' can only be used from the Acira panel'),{code:'forbidden'}));
   return handler(payload);
  };
 }
 // INS1: the browser profile the account signs in from is the one whose Insider key may back the account's Insider allowance (cloud-auth.cjs noteSignInProfile). Recorded only when the panel itself asks to sign in.
 if(cloudAuth&&typeof cloudAuth.wrapInvoke==='function'&&app_){invoke=cloudAuth.wrapInvoke(invoke);} // INS5: the password becomes the browser's derived key here; the composed core only ever gets the key
 if(cloudAuth&&typeof cloudAuth.noteSignInProfile==='function'){const inner=invoke;invoke=(name,payload,ctx)=>{if(name==='account.signIn'&&ctx&&(ctx.via==='panel'||ctx.via==='test')&&typeof ctx.profileId==='string'){try{cloudAuth.noteSignInProfile(ctx.profileId);}catch{/* never blocks the sign-in */}}return inner(name,payload,ctx);};}
 // 99 B8 (Settings > Acira > Behaviour): a flipped row reaches every window's chrome at once (the badge push carries the rows); main itself reads the stored value at each decision.
 {const inner=invoke,behaviour=require('./behaviour.cjs');invoke=(name,payload,ctx)=>{const out=inner(name,payload,ctx);if(name==='settings.set'&&payload&&typeof payload==='object'&&behaviour.isBehaviourKey(payload.key))Promise.resolve(out).then(()=>{try{pushBadges();if(keepAlive)keepAlive.refresh();/* the background setting may have changed */}catch(error){log('behaviour push failed',error&&error.message);}},()=>undefined);if(typeof name==='string'&&name.startsWith('schedules.'))Promise.resolve(out).then(()=>{try{if(keepAlive)keepAlive.refresh();/* a schedule was switched on or off: a hidden app with none left quits */}catch{}},()=>undefined);/* UX pass FA (U1-31): the chrome's chat lists (sidebar Chats, toolbar menu, Continue strip) read again at once after a delete, rename, pin or archive, not at their next poll */else if(name==='chats.delete'||name==='chats.rename'||name==='chats.fork'||(name==='settings.set'&&payload&&typeof payload==='object'&&payload.key==='chats.marks'))Promise.resolve(out).then(()=>{try{pushBadges();}catch(error){log('chat list push failed',error&&error.message);}},()=>undefined);return out;};}

 // R101 final (QA P1 #1): an AI saved / removed / adopted or a coding agent chosen on ONE surface reaches every other open panel at once (connection-changes.cjs), not only plan sign-ins.
 invoke=require('./connection-changes.cjs').withConnectionAnnouncements(invoke,change=>deps.onConnectionsChanged(change),log);
 /* ENTERPRISE control 3a (ENT2): pause / resume from ANY entry (tray, shortcut, Settings, phone, the chat's Resume) tells every open panel (the composer shows the paused line and Resume) and keeps the tray entry true; also read once now, so a restart that finds the agent paused shows "Resume the agent" in the tray */
 {const inner=invoke,sync=status=>{try{keepAlivePaused=!!(status&&status.kill&&status.kill.paused);if(keepAlive&&typeof keepAlive.refresh==='function')keepAlive.refresh();}catch{/* the tray is going away */}},tell=()=>{try{for(const panel of panels)if(typeof panel.enterpriseChanged==='function')panel.enterpriseChanged();}catch(error){log('enterprise push failed',error&&error.message);}};
  invoke=(name,payload,ctx)=>{const out=inner(name,payload,ctx);if(name==='enterprise.pause'||name==='enterprise.resume')Promise.resolve(out).then(status=>{sync(status);tell();},()=>undefined);return out;};
  Promise.resolve().then(()=>inner('enterprise.status',{},{sender:null,via:'panel'})).then(sync,()=>undefined);}

 /* Problem 2 (co-founder, 17 Dec, about 2,500 chats): a deleted chat is no tab's chat in ANY window (panel.chatsDeleted): its side panels and chat tabs let it go, so no view is ever sent back to it, and a view that
    still shows it moves to a fresh chat. Told after the core removed it, before the answer goes back. Delete all history: the chats it removed are the ones listed before and gone after. */
 const chatsGone=ids=>{if(!ids.length)return;for(const panel of panels){try{if(typeof panel.chatsDeleted==='function')panel.chatsDeleted(ids);}catch(error){log('chat delete push failed',error&&error.message);}}};
 {const inner=invoke,tell=chatsGone;
  const idsOf=list=>(Array.isArray(list)?list:[]).map(c=>c&&c.id).filter(id=>typeof id==='string');
  invoke=(name,payload,ctx)=>{
   if(name==='chats.delete'&&payload&&typeof payload==='object'&&typeof payload.chatId==='string'){const chatId=payload.chatId;return Promise.resolve(inner(name,payload,ctx)).then(out=>{tell([chatId]);return out;});}
   if(name==='chats.deleteAll')return Promise.resolve(inner('chats.list',undefined,ctx)).then(idsOf,()=>[]).then(before=>Promise.resolve(inner(name,payload,ctx)).then(async out=>{let after=[];try{after=idsOf(await inner('chats.list',undefined,ctx));}catch{after=before;}const kept=new Set(after);tell(before.filter(id=>!kept.has(id)));return out;}));
   return inner(name,payload,ctx);
  };}

 // The in-page Stop / Take over / Hand back buttons (overlay.cjs) act on the run that claimed the tab, through the same route as the panel.
 host.onIndicatorAction(({tabId,runId,mode,action,note})=>{
  if(mode==='recording'){ // the Stop on the teach-by-showing pill: ends the recording like the panel's Stop (the panel's poll then shows the review)
   if(action==='stop')Promise.resolve().then(()=>invoke('skills.save',{teach:{action:'stop'}},{sender:null,via:'panel'})).catch(error=>{if(!(error&&error.code==='not_implemented'))log('teach stop from the page failed:',error&&error.message);});
   return;
  }
  if(!runId){log('overlay action for a tab without a run:',action);return;}
  if(action==='chat'){ // "Go to chat" / "Review" on the pill: the same destination as a notification click and a Continue row, the run's home (panel.revealRun)
   let chatId=null;try{const row=store.repo('runs').get(runId);chatId=row&&typeof row.chatId==='string'?row.chatId:null;}catch{chatId=null;}
   try{revealFor({chatId,runId});}catch(error){log('go to chat failed:',error&&error.message);}
   return;
  }
  const call=action==='stop'?['stop',{runId}]:action==='handback'?['takeover.handback',{runId,tabId,...(note?{note}:{})}]:action==='hold'?['takeover.hold',{runId,tabId}]:['takeover.start',{runId,tabId}]; // 'hold' = "Not yet" on the countdown of an automatic continue
  Promise.resolve().then(()=>invoke(call[0],call[1],{sender:null,via:'overlay'})).catch(error=>{if(!(error&&error.code==='not_implemented'))log('overlay action',action,'failed:',error&&error.message);});
 });

 // Settings > Safety > Export diagnostics: one redacted zip (diagnostics.cjs), built here, saved through the OS dialog, never uploaded.
 const diagnostics=require('./diagnostics.cjs').createDiagnostics({app,store,paths,appInfo,env,agentState:()=>({echo}),logFiles:()=>agentLog.logFiles()});
 const requireClick=async sender=>{
  let active=env.ACIRA_AGENT_TEST==='1';
  if(!active){try{active=await sender.mainFrame.executeJavaScript('navigator.userActivation.isActive');}catch{active=false;}}
  if(!active)throw Object.assign(new Error('Save files with a click'),{code:'no_user_activation'});
 };
 const fileSaver=require('./save-as.cjs').createSaveAs({dialog:{showSaveDialog:(...args)=>{const stub=env.ACIRA_AGENT_TEST==='1'&&globalThis.__aciraAgentTest&&globalThis.__aciraAgentTest.dialog;return(stub||electron.dialog).showSaveDialog(...args);}},downloadsDir:()=>app.getPath('downloads'),log});
 const about=require('./about.cjs').createAbout({app,shell:electron.shell,links:()=>(cloudAuth&&typeof cloudAuth.aboutLinks==='function'?cloudAuth.aboutLinks():{}),log});
 const notifyTimes=[];
 // Acira Cloud account extras (sign in with the e-mailed code, Restore purchase, delete / export my data) and "Send feedback" + opt-in crash reports (builder P2): cloud-shell.cjs.
 // Reports go to the founder's OWN Acira Cloud project only (cloud.reportEndpoint()), never to the Acira Browser project; crash reports are off until the person turns them on.
 let cloudShell=null,offReporter=null;
 try{
  if(cloudAuth){
   cloudShell=require('./cloud-shell.cjs').createCloudShell({cloudAuth,userDataDir:app.getPath('userData'),appInfo,diagnostics,panelFor:sender=>panelFor(sender),requireClick,log});
   offReporter=cloudShell.reporter.install({app,process});
  }
 }catch(error){log('cloud account extras unavailable:',error&&error.message);cloudShell=null;}
 const panelInfo=(_payload,sender)=>{const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');return{...panel.shellInfo(),echo,version:appInfo.version,...(panelProfile(panel)?{profileId:panelProfile(panel)}:{})};};
 // 96 §2.1: shell.expand true = "Open as page", false = "Open beside pages"; {showing:chatId} = the chat the app shows (a chat page tab keeps it).
 const panelExpand=(payload,sender)=>{const panel=panelFor(sender);
  // 21 Dec: {asking:{chatId, text|null}} = the title of the question card on screen for that chat (approvals/asking.ts), for the browser's notice; one line, short, gone when the card goes
  if(panel&&payload&&typeof payload==='object'&&payload.asking&&typeof payload.asking==='object'){const a=payload.asking,id=typeof a.chatId==='string'&&/^[\w:.-]{1,200}$/.test(a.chatId)?a.chatId:'';if(!id)return{ok:false};const text=typeof a.text==='string'?a.text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g,' ').replace(/\s+/g,' ').trim().slice(0,160):'';if(text)asking.set(id,text);else asking.delete(id);pushBadges();return{ok:true};}
  // 96 §4.2: {sideBySide: tabId} puts the chat page and that site in the browser's split view; {chatOnly: true} closes the site's pane
  // 99 PLAN-2 (B6): {user:true} = the person's own click; without it panel.cjs splits by itself only after Run, never for Acira's own pages in the One Acira tab layout
  if(panel&&payload&&typeof payload==='object'&&typeof payload.sideBySide==='string'){return{ok:typeof panel.sideBySide==='function'&&panel.sideBySide(payload.sideBySide.slice(0,200),{user:payload.user===true})};}
  if(panel&&payload&&typeof payload==='object'&&payload.chatOnly===true){return{ok:typeof panel.chatOnly==='function'&&panel.chatOnly()};}
  // 14.11: {lightbox: {url, alt, box, from, ...}} = the enlarged screenshot over the whole browser window (lightbox.cjs); {lightbox: null, instant?} closes it. {ok:false} = the panel draws it itself
  if(panel&&payload&&typeof payload==='object'&&Object.prototype.hasOwnProperty.call(payload,'lightbox')){return{ok:typeof panel.lightbox==='function'&&panel.lightbox(payload.lightbox,payload.instant===true)};}
  // 99 REP-6 (B1): {replay: boolean} = a replay is open / closed in the chat pane of a split: the agent view spans both panes while it is open
  if(panel&&payload&&typeof payload==='object'&&typeof payload.replay==='boolean'){return{ok:typeof panel.replayWide==='function'&&panel.replayWide(payload.replay)};}
  // 99 SIDE-6 (B1): {sideWidth: px, commit?: boolean} = the side panel's dragged width (clamped in panel.cjs); commit:false while the pointer is down (nothing is saved), commit:true (the default) when it is released
  if(panel&&payload&&typeof payload==='object'&&typeof payload.sideWidth==='number'){return{ok:typeof panel.setSideWidth==='function',width:typeof panel.setSideWidth==='function'?panel.setSideWidth(payload.sideWidth,payload.commit!==false):0};}
  // 99 §26.2 (B6): {openChat: chatId, newTab: true} = a chat row's "Open in new tab": the ONE path that opens a second Acira tab (right of the active tab, on that chat)
  if(panel&&payload&&typeof payload==='object'&&typeof payload.openChat==='string'&&payload.newTab===true){return{ok:typeof panel.openChatInNewTab==='function'&&panel.openChatInNewTab(payload.openChat.slice(0,200))};}
  // R101 UI-5: {showChat: chatId} = Activity's "Open task" (Settings is another surface than the chat): the chat's own tab when it has one (selected), else a new one; never a second tab for the same chat
  if(panel&&payload&&typeof payload==='object'&&typeof payload.showChat==='string'){const id=payload.showChat.slice(0,200);return{ok:/^[A-Za-z0-9_.:-]{1,200}$/.test(id)&&typeof panel.showChatPage==='function'&&panel.showChatPage(id)===true};}
  // 99 §26.4 (B6): {pages:{action,...}}: the live page card, "Pages Acira used" and "Close Acira's pages" (panel.pages checks every tab id against this window)
  // SHOP6: {pages:{action:'openSite', site, url, tabId}} = "Open <site>" on a task's refusal line after the task ended: the person's own tab on that address, the chat beside it. Like a link in the chat, only after a click in the panel (transient user activation), never from script alone
  if(panel&&payload&&typeof payload==='object'&&payload.pages&&typeof payload.pages==='object'){
   const asked=payload.pages;
   return(async()=>{
    if(asked.action==='openSite'){let active=false;try{active=await sender.mainFrame.executeJavaScript('navigator.userActivation.isActive');}catch{active=false;}if(!active)return{ok:true,result:{ok:false}};}
    const result=typeof panel.pages==='function'?await panel.pages(asked):null;
    return{ok:result!=null,result};
   })();
  }
  // 98 D13: {openSettings: pageId} = browser Settings > Acira at that page (a fixed list of ids, main builds the target); D15: {ground: '#rrggbb'} = the side surface's own ground (validated)
  if(panel&&payload&&typeof payload==='object'&&typeof payload.openSettings==='string'){return Promise.resolve(typeof panel.openSettings==='function'?panel.openSettings(payload.openSettings.slice(0,32),payload.at==='plan'?'plan':undefined):false).then(ok=>({ok:ok===true}));}
  if(panel&&payload&&typeof payload==='object'&&typeof payload.ground==='string'){return{ok:typeof panel.setGround==='function'&&panel.setGround(payload.ground.slice(0,16))};}
  if(panel&&payload&&typeof payload==='object'&&typeof payload.showing==='string'){if(typeof panel.showing==='function')panel.showing(payload.showing.slice(0,200),typeof payload.title==='string'?payload.title.slice(0,200):undefined);return{ok:true};}const value=typeof payload==='boolean'?payload:payload&&payload.expanded;if(!panel||typeof value!=='boolean')throw new Error('Invalid panel state');panel.expand(value);return{ok:true};};
 const panelClose=(_payload,sender)=>{const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');panel.close();return{ok:true};};
 const panelHandlers={'shell.info':panelInfo,'shell.expand':panelExpand,'shell.close':panelClose,'panel.ready':panelInfo,'panel.expand':panelExpand,'panel.close':panelClose};
 bridge=createBridge({
  ipcMain,
  panels:()=>[...panels].map(panel=>panel.contents).filter(contents=>contents&&!contents.isDestroyed()),
  // HI-2: the profile of the asking panel's window is added HERE (never read from the payload); chats, replay and audit are limited to it.
  invoke:(name,payload,ctx)=>{const panel=ctx&&ctx.sender?panelFor(ctx.sender):null,profileId=panel?panelProfile(panel):undefined;const out=invoke(name,payload,profileId?{...ctx,profileId}:ctx);/* 14.10 (architecture review): an answer to a one-shot wait the core took ends its system notification (waits.cjs answered) */const kind=ONE_SHOT_ANSWERS[name];if(kind&&waits){Promise.resolve(out).then(result=>{if(result&&result.ok===false)return;const p=payload&&typeof payload==='object'?payload:{};waits.answered(kind,['id','scheduleId','pairingId','proposalId'].map(k=>p[k]));},()=>{});}return out;},
  shell:{
   ...panelHandlers,
   ...(cloudShell?cloudShell.handlers:{}),
   // NG-3, Settings > Ask Acira shortcut: the global Ctrl/Cmd+Shift+Space switch. quickask.get -> {enabled, available, registered, accelerator}; quickask.set {enabled} remembers the choice and applies it at once.
   'quickask.get':(_payload,sender)=>{if(!panelFor(sender))throw new Error('Unknown panel');return{enabled:quickControl.wanted(store.settings),...quickControl.status()};},
   'quickask.set':(payload,sender)=>{
    if(!panelFor(sender))throw new Error('Unknown panel');
    const enabled=!(payload&&payload.enabled===false);
    store.settings.set(quickControl.SETTING,enabled);quickControl.apply(enabled);
    return{enabled,...quickControl.status()};
   },
   // PL-16, Settings > About (about.cjs): version, licence, notices, source and legal links of this release; opening the licence / notices / source offer files that ship in resources/legal
   'about.info':(_payload,sender)=>{if(!panelFor(sender))throw new Error('Unknown panel');return about.info();},
   'about.openLegal':async(payload,sender)=>{if(!panelFor(sender))throw new Error('Unknown panel');return about.openLegal(payload);},
   // The panel's exports: the OS "Save as" dialog decides where the file goes (save-as.cjs). Only after a click in the panel, like open-link (the test hook may skip that).
   'files.saveAs':async(payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    await requireClick(sender);
    return fileSaver.saveAs(payload,{window:(()=>{try{return panel.window();}catch{return undefined;}})()});
   },
   // D2: the file card in the chat (Open / Show in folder). Only a file this process saved (or one inside the Acira output folder) and only a document type; after a click in the panel.
   'files.open':async(payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    await requireClick(sender);
    return documents.open(String(payload&&payload.path||''));
   },
   // Settings > Files: the folder files are saved in. The OS folder dialog is the person's choice (after a click); the setting is written here, never from a path the panel sends.
   'files.folder':(_payload,sender)=>{if(!panelFor(sender))throw new Error('Unknown panel');return documents.folderInfo();},
   'files.chooseFolder':async(payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    await requireClick(sender);
    const reset=Boolean(payload&&payload.reset);
    return documents.chooseFolder({reset,window:(()=>{try{return panel.window();}catch{return undefined;}})()});
   },
   'files.reveal':async(payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    await requireClick(sender);
    return documents.reveal(String(payload&&payload.path||''));
   },
   // What the diagnostics zip will hold (names and sizes, and what it never holds); nothing is written.
   'diagnostics.preview':(_payload,sender)=>{if(!panelFor(sender))throw new Error('Unknown panel');return{ok:true,...diagnostics.preview()};},
   // Builds the zip and offers it through the Save dialog (after a click). {ok:true,path,files,bytes} | {canceled:true}
   'diagnostics.export':async(_payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    await requireClick(sender);
    const built=diagnostics.build();
    const saved=await fileSaver.saveAs({suggestedName:built.fileName,mediaType:built.mediaType,content:built.zip.toString('base64'),encoding:'base64'},{window:(()=>{try{return panel.window();}catch{return undefined;}})()});
    return saved&&saved.ok?{...saved,files:built.files.length,bytes:built.bytes}:saved;
   },
   // An OS notification from the panel (a run finished while the person was elsewhere); its click focuses the window and opens the panel on that chat.
   'shell.notify':(payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    const made=panelNotice(payload); // NOTIF2: cleaned there; a "finished:" tag is refused (waits.cjs is the one voice for finished tasks, an old panel cannot bring the spam back)
    if(made.invalid)throw Object.assign(new Error('A notification needs a title'),{code:'invalid_args'});
    if(made.refused)return{ok:true,shown:false,refused:made.refused};
    const t=Date.now();while(notifyTimes.length&&t-notifyTimes[0]>10000)notifyTimes.shift();
    if(notifyTimes.length>=5)return{ok:true,shown:false,limited:true};
    notifyTimes.push(t);
    const shown=notifier.notify(made.notice);
    return{ok:true,shown};
   },
   // R101 W-REC: recordings.list / usage / delete / deleteAll are core channels now (agent-core src/audit/recordings.ts): scoped to this window's profile, bytes overwritten before the files go, the protected-snapshot key pair destroyed when nothing is left
   'tabs.activate':async(payload)=>{const tabId=payload&&payload.tabId;if(typeof tabId!=='string')throw new Error('Invalid tab');await host.activateTab(tabId,{user:true});return{ok:true};}, // the person's own click (Watch, Show me): always reveals
   'open-link':async(payload,sender)=>{
    const panel=panelFor(sender);if(!panel)throw new Error('Unknown panel');
    const url=typeof payload==='string'?payload:payload&&payload.url;
    let parsed;try{parsed=new URL(String(url));}catch{throw new Error('Not a link');}
    const internal=parsed.protocol==='acira:'&&['passwords','settings'].includes(parsed.hostname)&&!parsed.username&&!parsed.password;
    if(parsed.protocol!=='https:'&&parsed.protocol!=='http:'&&!internal)throw new Error('Only web links, acira://passwords and acira://settings can be opened');
    if(String(url).length>2048)throw new Error('Link too long');
    // a link opens only after a click in the panel (transient user activation), never from script alone
    let active=false;try{active=await sender.mainFrame.executeJavaScript('navigator.userActivation.isActive');}catch{active=false;}
    if(!active)throw new Error('Open links with a click');
    // Q-UX: acira://passwords is not a browser page (navigating to it was refused, so "Open Passwords settings" and "Add a card" did nothing).
    // It opens browser Settings on its Passwords section (acira://passwords/cards: on the cards control), else plain Settings.
    if(internal&&parsed.hostname==='passwords'){
     const cards=parsed.pathname.replace(/\//g,'')==='cards';
     if(await openPasswordSettings(panel,cards?{setting:'passwords-cards'}:{section:'Passwords'}))return{ok:true};
     await panel.navigate('acira://settings');return{ok:true};
    }
    // 99 OUT-6 (B6): a link in the chat opens in a background tab (the chat stays on screen); Ctrl/Cmd+click ({foreground:true}) opens it in front as before
    if(!internal&&!(payload&&typeof payload==='object'&&payload.foreground===true)&&typeof panel.openLinkBehind==='function'&&panel.openLinkBehind(parsed.href))return{ok:true};
    await panel.navigate(parsed.href);return{ok:true};
   },
  },
  onError:(name,error)=>{if(!(error&&error.code==='not_implemented'))log('ipc',name,'failed:',error&&error.message);},
 });

 try{if(cloudAuth)cloudAuth.start();}catch(error){log('cloud accounts did not start:',error&&error.message);}
 /* CARD1: the safety server away / back, as state only, to every panel (the "can't be reached" card turns into "it is back" by itself). Nothing here looks at the network. */
 try{if(deps.guard&&deps.guard.net)require('./guard-link-push.cjs').createGuardLinkPush({link:deps.guard.net.link,bridge:()=>bridge});}catch(error){log('guard link push unavailable',error&&error.message);}

 const agent={
  host,store,secretBox,notifier,bridge,paths,appInfo,services,cloudAuth,
  /** keep-alive.cjs (or null): main.cjs asks it before a window closes or the app quits (through panel.cjs). */
  get keepAlive(){return keepAlive;},
  get echo(){return echo;},
  invoke:(name,payload,ctx)=>bridge.call(name,payload,ctx&&typeof ctx.profileId==='string'?ctx.profileId:undefined), // ACCT-NT2: the profile a main-process caller acts for reaches the core (it was dropped here)
  openExternal,
  /** R101 N8: the setup window that is signing in hands over its window host (panel.cjs setupAction 'sign-in'). */
  setSignInWindow:impl=>{signInWindowHolder.impl=impl&&typeof impl.open==='function'&&typeof impl.close==='function'&&typeof impl.onClosed==='function'?impl:null;},
  /**
   * R101 (D6/C9): the browser's first-run setup card connects an AI for real (sign in with a plan, choose a coding agent). Those core channels
   * are panel-only, and the card is not the panel, so main (panel.cjs setupAction, after main.cjs checked the sender of acira:agentic-setup) calls them
   * here with the panel's authority, from a short allow-list. Nothing else gets this door.
   */
  invokeSetup:(name,payload)=>{
   if(!SETUP_CHANNELS.has(name))return Promise.reject(new Error('Not allowed from setup: '+name));
   if(!invoke)return Promise.reject(new Error('The agent is not ready yet.'));
   return invoke(name,payload,{sender:null,via:'panel',senderIsPanel:true});
  },
  /** A browser profile is being removed: every task of it stops. */
  stopProfile(profileId){if(app_&&app_.core&&typeof app_.core.stopProfile==='function')app_.core.stopProfile(profileId);},
  /** A browser profile was removed: everything the agent keeps for it is erased (compose.ts eraseProfile), its sign-in too, and no open panel goes on showing one of its chats. True: nothing is left. */
  async eraseProfile(profileId){
   const out=await(app_&&app_.core&&typeof app_.core.eraseProfile==='function'?app_.core.eraseProfile(profileId):store.eraseProfile(profileId));
   const account=cloudAuth?cloudAuth.forgetProfile(profileId):require('./cloud-auth.cjs').forgetAccountFiles(dir,profileId);
   chatsGone(out.chats);
   log('a removed profile was erased:',out.chats.length,'chats',out.left||!account?'(something is still in use)':'');
   return out.left===0&&account;
  },
  emit,emitChunk,
  /** R101 UI-6 (N3): the chat this chat was forked from (its id), or '' (not a fork, or unreadable). panel.cjs chatPages() puts it on every chat page so the tab groups and the tab can place and mark a fork. */
  forkOf:chatId=>{try{const chat=typeof chatId==='string'&&chatId?store.repo('chats').get(chatId):null;return chat&&typeof chat.forkOf==='string'?chat.forkOf:'';}catch{return '';}},
  registerPanel(panel){panels.add(panel);try{if(bridge&&panel&&panel.contents)bridge.watchInput(panel.contents);}catch{/* the bridge starts later: its first call attaches the watcher */}return()=>panels.delete(panel);},
  /** The badge counts of one window ({running, awaiting}). */
  badgeOf:panel=>countsFor(panel),
  /** UX pass FA (U2-24): the live runs of one chat, so "Stop this task" on an Acira chat tab stops that chat's own run (the tab holds a chat, not a page a run claims). */
  liveRunsOfChat(chatId){const out=[];if(typeof chatId!=='string'||!chatId)return out;for(const runId of runStates.keys()){try{const row=store.repo('runs').get(runId);if(row&&row.chatId===chatId)out.push(runId);}catch{/* unreadable row: not this chat's */}}return out;},
  /** The chats the browser's own doors list for one window (the sidebar's Chats section, the toolbar menu, the notices): its profile's chats with their states
   *  (continue-strip.cjs; the name is the channel's). Titles, states and times only; read-only; never a model call. Nothing of it goes on the New Tab (G1). */
  async continueOf(panel){
   if(!invoke)return{chats:[],counts:{needs:0,running:0}};
   const profileId=panelProfile(panel);
   let chats=[];
   try{chats=await invoke('chats.list',undefined,{via:'chrome',...(profileId?{profileId}:{})});}catch{chats=[];}
   /* R101 UI-12 (S21): no schedules read: the next-schedule line belonged to the New Tab's Continue strip, which is gone */
   // 99 B10: the pins and archived chats the All chats view saves (setting "chats.marks"), so every door (strip, sidebar, toolbar menu) agrees with it
   let marks=null;try{marks=await invoke('settings.get',{key:'chats.marks'},{via:'chrome'});}catch{marks=null;}
   const out=require('./continue-strip.cjs').continueStrip(chats,{marks:marks&&typeof marks==='object'?marks:null});
   // the question a waiting chat's card asks, in its own words (panelExpand {asking}); a chat that waits no more forgets it
   for(const row of out.chats)if(row.kind==='needs'&&asking.has(row.chatId))row.ask=asking.get(row.chatId);
   for(const row of out.chats)if(row.kind==='needs'&&holdingTab.has(row.chatId))row.wait='takeover'; // C6: the person holds this chat's tab
   // 14.12 clarity (the panel's chat rows mark a chat that has a schedule): the browser's Chats rows say it too. Only which chats have one and whether it is paused; never its words.
   try{const list=await invoke('schedules.list',{},{via:'chrome',...(profileId?{profileId}:{})}),seen=new Map();for(const s of (list&&Array.isArray(list.schedules)?list.schedules:[]))if(s&&typeof s.chatId==='string'&&s.chatId)seen.set(s.chatId,s.enabled===true||seen.get(s.chatId)==='on'?'on':'paused');for(const row of out.chats){const state=seen.get(row.chatId);if(state)row.schedule=state;}}catch{/* no schedules read: no marks */}
   for(const id of [...asking.keys()])if(!out.chats.some(row=>row.chatId===id&&row.kind==='needs'))asking.delete(id);
   return out;
  },
  /** R101 W8: one chat's row-menu action for the browser's own doors (panel.chatAction hands it the agent view's hooks). The core's own chat commands do the work, scoped to the asking window's profile:
   *  a chat of another profile (or one that is gone) answers {ok:false} like any unknown chat, so nothing confirms it exists. facts -> {ok, recorded}; rename -> chats.rename; delete -> chats.delete
   *  (messages, runs, events and recordings, the core's hardened removal) plus the chat's pin mark, refused while a run of it lives; fork -> chats.fork (a NEW chat with the conversation only, opened in a new
   *  Acira tab, on the view's default model and posture); pin -> the "chats.marks" setting; stop -> the runtime's stop of every live run of the chat; openTab; replay (the view opens the chat at its last run's replay). */
  async chatDo(panel,request,hooks){
   const r=request&&typeof request==='object'?request:{};
   const chatId=typeof r.chatId==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(r.chatId)?r.chatId:'';
   const action=typeof r.action==='string'?r.action:'';
   const h=hooks&&typeof hooks==='object'?hooks:{};
   // "New chat" (the sidebar's + and the toolbar menu): a fresh chat in a new Acira tab, never the conversation the view last showed
   if(action==='newChat')return{ok:typeof h.newChat==='function'?Boolean(await h.newChat()):false};
   // the Chats section's own "Hide chats from the sidebar": the existing Settings > Acira > Behaviour row (behaviour.chatsInSidebar), the way back is that row
   if(invoke&&action==='hideSection'){try{await invoke('settings.set',{key:'behaviour.chatsInSidebar',value:false},{via:'chrome'});return{ok:true};}catch{return{ok:false};}}
   if(!invoke||!chatId||!['facts','rename','delete','fork','pin','stop','openTab','replay'].includes(action))return{ok:false};
   const profileId=panelProfile(panel),ctx={via:'chrome',...(profileId?{profileId}:{})};
   const tell=message=>{try{if(typeof h.shell==='function')h.shell(message);}catch{/* no view */}};
   const marksOf=async()=>{let raw=null;try{raw=await invoke('settings.get',{key:'chats.marks'},{via:'chrome'});}catch{raw=null;}const ids=list=>[...new Set((Array.isArray(list)?list:[]).filter(id=>typeof id==='string'&&id.length>0&&id.length<=200))].slice(0,400);return{pinned:ids(raw&&raw.pinned),archived:ids(raw&&raw.archived)};};
   try{
    let chat;try{const list=await invoke('chats.list',undefined,ctx);chat=Array.isArray(list)?list.find(item=>item&&item.id===chatId):undefined;}catch{chat=undefined;}
    if(!chat)return{ok:false};
    const live=[];for(const runId of runStates.keys()){try{const row=store.repo('runs').get(runId);if(row&&row.chatId===chatId)live.push(runId);}catch{/* unreadable row: not this chat's */}}
    if(action==='facts'){
     if(live.length||!chat.runId||chat.readOnly)return{ok:true,recorded:false};
     let plan=null;try{plan=await invoke('replay.get',{runId:chat.runId},ctx);}catch{plan=null;}
     return{ok:true,recorded:Boolean(plan&&Array.isArray(plan.frames)&&plan.frames.length>0)};
    }
    if(action==='rename'){
     const title=typeof r.title==='string'?r.title.replace(/\s+/g,' ').trim().slice(0,120):'';
     if(!title)return{ok:false};
     await invoke('chats.rename',{chatId,title},ctx);tell({type:'chats-changed'});return{ok:true};
    }
    if(action==='delete'){
     if(live.length)return{ok:false};
     await invoke('chats.delete',{chatId},ctx);
     const marks=await marksOf();
     if(marks.pinned.includes(chatId)||marks.archived.includes(chatId))try{await invoke('settings.set',{key:'chats.marks',value:{pinned:marks.pinned.filter(id=>id!==chatId),archived:marks.archived.filter(id=>id!==chatId)}},{via:'chrome'});}catch{/* the mark of a gone chat is harmless */}
     tell({type:'chats-changed',deleted:[chatId]});return{ok:true};
    }
    if(action==='pin'){
     if(live.length)return{ok:false};
     const marks=await marksOf(),on=typeof r.pinned==='boolean'?r.pinned:!marks.pinned.includes(chatId);
     const pinned=on?[...marks.pinned.filter(id=>id!==chatId),chatId].slice(-400):marks.pinned.filter(id=>id!==chatId);
     await invoke('settings.set',{key:'chats.marks',value:{pinned,archived:marks.archived}},{via:'chrome'});tell({type:'chats-changed'});return{ok:true};
    }
    if(action==='stop'){for(const runId of live)await invoke('stop',{runId});return{ok:true};}
    if(action==='openTab')return{ok:typeof h.openTab==='function'?Boolean(h.openTab(chatId)):false};
    if(action==='replay')return{ok:chat.runId&&typeof h.watch==='function'?Boolean(await h.watch(chatId,chat.runId)):false};
    if(action==='fork'){
     if(chat.readOnly)return{ok:false};
     const made=await invoke('chats.fork',{chatId},ctx),id=made&&typeof made.chatId==='string'?made.chatId:'';
     if(!id||!/^[A-Za-z0-9_-]{1,120}$/.test(id))return{ok:false};
     tell({type:'chats-changed'});if(typeof h.openTab==='function')h.openTab(id);return{ok:true,chatId:id};
    }
   }catch(error){log('chat action failed',action,error&&error.message);}
   return{ok:false};
  },
  panels:()=>[...panels],
  addWindow(adapter){
   const removeHost=host.addWindow(adapter);
   let detachProfiles=null;
   try{if(services.profileHost&&typeof services.profileHost.attach==='function')detachProfiles=services.profileHost.attach(adapter);}catch(error){log('profile host attach failed',error&&error.message);}
   return()=>{try{if(typeof detachProfiles==='function')detachProfiles();}catch{/* gone */}removeHost();};
  },
  placePicker(opts){try{if(elementPicker)elementPicker.place();}catch{/* no picker */}try{host.placeGlow(opts);}catch{/* no glow */}}, // opts.covered: a browser popup is over the page area (the glow hides) // the layout pass (panel.place): the picker and the glow follow the page
  /** Protocol, permission and navigation policy for the panel's own session. */
  configurePanelSession(session){
   agentProtocol.register(session,{panelRoot:paths.panelRoot,fallbackRoot:path.join(__dirname,'panel-fallback'),framesRoot:()=>store.paths.framesDir,decryptFrame:(bytes,ref)=>decryptFrameFor(bytes,ref)});
   session.setPermissionRequestHandler((_contents,permission,done)=>done(permission==='clipboard-sanitized-write'));
   session.setPermissionCheckHandler((_contents,permission)=>permission==='clipboard-sanitized-write');
   session.on('will-download',event=>event.preventDefault());
   try{session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*','ftp://*/*']},(_details,callback)=>callback({cancel:true}));}catch{/* a session without webRequest */}
  },
  dispose(){return lifecycle.stop(agent,async()=>{
   /* a turned-off agent leaves nothing behind for the next start: the crash reporter's app/process listeners, the person-tab watcher (it held this agent's host and runs), the AI-name listener, the quit checkpoint */
   try{if(typeof offReporter==='function')offReporter();}catch{/* gone */}
   try{if(personTabs)personTabs.stop();}catch{/* gone */}
   try{if(typeof offSayAi==='function')offSayAi();}catch{/* gone */}
   try{app.removeListener('will-quit',checkpointAtQuit);}catch{/* gone */}
   try{await dispose();}catch(error){log('dispose failed',error&&error.message);}
   try{if(cloudAuth)cloudAuth.dispose();}catch{/* already disposed by the core */}
   try{browserPrompts.dispose();}catch{/* gone */}
   try{host.dispose();}catch{/* gone */}
   try{if(networkRecovery)networkRecovery.dispose();}catch{/* gone */}
   try{if(trial)trial.dispose();}catch{/* gone */}
   try{if(keepAlive)keepAlive.dispose();}catch{/* gone */}
   try{if(frontTimer){clearInterval(frontTimer);frontTimer=null;}}catch{/* gone */}
   try{notifier.dispose();}catch{/* gone */}
   try{bridge.dispose();}catch{/* gone */}
   /* SEC-REAL-2: the side services close with the core (the phone listener stayed bound to the LAN address after a shut-down; the profile host kept other profiles' tabs) */
   try{if(phoneRestored)await phoneRestored;}catch{/* logged by restore */} // a listener being turned back on must not finish after its dispose
   try{if(services.phoneServer&&typeof services.phoneServer.dispose==='function')await services.phoneServer.dispose();}catch(error){log('phone server dispose failed',error&&error.message);}
   try{if(services.profileHost&&typeof services.profileHost.dispose==='function')await services.profileHost.dispose();}catch(error){log('profile host dispose failed',error&&error.message);}
   try{store.close();}catch{/* gone */}
   /* QA only: the event ring outlives the hook, so a harness that polls every 100 ms still reads what a stop (the kill switch, an organisation policy) emitted just before this teardown */
   if(env.ACIRA_AGENT_TEST==='1'&&globalThis.__aciraAgentTest&&globalThis.__aciraAgentTest.owner===agent)globalThis.__aciraAgentTestLast={events:testEvents,chunks:testChunks};
   if(globalThis.__aciraAgentTest&&globalThis.__aciraAgentTest.owner===agent)delete globalThis.__aciraAgentTest;
  });},
 };

 if(env.ACIRA_AGENT_TEST==='1'){
  // Q's harness: app.evaluate(() => globalThis.__aciraAgentTest.invoke('send', {...})). Same routing as the panel's IPC, minus the sender check.
  globalThis.__aciraAgentTest={
   owner:agent,
   keepAlive,
   ...testPickHooks,
   invoke:(name,payload)=>bridge.call(name,payload),
   events:testEvents,chunks:testChunks,
   host,store,waits,notifications:testNotifications,readFrame:deps.readFrame,
   panels:()=>[...panels],
   clear(){testEvents.length=0;testChunks.length=0;},
   async waitFor(predicate,timeoutMs=15000){
    const deadline=Date.now()+timeoutMs;
    for(;;){const hit=testEvents.find(predicate);if(hit)return hit;if(Date.now()>deadline)throw new Error('waitFor timed out');await new Promise(r=>setTimeout(r,25));}
   },
  };
 }

 const checkpointAtQuit=()=>{try{store.checkpoint();}catch{/* closed */}};
 app.once('will-quit',checkpointAtQuit);
 log('started',JSON.stringify({store:store.version,core:Boolean(core),echo,test:env.ACIRA_AGENT_TEST==='1'}));
 return agent;
}

const lifecycle=createAgentLifecycle(start);
/** Starts the agent once per process. Concurrent callers share one start; a failed start can be retried; an agent being shut down is waited for first (agent-lifecycle.cjs). */
function ensureAgent(electron,options){return lifecycle.ensure(electron,options);}

/** The running agent, or null when it has not started or is being shut down (no start is triggered). */
const peek=()=>lifecycle.peek();

/** A browser profile was removed (desktop/removed-profiles.cjs): the running agent erases it, or, while none runs, its store alone (profile-erase.cjs); a start asked for meanwhile waits. True: nothing is left. */
const eraseProfile=(electron,profileId)=>lifecycle.between(agent=>agent?agent.eraseProfile(profileId):require('./profile-erase.cjs').eraseProfile({electron,profileId,log:message=>log(message)}));

module.exports={ensureAgent,peek,eraseProfile,createEchoRuntime,loadSideServices,runtimeInvoker,CORE,openSettingsTarget:openPasswordSettings,SETTINGS_PAGE_IDS};
