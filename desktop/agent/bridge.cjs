'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// IPC bridge between the agent panel (renderer) and the agent core (main). Every `acira-agent:<name>` invoke channel is handled here and
// only here. A call is refused unless it comes from the main frame of a registered panel WebContents AND that frame is on acira-agent://panel/.
// The renderer holds no keys and no authority: it sends intents, main decides.
const {PREFIX,CORE,EXTRA_CORE,SHELL,PUSH}=require('./channels.cjs');

const PANEL_URL='acira-agent://panel/';
// SEC-REAL-1 r4 ("Lies in the Loop", synthetic clicks on approval UI): a YES (allow an action, start a task card, let a held request through,
// grant an account) counts only right after a REAL input event the browser delivered to that panel (mouse, key, touch: webContents
// 'input-event', seen in main). A script inside the panel calling element.click() or the IPC directly produces no such event. A no is never held back.
const TRUSTED_INPUT_MS=4000;
const INPUT_TYPES=new Set(['mouseDown','mouseUp','keyDown','rawKeyDown','keyUp','char','touchStart','touchEnd','gestureTap']);
const ALLOWING=new Set(['allow_once','allow_task','always_site','edit','repeat_once']);
const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const only=(p,allowed)=>Object.keys(p).every(k=>allowed(k,p[k]));
/** A value that switches something off, empties it or clears it: never held back. */
const clearing=v=>v===false||v===null||v===undefined||v===''||(Array.isArray(v)&&v.length===0)||(isObj(v)&&Object.keys(v).length===0);
// R101 S1 (audit 113 S4): the settings that decide what the agent may reach, keep or send. Setting one of them to something other than "off/empty" is a yes.
const SAFETY_SETTINGS=new Set(['skipRuleReviewWhenCovered','reviewedSites','approvalExpiryMinutes','agentBrowserData','mailCodes','mailLinks','vaultGrantDays','cardLimitPurchase','cardLimitDay','cardLimitCurrency','cardOneMerchant','documentsFolder','documentsFolders','defaultPosture','searchProvider','searchApiKey','investigatorAdversarial','modelChain','recordingEnabled','sensitivePacksRelaxed']);
/** A call that needs longer than TRUSTED_INPUT_MS between the click and the call: providers.save follows a connection test (a model that loads, a slow network). */
const TRUSTED_WINDOW_MS={'providers.save':45000};
/**
 * Channels whose answer is a YES that creates or loosens saved state, starts a program, opens a way in or sends something out. A script in the panel
 * cannot press the button, so each one needs a real input event just before it, like an Allow does. A no, a removal, a disable and a read never do:
 * each channel lists what it holds back, and an unknown shape of a gated channel is held back too.
 */
