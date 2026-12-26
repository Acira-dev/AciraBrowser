'use strict';
// Bundled only into the original Acira browser chrome preload, never websites.
const {contextBridge,ipcRenderer}=require('electron');
// Agent v2 toolbar badge: main pushes {running, awaiting, liveTotal, side, panelInset, tabs} on 'acira:agentic-state' (desktop/agent/notify.cjs via createPanel's chromeState).
/* R101 UI-1: does Acira's agent exist in this browser (desktop/agent/agent-switch.cjs)? Asked once while the page loads (a file read in main, no agent start), then kept by every state push; src/features/settings/agentSwitch.ts is the renderer's reader. */
let agentOn=false;try{agentOn=ipcRenderer.sendSync('acira:agent-switch-get')===true;}catch{}
/* FIX-3: the browser's own first-run card ("Make it yours": .fr-yours-host, a child of .app) lives in this page UNDER the agent's native view. While it is open main is told (the agent view yields, see
   desktop/agent/panel.cjs): a childList watch on .app only (never the whole tree), started once .app exists. With the agent off there is no view to move, so nothing watches; the first state that says "on" starts it. */
let cardWatched=false;
const watchCard=()=>{
 if(cardWatched)return;cardWatched=true;
 let open=false,watching=null;
 const sync=app=>{const now=Boolean(app&&app.querySelector(':scope > .fr-yours-host'));if(now===open)return;open=now;try{ipcRenderer.send('acira:agentic-chrome-card',open);}catch{}};
 const watch=()=>{const app=document.querySelector('.app');if(!app)return false;if(watching===app)return true;watching=app;try{new MutationObserver(()=>sync(app)).observe(app,{childList:true});}catch{return false;}sync(app);return true;};
 const boot=()=>{if(watch())return;try{const root=new MutationObserver(()=>{if(watch())root.disconnect();});root.observe(document.documentElement,{childList:true,subtree:true});}catch{/* no document yet */}};
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
};
if(agentOn)watchCard();
let lastState={enabled:agentOn,running:0,awaiting:0,liveTotal:0,side:false,panelInset:0};
/* 96 §4.7: the agent's presence per tab (tab strip, address field): tab id -> {s: working|checking|needs|control|done, c: chat id}; plain, short, at most 48. */
const agentTabs=raw=>{if(!raw||typeof raw!=='object')return null;const out={};let n=0;for(const [id,v] of Object.entries(raw)){if(n>=48)break;if(typeof id!=='string'||!/^[\w:.-]{1,100}$/.test(id)||!v||!['working','checking','needs','control','done'].includes(v.s))continue;out[id]={s:v.s,...(typeof v.c==='string'&&/^[\w:.-]{1,200}$/.test(v.c)?{c:v.c}:{})};n++;}return out;};
/* 99 B6: the Acira-opened pages of this window (tab ids, at most 48) and the id of the tab group that holds them (or null): the tab menu's "Keep as tab" and the group chip menu's "Close Acira's pages" read them. */
const agentId=value=>typeof value==='string'&&/^[\w:.-]{1,100}$/.test(value);
const agentPages=raw=>Array.isArray(raw)?raw.filter(agentId).slice(0,48):[];
/* 99 B8: the Settings > Acira > Behaviour rows (desktop/agent/behaviour.cjs snapshot): key -> boolean | short string | small number; only the row keys, at most 64. The chrome reads them through src/features/settings/behaviour.ts. */
const agentBehaviour=raw=>{if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;const out={};let n=0;for(const [key,v] of Object.entries(raw)){if(n>=64)break;if(!/^(behaviour\.[A-Za-z0-9]{1,40}|skipRuleReviewWhenCovered|defaultPosture)$/.test(key))continue;if(typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v))||(typeof v==='string'&&v.length<=40)){out[key]=v;n++;}}return n?out:null;};
const stateListeners=new Set();
ipcRenderer.on('acira:agentic-state',(_event,state)=>{
 if(!state||typeof state!=='object')return;
 /* panelInset: px the docked agent panel covers on the right, so the New Tab page can leave room for it */
 const inset=Number(state.panelInset);
 /* liveTotal: runs + waits in every window ("Stop all tasks" shows from 2); side: the side panel is shown for the ACTIVE tab (the toolbar button's pressed state) */
 const total=Number(state.liveTotal);
 agentOn=state.enabled!==false;
 if(agentOn)watchCard();
 lastState={enabled:agentOn,running:Number(state.running)||0,awaiting:Number(state.awaiting)||0,liveTotal:Number.isFinite(total)&&total>0?Math.min(Math.round(total),999):0,side:state.side===true,panelInset:Number.isFinite(inset)&&inset>0?Math.min(Math.round(inset),2000):0,...(Number(state.needsSetupAt)>0?{needsSetupAt:Number(state.needsSetupAt)}:{}),...(typeof state.noModel==='boolean'?{noModel:state.noModel}:{}),...(!agentOn&&(state.policyMissing==='missing'||state.policyMissing==='missing_strict')?{policyMissing:state.policyMissing}:{}),...(Number(state.aiRev)>0?{aiRev:Math.min(Math.floor(Number(state.aiRev)),1e6)}:{}),...(agentTabs(state.tabs)?{tabs:agentTabs(state.tabs)}:{}),...(agentBehaviour(state.behaviour)?{behaviour:agentBehaviour(state.behaviour)}:{}),...(Array.isArray(state.agentPages)?{agentPages:agentPages(state.agentPages)}:{}),...(state.agentGroup===null||agentId(state.agentGroup)?{agentGroup:state.agentGroup}:{}),...(Array.isArray(state.agentGroups)?{agentGroups:state.agentGroups.filter(agentId).slice(0,24)}:{}),...(Array.isArray(state.forkTabs)?{forkTabs:state.forkTabs.filter(agentId).slice(0,24)}:{})};
 for(const listener of stateListeners){try{listener({...lastState});}catch{}}
});
contextBridge.exposeInMainWorld('aciraAgentic',Object.freeze({
 /* PRIV1: main refuses the toggle in a private / Tor window (the agent is off there on purpose); the refusal is told to main (no data, no payload) so the window can answer the press in the browser's own toast (panel.cjs onRefused). The page still gets the rejection, as before. */
 toggle:()=>ipcRenderer.invoke('acira:agentic-toggle').catch(error=>{try{ipcRenderer.send('acira:agentic-refused');}catch{/* the page is going away */}throw error;}),
 /* The pointer rested on the chat's button: main may make the chat's view ready ahead of the press (panel.cjs warm). No data, no payload; a refusal (a private or Tor window, the agent off, first-run setup, nobody who uses the chat) is silent and answers false. */
 warm:()=>ipcRenderer.invoke('acira:agentic-warm').catch(()=>false),
 openChat:request=>ipcRenderer.invoke('acira:agentic-compose',request),
 selectTarget:request=>ipcRenderer.invoke('acira:target-select',request),
 /* ST-1: the toolbar Stop: stops every task of this window (main checks the sender, the panel stays closed). */
 stopAll:()=>ipcRenderer.invoke('acira:agentic-stop'),
 /* 98 D5: "Stop this task" / "Stop Acira on this tab": stops the ONE run that holds this tab (every worker of it); nothing happens for a tab no run holds. Main checks the sender. */
 stopTab:tabId=>ipcRenderer.invoke('acira:agentic-stop-tab',tabId),
 /* Presence menu: "Take over" / "Hand back to Acira" for the run that holds this tab, through the same core paths as the pill and the in-page bar ({ok:true, done:false} for a tab no run holds). Main checks the sender. */
 takeOver:tabId=>ipcRenderer.invoke('acira:agentic-takeover',tabId),
 handBack:tabId=>ipcRenderer.invoke('acira:agentic-handback',tabId),
 /* 99 B6: Acira's pages menu rows: {action:'keep', tabId} ("Keep as tab") | {action:'closeAll'} ("Close Acira's pages"). Main checks the sender; the panel checks the request. */
 pages:request=>ipcRenderer.invoke('acira:agentic-pages',request),
 /* 98 D16: the chrome's effective look (the appearance keys + systemAccent, frameTint, windowFinish) for the agent view; main whitelists and validates it. */
 look:settings=>ipcRenderer.invoke('acira:agentic-look',settings),
 /* DI-3: the New Tab's Continue strip (titles and states only) and opening one of its chats in the panel. Main checks the sender. */
 continueStrip:()=>ipcRenderer.invoke('acira:agentic-continue'),
 showChat:chatId=>ipcRenderer.invoke('acira:agentic-show',chatId),
 /* R101 W8: what a chat row's menu does (rename, delete, fork, pin, stop, open in a new tab, watch the replay, and whether a replay exists). Main checks the sender and the request. */
 chat:request=>ipcRenderer.invoke('acira:agentic-chat',request).catch(error=>{try{if(request&&request.action==='newChat')ipcRenderer.send('acira:agentic-refused');}catch{/* the page is going away */}throw error;}), /* PRIV1: the Chats entry's "New chat" in a private / Tor window is refused the same way: only that one action says so (the menu's reading calls stay silent) */
 /* First-run setup (agent-first): connect the AI, recording choice and starter tasks. Main checks the sender and the request. */
 setup:request=>ipcRenderer.invoke('acira:agentic-setup',request),
 /* 96 §4.9: Settings > Acira. Where the open Acira section's rows go ({section, rect} in this page's CSS px) or null; the agent view is placed there. Main checks the sender. */
 settingsSlot:request=>ipcRenderer.invoke('acira:agentic-settings',request),
 /* R101 UI-1: Settings > Acira "Acira's agent" row and first-run setup's fork: {enabled:boolean}. Main checks the sender and the request (desktop/agent/panel.cjs setSwitch). */
 agentSwitch:request=>ipcRenderer.invoke('acira:agent-switch-set',request),
 state:()=>({...lastState}),
 onState:listener=>{if(typeof listener!=='function')return()=>{};stateListeners.add(listener);return()=>stateListeners.delete(listener);},
}));