function needsTrustedInput(name,payload){
 const p=isObj(payload)?payload:{};
 switch(name){
  case 'approval.answer':return ALLOWING.has(String(payload&&payload.choice||''));
  case 'card.apply':case 'quarantine.allowOnce':return true;
  // ACCT-ID3 H1: "Use another account" (and every other Sign out) is a real press, not a script's call
  case 'account.signOut':return true;
  // R101 land4: saving a rule from a quarantine case lets later cases like it through; the preview (save:false) only reads.
  case 'quarantine.makeRule':return p.save===true;
  // R101 land2 (W-RULES x SEC-1): the Rules sheet's Save and every other way to LOOSEN a rule is a yes too: a script in the panel cannot lift a Block or allow a site. Removing a rule can lift a Block, so a delete counts; a rule that blocks or asks does not.
  case 'plan.apply':case 'rules.delete':return true;
  case 'rules.upsert':return Boolean(payload&&payload.decision==='allow');
  case 'rules.revert':return true; // brings back an older revision or a deleted rule: it can lift a Block
  case 'grants.answer':return Boolean(payload&&(payload.allow===true||payload.choice==='allow'||payload.decision==='allow'));
  // Connectors: "Allow and start" runs a local program as the person (confirmCommandLine); adding one opens a way for a server's tools and text into every run.
  case 'connectors.add':return true;
  // R101 MARKET: Browse all. Adding a server from the directory or an address is the same yes as adding one by hand; turning ON programs on this computer is a yes too (turning them off is not).
  case 'connectors.directory.add':return true;
  case 'connectors.directory.settings':return p.localServers===true;
  case 'connectors.toggle':return !only(p,(k,v)=>k==='id'||(k==='enabled'&&v===false)||(k==='trustReads'&&v===false)||(k==='oauth'&&(v==='cancel'||v==='disconnect')));
  // Outside agents (Acira as an MCP server): opening the port, pairing (a token), writing another app's config or skill file, approving a lease.
  case 'mcp.toggle':return p.enabled!==false;
  case 'mcp.pair':return true;
  case 'mcp.connect':return !['plan','disconnect','skill_plan','skill_remove'].includes(p.step);
  case 'mcp.leaseAnswer':return p.approve!==false;
  // The phone: enabling it, showing the pairing code (the secret) and the relay.
  case 'phone.pair':return p.action!=='disable'&&p.action!=='relay_disable';
  // Models and hosted coding agents: an endpoint and a key, an adopted key, a coding agent chosen or set up (it starts as a program).
  case 'providers.save':case 'providers.useEnvKey':case 'acp.setup':return true;
  case 'acp.select':return p.id!==''&&p.id!==null&&p.id!==undefined;
  // What the agent remembers, schedules and can do again.
  case 'memory.answer':return p.save===true;
  case 'memory.update':return typeof p.add==='string'||typeof p.text==='string'||p.pinned===true||(isObj(p.tidy)&&p.tidy.action==='apply');
  // RULED 25 Dec 2026 (review round, finding 3): Run now, Run with me and Run now on a missed task start a run that counts as "the person is present" (it may ask them): only their own press may say so
  case 'schedules.upsert':return Boolean(p.runNow)||(isObj(p.schedule)&&p.schedule.enabled!==false);
  case 'schedules.answer':return p.action==='run_now'||(p.kind==='proposal'&&p.save===true);
  case 'skills.save':{
   if(isObj(p.import))return !['review','discard','pack_fetch','pack_review'].includes(p.import.action);
   if(isObj(p.teach))return p.teach.action==='save';
   return true;
  }
  // B15 (security review CC-2): a chat's own choice is kept with the chat; every posture looser than Read only is a real press too (the mode sheet, a model or level pick, a fork), like the default for new chats above
  case 'chats.setCare':return p.posture!=='read_only';
  case 'settings.set':return SAFETY_SETTINGS.has(String(p.key))&&!clearing(p.value);
  // Bringing in another browser's or manager's data, extensions and chats.
  case 'import.run':return true;
  case 'import.hub':return ['run','extensions.install','safari.run','ai.run'].includes(p.action);
  case 'import.csv':return p.step==='apply';
  case 'vault.bridges':return p.action==='connect'||p.action==='copy';
  // Tool platforms, accounts, chat channels (a remote person who can start tasks) and sending a run's result out.
  case 'integrations.platform':return !['disconnect','klavisStatus','klavisRemove','openLink','pipedreamApps','pipedreamStatus','pipedreamRemove'].includes(p.action);
  case 'integrations.account':return p.action==='connect'||(p.action==='trust'&&p.trust===true);
  case 'integrations.channel':return p.action==='connect'||p.action==='pair'||p.action==='activate'||(p.action==='options'&&p.screenshots===true);
  case 'integrations.share':return p.action!=='targets';
  default:return false;
 }
}
const MAX_STRING=8e6;

/** Shorten and de-stack an error so nothing but a plain message reaches the renderer. */
function plainError(error){
 const text=String(error&&error.message||error||'Request failed').replace(/\s+/g,' ').trim().slice(0,500);
 const out=new Error(text||'Request failed');if(error&&typeof error.code==='string')out.code=error.code;return out;
}

/**
 * createBridge({ipcMain, panels, invoke, shell, onError})
 *  panels():           the live panel WebContents (array). A sender must be one of them.
 *  invoke(name,p,ctx): the agent core (async). ctx = {sender, via:'panel'|'test'}.
 *  shell:              {'shell.info'(payload,sender)...}: channels answered by panel.cjs.
 */
function createBridge({ipcMain,panels,invoke,shell={},onError=()=>{}}){
 const lastInput=new WeakMap();
 const watchInput=sender=>{
  if(!sender||lastInput.has(sender))return;
  lastInput.set(sender,0);
  try{sender.on('input-event',(_e,input)=>{if(input&&INPUT_TYPES.has(input.type))lastInput.set(sender,Date.now());});}catch{/* no input events: the gate stays closed for a yes */}
 };
 const trustedInput=(sender,name)=>Date.now()-(lastInput.get(sender)||0)<=(TRUSTED_WINDOW_MS[name]||TRUSTED_INPUT_MS);
 const registered=[];
 /** 14.10: senders that passed as a trusted panel at least once (a WeakSet: a closed panel's contents are not kept alive by it) */
 const wasPanel=new WeakSet();
 const senderOk=event=>{
  try{
   const sender=event&&event.sender,frame=event&&event.senderFrame;
   if(!sender||!frame||typeof frame.url!=='string')return false;
   if(!panels().includes(sender))return false;
   if(sender.isDestroyed&&sender.isDestroyed())return false;
   if(sender.mainFrame&&frame!==sender.mainFrame)return false;
   return frame.url.startsWith(PANEL_URL);
  }catch{return false;}
 };
 function checkPayload(payload){
  if(typeof payload==='string'&&payload.length>MAX_STRING)throw new Error('Request too large');
  if(typeof payload==='function'||typeof payload==='symbol')throw new Error('Invalid request');
 }
 function add(name,handler){
  const channel=PREFIX+name;
  ipcMain.handle(channel,async(event,payload)=>{
   if(!senderOk(event)){
    // 14.10: a panel that WAS trusted and has just left (its window closing, the panel unregistered while its last reads were on the way) gets nothing, quietly: each close logged up to eight
    // "Error occurred in handler" lines. A sender that was never a trusted panel is refused as before.
    if(event&&event.sender&&wasPanel.has(event.sender))return undefined;
    throw new Error('Trusted Acira panel required.');
   }
   wasPanel.add(event.sender);
   watchInput(event.sender);
   if(needsTrustedInput(name,payload)&&!trustedInput(event.sender,name))throw Object.assign(new Error('Press the button yourself to allow this.'),{code:'untrusted_input'});
   if(process.env.ACIRA_AGENT_TRACE==='1')console.log('[acira-agent] ipc',name);
   try{checkPayload(payload);return await handler(payload,event.sender,event);}
   catch(error){onError(name,error);throw plainError(error);}
  });
  registered.push(channel);
 }
 // A name that is both a core channel and a shell channel (tabs.activate) is answered by the shell: it must not be registered twice.
 for(const name of [...CORE,...EXTRA_CORE]){if(typeof shell[name]==='function')continue;add(name,(payload,sender)=>invoke(name,payload,{sender,via:'panel',senderIsPanel:true}));} // add() runs senderOk(event) first; the context is built here, never from the payload
 for(const name of SHELL){if(typeof shell[name]==='function')add(name,(payload,sender,event)=>shell[name](payload,sender,event));}
 /** `targets` (HI-2): only these panel contents (a run's events go to the panels of the profile that owns it); without it every panel gets the message. */
 function send(channel,payload,targets){
  const open=panels();
  for(const contents of (Array.isArray(targets)?targets.filter(t=>open.includes(t)):open)){try{if(!contents.isDestroyed())contents.send(channel,payload);}catch{/* a closing panel */}}
 }
 return{
  senderOk,
  /** Start watching a panel's real input as soon as it exists (before its first call). */
  watchInput,
  /** The same routing as an IPC call but without a sender: the ACIRA_AGENT_TEST hook and in-process callers only. */
  // ACCT-NT2: a caller in the main process (the hand-over from the New Tab box / address bar, start-task.cjs) may say which browser profile it acts for: the core then answers as that profile's account
  // (compose.ts ACCT3). Never from a renderer: this function is not an IPC handler. No profile = the signed-out answer, as before.
  call:(name,payload,profileId)=>{if(!CORE.includes(name)&&!EXTRA_CORE.includes(name))throw new Error('Unknown channel: '+name);checkPayload(payload);const pid=typeof profileId==='string'&&/^[A-Za-z0-9_.:-]{1,120}$/.test(profileId)?profileId:undefined;return invoke(name,payload,{sender:null,via:'test',...(pid?{profileId:pid}:{})});},
  pushChunk:(chunk,targets)=>send(PUSH.chunk,chunk,targets),
  pushEvent:(event,targets)=>send(PUSH.event,event,targets),
  /** Shell pushes ({type}) and their {kind} twin on the ui channel. */
  pushShell:(message,targets)=>send(PUSH.shell,message,targets), // targets (ACCT4): only these panels, e.g. the panels of one browser profile
  channels:()=>registered.slice(),
  dispose(){for(const channel of registered){try{ipcMain.removeHandler(channel);}catch{/* already gone */}}registered.length=0;},
 };
}

module.exports={createBridge,plainError,needsTrustedInput,TRUSTED_INPUT_MS,TRUSTED_WINDOW_MS,PANEL_URL};
