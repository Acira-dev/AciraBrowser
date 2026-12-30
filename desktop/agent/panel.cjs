'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The v2 agent panel: createPanel-compatible module (same members main.cjs uses with the legacy panel) that docks a sandboxed WebContentsView
// on the right of the page area and serves the React panel from acira-agent://panel/. main.cjs loads this file instead of
// apps/desktop/acira-integration/panel.cjs unless ACIRA_AGENT_STACK=legacy.
//   module.exports = {createPanel, scheme}
//   createPanel(opts) -> {toggle, stopAll, trim, place, openComposer, captureTarget, expand, contents, dispose, ...}
// opts: the legacy keys {window, secretUseOwner, appearance, pageBounds, suspended, context, navigate, relayout} plus
//   browser: {pages(), state(), dispatch(action), pageDebugger, capture(entry), restricted(), passwords(), database(), electron}
//   (and optionally agenticState(state) for the toolbar badge).
const path=require('node:path');
const electron=require('electron');
const {pageLiesUnder,glueBeside,panelBounds,panelOverlays,trimForPanel,sideWidth,slideRect,PANE_GAP}=require('./panel-policy.cjs');
const {ComposerIntents,request:composerRequest}=require('./composer-intents.cjs');
const agentMain=require('./agent-main.cjs');
const {createSelectionWatcher,SELECTION_SCRIPT}=require('./selection.cjs');
const {needsAgent,modelLooksMissing}=require('./wake.cjs');
const {normalizePick}=require('./element-picker.cjs');
const quickControl=require('./quick-ask-control.cjs');const appIcon=require('./app-icon.cjs');if(!electron.app.isPackaged&&process.platform==='darwin')electron.app.whenReady().then(()=>appIcon.applyDevIcon({app:electron.app,log})).catch(()=>{});/* ICON: a source checkout on a Mac runs in the unbranded Electron app, whose Dock icon is the atom: show Acira's own (the browser's app-icon.png). Never when packaged, never off macOS (app-icon.cjs) */
// R101 UI-1 (spec 105 G-12): does Acira's agent exist in this browser at all (agent-switch.cjs)? Off: nothing below starts it, opens its panel or answers its shortcut; a browser that never used the agent still pays nothing. A test stub without a real userData reads as always on.
const agentSwitch=(()=>{try{const sw=require('./agent-switch.cjs').sharedSwitch(electron.app.getPath('userData'));electron.ipcMain.on('acira:agent-switch-get',event=>{event.returnValue=sw.enabled();});return sw;}catch{return{enabled:()=>true,chosen:()=>false,set:()=>({enabled:true,changed:false}),onChange:()=>()=>{}};}})();
// W-SYNC3: the saved-password vault is locked for the agent's sake only. This is the FIRST listener of the switch (registered at load, before any panel exists): a flip ON locks the vault before anything else reacts; OFF returns the browser's password manager to upstream's. vault-agent-gate.cjs.
const vaultAgentGate=require('./vault-agent-gate.cjs');vaultAgentGate.attach(agentSwitch);
// The three starter tasks of first run (src/features/onboarding/steps.tsx STARTERS; the panel's starters.ts has the same ones): read-only, nothing to approve.
const SETUP_STARTERS=['Find the 3 best-reviewed noise-canceling headphones under $200 and compare price, battery life and reviews in a short list.','Summarize the top 5 stories on Hacker News in one line each, with a link for each.','Look up what to do on a rainy day in Lisbon and give me a 3-stop plan with opening hours.'];
const {startObjective,codingAgentReady}=require('./start-task.cjs');

const scheme={scheme:'acira-agent',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true}};
const PARTITION='persist:acira-agent-panel';
const PANEL_URL='acira-agent://panel/index.html';
const PANEL_PREFIX='acira-agent://panel/';
const created=new Set(); // every panel of this process, so a late agent start can register the windows that were created before it

const {log}=require('./agent-log.cjs');
// RES19: the passive per-tab document facts (how each tab's page was loaded; its connected address, redirect chain, HTTP authentication: booleans, in memory) are observed from now on, when the agent's code loads at app start,
// not from the first task: research from a page the person opened before asking (browser-host.cjs startPassiveObservers)
try{require('./browser-host.cjs').startPassiveObservers({electron,log});}catch(error){try{log('passive observers failed',error&&error.message);}catch{/* never blocks the panel */}}
let announced=false,wakeScheduled=false;

// Ask Acira: one global shortcut per process (quick-ask.cjs). Isolated test profiles (ACIRA_BROWSER_TEST_DATA) never claim a real OS-wide hotkey unless ACIRA_QUICK_ASK=on.
let quickAsk=null;
function ensureQuickAsk(){
 if(quickAsk||process.env.ACIRA_QUICK_ASK==='off'||(process.env.ACIRA_BROWSER_TEST_DATA&&process.env.ACIRA_QUICK_ASK!=='on'))return;
 try{
  quickAsk=require('./quick-ask.cjs').createQuickAsk({electron,log,env:process.env,
   pickTarget:()=>{
    if(!agentSwitch.enabled())return null;
    const list=[...created].map(p=>(typeof p.quickAskTarget==='function'?p.quickAskTarget():null)).filter(Boolean);
    return list.find(t=>{try{return t.window.isFocused();}catch{return false;}})||list.find(t=>{try{return t.window.isVisible();}catch{return false;}})||list[0]||null;
   },
   onSubmit:({text,target})=>(target&&target.panel?target.panel.quickAsk(text):Promise.reject(new Error('No browser window'))),
  });
  quickControl.bind(quickAsk); // registered (or not) when the agent attaches and the person's choice is known: Settings > Ask Acira shortcut
  electron.app.once('will-quit',()=>{try{quickAsk.unregister();}catch{/* quitting */}});
 }catch(error){log('the Ask Acira shortcut is unavailable:',error&&error.message);}
}

function attachAll(agent){
 for(const panel of created)panel.attach(agent);
}

/** Build 37: put `view`, a child of `parent`, on top of the parent's views, or directly under `under` (the floated interface), WITHOUT taking it out of the window. Electron reorders a view its parent already holds
 *  (addChildView on a child of the same parent: "it will be reordered"), and a view that stays in the window is never "hidden" for Chromium (measured in the real window, Electron 45: three such moves, no
 *  visibilitychange in the page; the index given is the place the view ends at). The place is still checked and asked for once more, in case an Electron counts the index with the view itself; only a parent
 *  that does not reorder at all has the view taken out and put back, as before. */
function raiseInWindow(parent,view,under){
 const placed=()=>{const k=parent.children,i=k.indexOf(view),o=under?k.indexOf(under):-1;return i>=0&&(o>=0?i===o-1:i===k.length-1);};
 for(let n=0;n<2&&!placed();n++){
  const k=parent.children,i=k.indexOf(view),o=under?k.indexOf(under):-1;
  if(o<0)parent.addChildView(view);
  else parent.addChildView(view,n===0&&i>=0&&i<o?o-1:o); // the place it ends at: from below the interface that is one less than where the interface is now
 }
 if(placed())return;
 parent.removeChildView(view);const o=under?parent.children.indexOf(under):-1;if(o>=0)parent.addChildView(view,o);else parent.addChildView(view);
}
function createPanel(opts){
 const {window,pageBounds,suspended:shellSuspended,context,navigate,relayout,appearance=()=>'light',browser=null,agenticState=null,covered=()=>false,toastRect=()=>null,panes=()=>[],floated=()=>false,interfaceView=()=>null,pageArrival=()=>null,pageGlide=()=>null}=opts;
 const adapter=browser?{...browser,window,...(typeof browser.passwords==='function'?{passwords:vaultAgentGate.guardPasswords(browser.passwords)}:{})}:null;
 /* A3-04: UNKNOWN until main has looked (the agent's database or the live check): the pages must not be told "a model is there" before that */ let modelMissing,lastCounts={running:0,awaiting:0},modelTimer=null;
 /* premium pass (words): bumped when what is connected changes, so the browser window reads the connected AI's name again (its own sentences and the glow name it) */
 let aiRev=0;
 // FIX-3: the browser's own first-run card ("Make it yours", .fr-yours-host) is drawn inside the chrome page, UNDER every native view: with a chat tab in front the agent view covered it (its Done button was unreachable and the
 // card showed through the chat page's transparent sides). While it is open the agent view yields, exactly as during first-run setup (suspended): nothing of the agent covers the card, and the page comes back when the
 // person presses Done. The chrome page reports the card through its preload (apps/desktop/acira-integration/chrome-preload.cjs: 'acira:agentic-chrome-card'); only this window's own chrome page counts.
 let chromeCard=false,lastClear=0;
 const suspended=()=>Boolean(shellSuspended())||chromeCard;
 const chromeCardSenders=new WeakSet();
 const onChromeCard=(event,open)=>{
  try{
   const win=window(),sender=event&&event.sender;
   if(!win||win.isDestroyed()||!sender||sender.isDestroyed())return;
   if(!win.contentView.children.some(item=>item&&item.webContents===sender)||/[?&]view=overlay/.test(String(sender.getURL())))return;
   if(!chromeCardSenders.has(sender)){chromeCardSenders.add(sender);sender.on('did-start-loading',()=>{if(chromeCard){chromeCard=false;if(!disposed)relayout();}});} // a reload of the chrome page takes the card with it
   const next=open===true;if(next===chromeCard)return;
   chromeCard=next;if(!disposed)relayout();
  }catch(error){log('chrome card flag failed:',error&&error.message);}
 };
 if(electron.ipcMain&&typeof electron.ipcMain.on==='function')electron.ipcMain.on('acira:agentic-chrome-card',onChromeCard);
 // PRIV1 (RULED 16 Dec 2026, REAL51): the agent is off in a private / Tor window ON PURPOSE (main.cjs refuses acira:agentic-toggle and Mod+Shift+Y there, browser-host.cjs never exposes such a window), but the toolbar
 // button is drawn from the global switch and a press went nowhere. It now answers at once, in the browser's own toast, in THAT window only: one sentence. Nothing of the window reaches the agent, the store or the log:
 // the chrome page sends a bare "refused" (no payload is read) and the answer is decided from this window's own facts (restricted, and its tab's profile is private / Tor).
 let privateToastAt=0,privateKeys=null;
 const privateWindow=()=>{
  try{
   if(!adapter||!adapter.restricted())return false;
   const s=adapter.state(),tab=(s.tabs||[]).find(t=>t.id===s.activeTabId),profile=tab&&(s.browserProfiles||[]).find(p=>p.id===tab.browserProfileId);
   return Boolean(profile&&(profile.private||profile.tor));
  }catch{return false;}
 };
 const answerPrivate=()=>{
  try{
   if(disposed||!adapter||!privateWindow())return false;
   const t=Date.now();if(t-privateToastAt<1500)return true; // one answer per press, not one per auto-repeat
   privateToastAt=t;
   adapter.dispatch({type:'toast',text:require('../tm.cjs').tm('agent.privateWindow.off'),i18n:{id:'agent.privateWindow.off'},tone:'info'});
   return true;
  }catch{return false;}
 };
 const onRefused=event=>{
  try{
   const win=window(),sender=event&&event.sender;
   if(!win||win.isDestroyed()||!sender||sender.isDestroyed())return;
   if(!win.contentView.children.some(item=>item&&item.webContents===sender)||/[?&]view=overlay/.test(String(sender.getURL())))return;
   answerPrivate();
  }catch{/* a courtesy, never a failure */}
 };
 if(electron.ipcMain&&typeof electron.ipcMain.on==='function')electron.ipcMain.on('acira:agentic-refused',onRefused);
 // the shortcut (Mod+Shift+Y, or the person's own binding of it): main.cjs does nothing in a private / Tor window; a separate, non-deciding listener on this window's interface view answers it. Only a private / Tor window gets one.
 const hookPrivateKeys=()=>{
  if(privateKeys||disposed)return true;
  let ui=null;try{ui=interfaceView();}catch{ui=null;}
  const wc=ui&&ui.webContents;
  if(!wc||typeof wc.on!=='function'||(typeof wc.isDestroyed==='function'&&wc.isDestroyed()))return false;
  let known=false;try{known=((adapter&&adapter.state().tabs)||[]).length>0;}catch{known=false;}
  if(!known)return false;
  if(!privateWindow()){privateKeys={};return true;} // an ordinary window: nothing to hook
  const {resolveShortcut}=require('../shortcuts.cjs');
  const onKey=(_event,input)=>{try{if(!input||input.type!=='keyDown'||input.isAutoRepeat||!(input.control||input.meta))return;const command=resolveShortcut(input);if(command&&command.action==='agent-panel')answerPrivate();}catch{/* never a failure */}};
  wc.on('before-input-event',onKey);privateKeys={wc,onKey};return true;
 };
 let viewUsed=false,warmTimer=null; // the view that exists was asked for by a door other than a resting pointer, or was on screen; the time an unused one has left (warm)
 let lastProfile=null,inset=0,view=null,disposed=false,opening=null,agent=null,removeWindow=null,unregister=null,lastAppearance='',lastContext='',lastShown=null,selection='',selectionTab=null;
 {let tries=0;const again=()=>{try{if(hookPrivateKeys()||disposed||++tries>40)return;}catch{return;}const t=setTimeout(again,500);if(t&&t.unref)t.unref();};again();} // PRIV1: once the window's tabs are known (the chrome view may come a moment later)
 // UX calibration (98 §A): the side panel belongs to a TAB, never to the window. sideTabs: tab id -> the chat it shows (null = a fresh one). It is visible only while the
 // ACTIVE tab is in the map; switching tabs only hides it, a closed tab drops its entry (place()), × / the toolbar on that tab removes it. Nothing else adds an entry.
 const sideTabs=new Map();
 // R101 R1-BASICS (real Codex: closing the side panel mid-run and opening it again showed an empty conversation and no sign of the running task): the chat a tab's side panel showed when it was closed (x / the toolbar).
 // Opening the panel on that tab again brings that chat back while it still has a run going; with nothing running it is the fresh conversation about the page it always was.
 const closedSide=new Map();
 /** The tab whose side-panel chat the view was last told to show (its show() ran past its staleness check); undefined until the first. */
 let sideShownFor;
 /** Until then, the view reloaded after its page crashed and has not shown the Acira tab's chat again yet. */
 let reloadingUntil=0;
 let lastSideTab=null,lastSide=false,groundColor=null,pendingTarget=null,pushedLook={},autoOpenBusy=false;
 const intents=new ComposerIntents();
 // Audit 99 HND-1 (B2): the New Tabs that became the chat page at Enter, before the run exists. The browser paints their first frames itself (src/features/newtab/boxGlide.ts); the agent view must not show an empty chat
 // there, so chatTabNow() skips them until openComposer has the chat drawn (it always releases them: success, failure, and a time limit).
 const handoff=new Set();
 // Chats whose tab was named after their first message at Enter (CHR-3): the panel's placeholder title 'New chat' (it reports that until its chat list has loaded) never renames them back.
 const named=new Set();
 // Native agent design (.scratch/council/96-native-agent-design.md §2.1): an acira://chat tab IS the chat page. While one is the active tab this view fills
 // the page area with a transparent background (the browser paints its one ground under it, PageGround: src/features/newtab/AgentChatGround.tsx) and shows that
 // tab's chat ('page' surface); beside any other tab it is the side panel ('side' surface, only while open). chatTabs: chat page tab id -> chat id.
 const chatTabs=new Map();
 // Problem 2 (17 Dec): chat page tabs whose chat was deleted (chatsDeleted). The next time one is shown the view starts a fresh chat there, instead of keeping whichever chat it showed last.
 const freshPages=new Set();
 let surface='side',pageTab=null,surfaceKey='',splitShown=false,arrival='';
 const CHAT_PAGE=/^acira:\/\/chat(?:[/?#]|$)/i;

 const tone=()=>appearance()==='dark'?'dark':'light';
 // DI-1 (80-design-system.md §15.4): the browser's appearance *settings*, so the panel runs the browser's own themeTokens() and follows the finish, accent,
 // glass, contrast and motion exactly like the chrome (agent-panel/src/ui/tokens.ts). Only these appearance fields leave main; nothing else of the settings.
 const LOOK_KEYS=['colorPreset','accentColor','browserTint','glassOpacity','surfaceColor','sidebarColor','toolbarColor','tabColor','interfaceScale','reducedTransparency','reducedMotion','animationSpeed','language','frameMaterial','frameGradient','frameAngle','sidebarSide','template','colourSource'];
 // UX calibration (98 D16): the chrome pushes its EFFECTIVE look through aciraAgentic.look(): the same keys plus systemAccent / frameTint (#rrggbb) and windowFinish (private | tor),
 // which main cannot derive from the stored settings. What it pushed wins over what main reads; nothing else of the settings leaves main.
 const HEX6=/^#[0-9a-f]{6}$/i;
 const look=()=>{try{const s=browser&&typeof browser.state==='function'?browser.state()?.settings||{}:{},out={};for(const k of LOOK_KEYS)if(s[k]!==undefined&&s[k]!==null)out[k]=s[k];try{if(require('electron').nativeTheme.shouldUseHighContrastColors)out.highContrast=true;}catch{}return{...out,...pushedLook};}catch{return{...pushedLook};}};
 const cleanLook=input=>{
  const out={};if(!input||typeof input!=='object')return out;
  for(const k of LOOK_KEYS){const v=input[k];if(typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v))||(typeof v==='string'&&v.length<=64)||(k==='frameGradient'&&Array.isArray(v)&&v.length<=4&&v.every(c=>typeof c==='string'&&HEX6.test(c))))out[k]=v;}
  for(const k of ['systemAccent','frameTint'])if(typeof input[k]==='string'&&HEX6.test(input[k]))out[k]=input[k].toLowerCase();
  if(input.windowFinish==='private'||input.windowFinish==='tor')out.windowFinish=input.windowFinish;
  // the theme's frame light for the panel's own ground (src/ui/agentRoom.ts frameLightLine; 10 Dec it replaced the room and window pictures): one short line of numbers and colours, nothing else
  if(typeof input.light==='string'&&input.light.length<=300&&/^[a-z0-9.,;]+$/.test(input.light))out.light=input.light;
  return out;
 };
 const b8Row=key=>{try{return require('./behaviour.cjs').read(agent&&agent.store&&agent.store.settings,key);}catch{return undefined;}}; // Settings > Acira > Behaviour (99 SET-1, B8): read at the moment of the decision, so a flipped row needs no restart
 let lastWebTab=null; // 99 RUL-1: the last ordinary page tab the person was on (Settings > Rules "Pick an element" runs there)
 const safeContext=()=>{try{const c=context();if(c&&typeof c.tabId==='string'&&c.tabId&&/^https?:/i.test(String(c.url||'')))lastWebTab=c.tabId;return c;}catch{return{url:'about:blank',title:'',tabId:null};}};
 const live=()=>Boolean(view)&&!disposed&&!view.webContents.isDestroyed();
 const raw=(channel,message)=>{if(live())view.webContents.send(channel,message);};
 // The context the panel shows: the active tab plus the text selected on it (plain text, capped, never from a private/Tor/secured tab or a password field: selection.cjs).
 const contextNow=()=>({...safeContext(),selection});
 /** The active tab when it is a chat page (acira://chat), else null. */
 const chatTabNow=()=>{const ctx=safeContext();return ctx&&typeof ctx.tabId==='string'&&CHAT_PAGE.test(String(ctx.url||''))&&!handoff.has(ctx.tabId)?ctx.tabId:null;};
 /** Audit 99 LAY-6: beside the page's 6 px frame the side panel keeps the same frame at the window's right and bottom edges (trim() gives the page its own left and bottom); where the page area is already inset (Seamless) nothing changes. */
 const framed=b=>{
  if(!b)return b;
  try{
   const win=window(),size=win&&!win.isDestroyed()?win.getContentBounds():null;if(!size)return b;
   const right=Math.max(0,(b.x+b.width)-(size.width-6)),bottom=Math.max(0,(b.y+b.height)-(size.height-6));
   return right||bottom?{...b,width:Math.max(1,b.width-right),height:Math.max(1,b.height-bottom)}:b;
  }catch{return b;}
 };
 /** Audit 99 SBR-1 (safety net): a chat pane's rectangle in whole window pixels, kept inside the window (the layout measures it from the DOM, exactly like a page pane; this only makes sure no fractional or off-window rect can reach the view). */
 const paneInPage=rect=>{
  if(!rect||![rect.x,rect.y,rect.width,rect.height].every(n=>Number.isFinite(n)))return null;
  let left=rect.x,top=rect.y,right=rect.x+rect.width,bottom=rect.y+rect.height;
  // Never outside the window. NOT clamped to the page area: while the sidebar glides the page card's pane legitimately runs ahead of / behind the final page rectangle, and the agent view tracks it (clamping made it jump to the end at once).
  try{const win=window(),size=win&&!win.isDestroyed()?win.getContentBounds():null;if(size){left=Math.max(left,0);top=Math.max(top,0);right=Math.min(right,size.width);bottom=Math.min(bottom,size.height);}}catch{/* window closing */}
  const x=Math.round(left),y=Math.round(top),width=Math.round(right)-x,height=Math.round(bottom)-y;
  return width>0&&height>0?{x,y,width,height}:null;
 };
 // Audit 99 SPL-4: the chat pane of an Acira split is never narrower than SPLIT_CHAT_MIN, the site pane never narrower than the browser's own split minimum; below that there is no split
 // (the thread keeps its live tab card). The divider the person last dragged is remembered for the next split (this window, until it closes).
 const SPLIT_CHAT_MIN=400,SPLIT_SITE_MIN=320,SPLIT_GAP=6,SPLIT_RATIO=.46;
 let splitRatio=null;
 const splitRatioFor=()=>{
  const area=pageBounds();if(!area||!Number.isFinite(area.width))return null;
  const total=area.width-SPLIT_GAP;if(total<SPLIT_CHAT_MIN+SPLIT_SITE_MIN)return null;
  const low=SPLIT_CHAT_MIN/total,high=1-SPLIT_SITE_MIN/total,want=splitRatio===null?SPLIT_RATIO:splitRatio;
  return Math.round(Math.max(low,Math.min(high,want))*1000)/1000;
 };
 const noteRatio=()=>{try{const s=adapter&&adapter.state().windowUi&&adapter.state().windowUi.split,ids=s&&Array.isArray(s.tabIds)?s.tabIds:[];if(ids.length===2&&chatTabs.has(ids[0])&&Array.isArray(s.cols)&&Number.isFinite(s.cols[0])&&s.cols[0]>=.2&&s.cols[0]<=.8)splitRatio=s.cols[0];}catch{/* layout not ready */}};
 // Audit 99 SPL-1: the site beside the chat is the tab the chat's run is acting on, and it follows the run. knownLive: the tabs runs held at the last call (only a tab that is NEW moves the pair, so a pane the person chose or closed is not forced back);
 // pairedFor: chat page tab -> the pair Acira made ({chatId, site}), so a pair made for an earlier chat is ended when the tab shows a new chat (a tab of an earlier run is never paired with the new one).
 const inSplit=()=>{try{const s=adapter&&adapter.state().windowUi&&adapter.state().windowUi.split;return Boolean(s&&Array.isArray(s.tabIds)&&s.tabIds.length>1);}catch{return false;}};
 // Audit 99 REP-6 (geometry half): while a replay is open beside the live site, the agent view spans both panes (under their split ribbons, which stay the browser's own), so the replay is never mistaken for the live page
 // beside it. The page under it is untouched (no input reaches it, its glow and Stop stay). The agent view tells main through panel.replayWide(true|false); it ends with the split.
 // Audit 99 SIDE-6: the side panel's width = Settings > Acira > Behaviour "side panel width" (narrow / standard / wide), or the width the person dragged it to (kept in the agent store under
 // `sidePanelWidthPx` together with the preset it was dragged under; choosing another preset afterwards makes the preset win again). liveSide: the width while the pointer is still down (nothing saved yet).
 let liveSide=null;
 const SIDE_KEY='sidePanelWidthPx',presetOf=settings=>{try{return require('./behaviour.cjs').read(settings,'behaviour.sidePanelWidth');}catch{return 'standard';}};
 const sidePref=()=>{
  try{
   const settings=agent&&agent.store&&agent.store.settings,preset=presetOf(settings);
   if(Number.isFinite(liveSide))return{preset,px:liveSide};
   const saved=settings&&typeof settings.get==='function'?settings.get(SIDE_KEY,null):null;
   return{preset,px:saved&&saved.preset===preset&&Number.isFinite(saved.px)?saved.px:undefined};
  }catch{return{preset:'standard'};}
 };
 // Audit 99 §26.3 (B10): "a sidebar is docked open for this window": tabs in it (vertical) or the Shelf, opened (not closed to its mini rail, not the Shelf's 52 px rail), not a hover peek. The chat page hides its own chats column when this is true.
 const sidebarDocked=()=>{try{const st=adapter&&adapter.state(),s=(st&&st.settings)||{},ui=(st&&st.windowUi)||{},shelf=s.shelf===true&&s.verticalTabs!==true;return (s.verticalTabs===true||shelf)&&!(shelf&&s.sidebarRail===true)&&ui.workspaceOpen===true;}catch{return false;}};
 let sidebarShown=null;
 let replayCover=false;
 // 14.11: the enlarged screenshot opens in the middle of the browser window (lightbox.cjs: a view of its own over the whole window; the panel itself is only as wide as the side panel)
 let lightboxTab=null;
 const lightbox=require('./lightbox.cjs').createLightbox({electron,window:()=>{try{return window();}catch{return null;}},session:()=>electron.session.fromPartition(PARTITION),panelContents:()=>view&&!view.webContents.isDestroyed()?view.webContents:null,log,onClosed:()=>{lightboxTab=null;if(live())shell({type:'lightbox-closed'});}});
 const coverBoth=b=>{const area=pageBounds();return area&&Number.isFinite(area.x)&&Number.isFinite(area.width)?(paneInPage({x:area.x,y:b.y,width:area.width,height:b.height})||b):b;};
 // Round 101 (I2, S-02, spec 105 §2.14): "Watch beside". No CSS can move a native view, and the browser lays the split's two panes out in one frame (measured: the chat view stayed full width over the site for ~960 ms, then both
 // jumped). So the chat view's bounds are tweened here in the main process: when the chat pane gets narrower (the split opens) it slides to its column over GLIDE_IN_MS while the site view slides in from the window's right edge
 // to its place beside it, and when it gets wider again (the split closes) it eases back over GLIDE_OUT_MS. At every frame chat.right <= site.left (both ends move by the same eased fraction, the site starting at the edge),
 // so the two never overlap. Easing is the browser's expo-out; reduced motion and animations Off jump, as before. The browser's own pass for the site view lands on the same final bounds, so nothing moves when the tween ends.
 const GLIDE_IN_MS=320,GLIDE_OUT_MS=240,GLIDE_TICK_MS=16,GLIDE_MIN_PX=64;
 let glide=null,glideTimer=null,lastChatBounds=null,glideArm=0,watchAhead=null; // glideArm: when this window itself opened a split (only then does a narrower chat pane mean "the site is sliding in")
 const glideEase=t=>1-Math.pow(1-Math.min(1,Math.max(0,t)),4);
 /** K24 (build 36, the founder: switching In a sidebar <-> Along the top with the side chat open): main glides the page to its new place over about 300 ms (page-motion.cjs), while the pane was set at its final place at once from the
  *  interface's layout (`pageBounds()` is the TARGET): it stood still, then stepped 36 px. While main glides the active page, the pane stands beside the page as it is NOW, with the same gap above, beside and below that its final
  *  place has beside the page's final place: at the glide's end it is exactly that final place. `final`: the pane's place for the page's target (sideRect).
  *  Beta 15: its far edge travels from where the pane stood when the glide began to where it ends (the sidebar on the right moves that edge too: panel-policy.cjs glueBeside, `paneStart`). */
 let glueFrom=null; // Beta 15: where the pane stood when the glide it is following began ({key: that glide, rect}); null between glides
 function gluedSide(final){
  let g;try{g=pageGlide();}catch{g=null;}
  if(!g){glueFrom=null;return final;}
  // a new glide (or one turned round half way: a new start and target): the pane sets off from where it stands now, read BEFORE it is moved
  const key=JSON.stringify([g.start,g.target]);
  if(!glueFrom||glueFrom.key!==key){let at=null;try{at=view?view.getBounds():null;}catch{at=null;}glueFrom={key,rect:at};}
  return glueBeside(final,g.now,g.target,g.start,glueFrom.rect);
 }
 const lerpRect=(a,b,f)=>({x:Math.round(a.x+(b.x-a.x)*f),y:Math.round(a.y+(b.y-a.y)*f),width:Math.max(1,Math.round(a.width+(b.width-a.width)*f)),height:Math.max(1,Math.round(a.height+(b.height-a.height)*f))});
 /** Problem 10 follow-up: the rectangle main's layout gives the site pane (its page entry's target), when known: the glide ends exactly there (worked out from the chat pane it was 6 px off: the site's ribbon is not the chat's). */
 const siteTargetOf=chatTab=>{try{const site=pairedFor.get(chatTab);const page=site&&adapter&&adapter.pages&&adapter.pages().get(site.site);const t=page&&page.targetBounds;return t&&[t.x,t.y,t.width,t.height].every(Number.isFinite)&&t.width>0&&t.height>0?{x:t.x,y:t.y,width:t.width,height:t.height}:null;}catch{return null;}};
 const siteViewOf=chatTab=>{try{const site=pairedFor.get(chatTab);const page=site&&adapter&&adapter.pages&&adapter.pages().get(site.site);const v=page&&page.view;return v&&typeof v.setBounds==='function'&&!(typeof v.isDestroyed==='function'&&v.isDestroyed())?v:null;}catch{return null;}};
 /** `land`: a glide stopped before its end to make way for another (sideBySide) puts the site view where it was taking it: the new glide moves the chat view only, and a site left part-way stayed
  *  there (problem 10 follow-up: x 1229 in a 1352 px window, a blank pane until main's check put it back; main does not set bounds whose target has not changed). */
 function glideStop(land){const g=glide;if(glideTimer){clearInterval(glideTimer);glideTimer=null;}glide=null;if(land&&g&&g.site&&g.toSite){try{g.site.setBounds(g.toSite);}catch{/* a view closing */}}}
 function glideStep(){
  const g=glide;if(!g||disposed||!view){glideStop();return;}
  const f=glideEase((Date.now()-g.t0)/g.dur),done=f>=1;
  try{
   view.setBounds(done?g.toChat:lerpRect(g.fromChat,g.toChat,f));
   if(g.site)g.site.setBounds(done?g.toSite:lerpRect(g.fromSite,g.toSite,f));
  }catch{/* a view closing */}
  if(done)glideStop();
 }
 /** Called by relayout with the bounds the chat view is to have. Returns true when this tween owns the view's bounds now (the caller then does not set them). */
 function glideBounds(next,paneTab,isPane){
  // R101 UI-10 (QA101 #4): while the browser's split morph plays (~800 ms) the layout still gives the chat its whole page; the column sideBySide predicted is where it is going
  let ahead=false;
  const endAhead=()=>{if(watchAhead&&watchAhead.ground&&surface==='page'){try{view.setBackgroundColor('#00000000');}catch{/* closing */}}watchAhead=null;}; // the chat ground is the chrome's again
  if(watchAhead){if(Date.now()>watchAhead.until||paneTab!==watchAhead.tab)endAhead();else if(next.width>watchAhead.rect.width+GLIDE_MIN_PX){next=watchAhead.rect;ahead=true;}else endAhead();}
  if(ahead&&!glide){lastChatBounds={...next,pane:true};try{view.setBounds(next);}catch{/* closing */}return true;} // the glide has landed in the predicted column: it stays there until the browser's own pane arrives
  const prev=lastChatBounds;lastChatBounds=paneTab?{...next,pane:Boolean(isPane)}:null; // the chat page's whole-page bounds count as the starting point of the split (a chat page with no site beside it has no pane yet)
  if(glide){glide.toChat=next;if(glide.site&&glide.opening){const right=glide.edge;glide.toSite=siteTargetOf(paneTab)||{x:next.x+next.width+SPLIT_GAP,y:next.y,width:Math.max(1,right-(next.x+next.width+SPLIT_GAP)),height:next.height};}return true;} // retargeted, never fought
  if(!paneTab||!prev||!view)return false;
  const s=look();if(s.reducedMotion||s.animationSpeed==='off')return false;
  const narrower=prev.width-next.width,wider=next.width-prev.width;
  if(isPane&&narrower>=GLIDE_MIN_PX&&prev.x===next.x&&Date.now()-glideArm<3000){
   const area=pageBounds(),site=siteViewOf(paneTab);
   const edge=area&&Number.isFinite(area.x+area.width)?area.x+area.width:prev.x+prev.width;
   const toSite=siteTargetOf(paneTab)||{x:next.x+next.width+SPLIT_GAP,y:next.y,width:Math.max(1,edge-(next.x+next.width+SPLIT_GAP)),height:next.height};
   glide={t0:Date.now(),dur:GLIDE_IN_MS,fromChat:prev,toChat:next,site,opening:true,edge,fromSite:{...toSite,x:edge},toSite};
  }else if(!isPane&&prev.pane&&wider>=GLIDE_MIN_PX&&prev.x===next.x&&!replayCover&&!inSplit()){
   glide={t0:Date.now(),dur:GLIDE_OUT_MS,fromChat:prev,toChat:next,site:null,opening:false,edge:0,fromSite:null,toSite:null};
  }else return false;
  glideTimer=setInterval(glideStep,GLIDE_TICK_MS);if(glideTimer.unref)glideTimer.unref();
  glideStep();
  return true;
 }
 let knownLive=new Set();
 const pairedFor=new Map(),LIVE_LIGHT=new Set(['working','needs','control','checking']);
 // UXB1 a3 (founder, 14 Dec: things must not move by themselves): the page pane of a split changes only by the person, or (the one exception) while the person is watching the agent's own working tab in it
 // and that working tab changes, then at most once every FOLLOW_EVERY_MS. A page the person put there is never swapped for a tab the agent picks up.
 const FOLLOW_EVERY_MS=2000;
 let liveChat=new Map(),lastFollowAt=0,followTimer=null,lastTabs=null;
 function followLater(ms){
  if(followTimer||disposed)return;
  followTimer=setTimeout(()=>{followTimer=null;try{followDriven(lastTabs);}catch(error){log('split follow failed:',error&&error.message);}},Math.max(50,ms));
  if(followTimer.unref)followTimer.unref();
 }
 function followDriven(tabs){
  if(disposed||!adapter||!tabs||typeof tabs!=='object')return;
  lastTabs=tabs;
  // a tab is NEW the first time a run holds it (or holds it again): only a new tab moves the pair, so a pane the person chose or closed is not forced back while the run keeps the same tabs
  const now=new Set(Object.keys(tabs).filter(id=>!id.startsWith('chat:')&&tabs[id]&&tabs[id].c&&LIVE_LIGHT.has(tabs[id].s))),fresh=[...now].filter(id=>!knownLive.has(id));
  const heldBefore=liveChat;liveChat=new Map([...now].map(id=>[id,tabs[id].c]));
  knownLive=now;
  const st=adapter.state(),split=st.windowUi&&st.windowUi.split,ids=split&&Array.isArray(split.tabIds)?split.tabIds:[];
  if(ids.length!==2)return;
  const list=st.tabs||[],chatTab=ids.find(id=>chatTabs.has(id)&&list.some(t=>t.id===id&&CHAT_PAGE.test(String(t.url||''))));
  if(!chatTab)return;
  const chatId=chatTabs.get(chatTab)||'',other=ids.find(id=>id!==chatTab),web=id=>list.some(t=>t.id===id&&/^https?:/i.test(String(t.url||'')));
  const mine=id=>id!==chatTab&&tabs[id].c===chatId&&web(id),next=chatId?fresh.filter(mine).find(id=>id!==other):undefined;
  // B6 PLAN-2: while the run that holds the new tab is still at its plan card (awaiting_rules) nothing moves; the tab stays "new" so the pair moves once the run starts
  const atPlan=Boolean(next)&&agent&&agent.host&&typeof agent.host.runStateOfTab==='function'&&agent.host.runStateOfTab(next)==='awaiting_rules';
  if(atPlan)knownLive.delete(next);
  // UXB1 a3: the person is "watching the agent's working tab" when the page pane is a tab this chat's run holds (or held a moment ago), or the one Acira paired with this chat's run; any other page there is the person's own
  const pair=pairedFor.get(chatTab),watching=Boolean(chatId)&&Boolean(other)&&(heldBefore.get(other)===chatId||(now.has(other)&&tabs[other].c===chatId)||Boolean(pair&&pair.site===other&&pair.chatId===chatId));
  const go=Boolean(next)&&!atPlan&&watching; // otherwise the person's own page stays; the agent's new tab is only listed (lights, pill and the chat's page card show it)
  if(go&&Date.now()-lastFollowAt<FOLLOW_EVERY_MS){knownLive.delete(next);followLater(FOLLOW_EVERY_MS-(Date.now()-lastFollowAt));return;} // at most one move every 2 s: the tab stays "new" until its turn
  if(go){
   lastFollowAt=Date.now();
   try{adapter.dispatch({type:'split.open',tabIds:[chatTab,next],ratio:Number.isFinite(split.cols&&split.cols[0])?split.cols[0]:(splitRatioFor()||SPLIT_RATIO)});}catch(error){log('split follow refused:',error&&error.message);return;}
   try{agent&&agent.host&&typeof agent.host.noteSplit==='function'&&agent.host.noteSplit(next);}catch{/* best effort */}
   pairedFor.set(chatTab,{chatId,site:next});surfaceKey='';relayout();return;
  }
  const made=pairedFor.get(chatTab);
  if(made&&made.site===other&&made.chatId!==chatId&&![...now].some(mine)){pairedFor.delete(chatTab);try{adapter.dispatch({type:'split.remove',tabId:other});}catch{/* already gone */}surfaceKey='';relayout();}
 }
 /** 96 §4.2 side by side: a chat page shown as one pane of the browser's split view, whichever pane is active ({tabId, bounds}), else null. */
 const chatPaneNow=()=>{
  try{
   const list=Array.isArray(panes())?panes():[];if(!list.length||!adapter)return null;
   const tabs=adapter.state().tabs||[];
   for(const v of list){const t=tabs.find(x=>x.id===v.tabId);const b=t&&CHAT_PAGE.test(String(t.url||''))?paneInPage(v.bounds):null;if(b)return{tabId:t.id,bounds:b};}
  }catch{/* layout not ready */}
  return null;
 };
 const pageNow=()=>Boolean(chatTabNow()||chatPaneNow())&&!suspended();
 // 96 §4.9 (helper H3): Settings › Acira. The browser draws its own Settings nav and the section title; while an Acira section is open on the active acira://settings
 // tab, the chrome reports that section's content slot (window DIPs; main checks the sender) and this view is placed over it, transparent over the browser's settings
 // ground, drawing only the section's rows ('settings' surface). It wins over page/side only on that tab; leaving the tab or the section clears it.
 const SETTINGS_PAGE=/^acira:\/\/settings(?:[/?#]|$)/i;
 let settingsSlot=null,slotWait=null,slotAsk=null; /* slotAsk: PAY5, the section "See plans" asked for */
 const settingsNow=()=>{if(!settingsSlot||suspended())return null;const ctx=safeContext();return ctx&&ctx.tabId===settingsSlot.tabId&&SETTINGS_PAGE.test(String(ctx.url||''))?settingsSlot:null;};
 /** The slot, kept inside the page area (it never covers the toolbar, tabs or sidebar). */
 const slotBounds=slot=>{const area=pageBounds(),r=slot.rect;if(!area)return null;const x=Math.max(r.x,area.x),y=Math.max(r.y,area.y),right=Math.min(r.x+r.width,area.x+area.width),bottom=Math.min(r.y+r.height,area.y+area.height);return right-x>=80&&bottom-y>=80?{x:Math.round(x),y:Math.round(y),width:Math.round(right-x),height:Math.round(bottom-y)}:null;};
 /** The active tab's id, or null. */
 const activeTab=()=>{const ctx=safeContext();return ctx&&typeof ctx.tabId==='string'&&ctx.tabId?ctx.tabId:null;};
 /** The side panel is on screen: the ACTIVE tab is bound to it and nothing of the page / settings surfaces is in front (a chat page, a chat pane, an open Acira Settings section win). */
 /** Behaviour > Side panel > "Keep the side panel open when I switch tabs": the side panel that was open on another tab follows the person to an ordinary page tab (the same chat); off, it stays on the tab it was opened for. */
 const keepOpenFollows=tab=>{
  if(!lastSide||!lastSideTab||lastSideTab===tab||!sideTabs.has(lastSideTab)||b8Row('behaviour.sidePanelKeepOpen')!==true)return false;
  const ctx=safeContext();
  if(!ctx||ctx.tabId!==tab||!/^https?:/i.test(String(ctx.url||'')))return false;
  sideTabs.set(tab,sideTabs.get(lastSideTab));
  return true;
 };
 const sideShown=()=>{if(!view||disposed||suspended())return false;const tab=activeTab();return Boolean(tab)&&(sideTabs.has(tab)||keepOpenFollows(tab))&&!chatTabNow()&&!chatPaneNow()&&!settingsNow();};
 // R101 W-GLIDE (d, founder: "glitchy… too laggy" twice): MEASURED (rAF ticks of the pane view in 500 ms: parked past the window's edge 1, under the opaque page 1, 1 px inside the window 37): Chromium
 // stops sending frames to a view that is fully outside the window or fully covered, so the old off-window prep drew NOTHING: the slide began on the stale layout (and theme) and the side layout
 // snapped in ~200 ms later. Now the pane waits in prep at its FINAL size with its first pixel column inside the window (a 1 px sliver at the right edge, above the views): it draws two real frames
 // of the side layout, then moves. Reduced motion takes the same warm-up and lands in place instead of sliding. (An earlier try drew it in place UNDER the browser's views: the opaque page covers it and it gets no frames either.)
 // R101 UI-10 (R6, founder: "the way this agentic thing is opening… it's glitchy"): opening and closing the side panel is ONE motion. The pane is drawn (see above) first at its
 // final size (a hidden view shows its last stale frame for a moment when it appears: an old chat, the other theme), then it is uncovered from the window's right edge at its
 // final width (nothing in it lays out again). The toolbar button and the New Tab page's cut change on the motion's first frame, never before. Closing is the reverse.
 // sideMotion: {phase: 'prep' | 'run', tab, rect (the pane in place), from / to (fractions in place, 0..1), t0, ms, now (the rectangle drawn now), timer}.
 // R101 UI-10 (S14, founder: "still too glitchy and too laggy"): measured on a heavy page the docked glide resized the native page 26 times in one open (3 long frames) and
 // the page trailed the pane on close (10 frames of bare frame between them). Now the page is resized ONCE per motion (at the start: on open it makes room at once, the pane
 // arrives into it; on close it takes its width back at once UNDER the leaving pane), and only the pane moves: a move of a view at a constant size, no layout anywhere. The
 // motion is the spec's panel timing (105 §1 G-8: enter 240 ms cubic-bezier(.23,1,.32,1), exit 160 ms cubic-bezier(.4,0,1,1); Fast .75 of it), not the 480 ms docked spring.
 let sideMotion=null;
 const SIDE_SUBMIT_MS=10,SIDE_WARM_MS=130; // R101 W-GLIDE (d): the renderer's frame is submitted after its rAF callback (SIDE_SUBMIT_MS); the cap on the whole warm-up (two frames are ~35 ms; the cap only matters for a view that never draws or one whose first layout is heavy)
 const CLOSE_LEAD_MS=32;
 const bezier=(x1,y1,x2,y2)=>t=>{if(t<=0)return 0;if(t>=1)return 1;let lo=0,hi=1,u=t;for(let i=0;i<24;i++){u=(lo+hi)/2;const x=3*(1-u)*(1-u)*u*x1+3*(1-u)*u*u*x2+u*u*u;if(x<t)lo=u;else hi=u;}return 3*(1-u)*(1-u)*u*y1+3*(1-u)*u*u*y2+u*u*u;};
 const ENTER=bezier(.23,1,.32,1),EXIT=bezier(.4,0,1,1);
 const slideMs=(to=1)=>{const s=look();if(s.reducedMotion===true||s.animationSpeed==='off')return 0;const base=to?240:160;return s.animationSpeed==='fast'?Math.round(base*.5):base;}; // Fast: the browser's --motion-pace .5
 const sidePrep=()=>Boolean(sideMotion&&sideMotion.phase==='prep');
 const sideMoving=()=>Boolean(sideMotion&&sideMotion.phase==='run');
 const windowWidth=()=>{try{const win=window();return win&&!win.isDestroyed()?win.getContentBounds().width:0;}catch{return 0;}};
 const windowHeight=()=>{try{const win=window();return win&&!win.isDestroyed()?win.getContentBounds().height:0;}catch{return 0;}};
 /** The pane in place for the active tab now (the frame given), or null. */
 /** window pixels per interface pixel (Settings > Interface size): the page's minimum beside the panel is in interface pixels (panel-policy.cjs) */
 const scaleNow=()=>{const v=Number(look().interfaceScale);return Number.isFinite(v)&&v>0?v/100:1;};
 const sideRect=()=>{const area=pageBounds();return area?framed(panelBounds(area,false,sidePref(),scaleNow())):null;};
 /**
  * Problem 10 (co-founder, 17 Dec, "fix before insiders"; the founder on Windows, 14.10 Insider 4; not reproduced on a Mac in about 450 switches): after a tab switch while the agent worked, the page area was one
  * dark surface and the panel's place showed only the window's own material. A self-check, LOG ONLY: 400 ms and 1.5 s after the active tab changes, when the active page's view or the panel's view is not where
  * the layout wants it (not in the window, hidden, without a place in the window, under the interface or under the page), ONE line goes to the agent log with every view of the window: what it is, shown or
  * not, its bounds, its place in the stack. Nothing is changed. At most one line in 10 s. Not while the interface floats over the pages (a Seamless reveal parks the page outside the window on purpose).
  */
 const VIEW_CHECK_MS=[400,1500],VIEW_CHECK_QUIET_MS=10000;
 let viewCheckTab,viewCheckTimers=[],viewCheckLogged=0;
 /* 14.11 (the Windows laptop at 150 %: the first frame after Chat -> an agent tab showed the page area and the side panel empty): the chat page is this view. It used to move to the side column in the same
    step that showed the page, before the page (hidden until then, perhaps saved at other bounds) had a frame at its new size, so nothing of either was drawn for that frame. `pageArrival(tabId)` (main, page-frames.cjs) says whether the
    page in front is in doubt and gives the wait for its first frame (null: not in doubt). While it waits the chat page stays exactly where it was; the pass that follows the wait puts the panel in its place. Never past ARRIVE_SAFETY_MS. */
 let arrivalHold=null,arrivalDone=null,wasChatPage=false; // arrivalDone: a tab whose wait has ended (drawn or given up) is not waited for again until the chat page is in front again
 const ARRIVE_SAFETY_MS=600;
 const endArrival=hold=>{if(arrivalHold!==hold)return;arrivalHold=null;arrivalDone=hold.tab;clearTimeout(hold.timer);if(!disposed&&live()){try{relayout();}catch{/* window closing */}}};

 const viewFacts=v=>{let shown=true,b=null;try{shown=typeof v.getVisible==='function'?v.getVisible():v.visible!==false;}catch{/* closed */}try{b=typeof v.getBounds==='function'?v.getBounds():(v.bounds||null);}catch{b=null;}return {shown,b};};
 function checkViews(reason){
  try{
   const win=window();if(!win||win.isDestroyed()||disposed||suspended()||settingsNow()||(typeof win.isMinimized==='function'&&win.isMinimized()))return;
   let over=false;try{over=Boolean(floated());}catch{over=false;}if(over)return;
   const kids=win.contentView.children||[],size=typeof win.getContentBounds==='function'?win.getContentBounds():null;
   const tabId=activeTab(),st=adapter?adapter.state():null,tab=st&&tabId?(st.tabs||[]).find(t=>t.id===tabId):null;
   const pages=adapter&&typeof adapter.pages==='function'?adapter.pages():null;
   let ui=null;try{ui=interfaceView();}catch{ui=null;}
   const kindOf=child=>{if(child===view)return 'panel';if(ui&&child===ui)return 'ui';if(pages)for(const [id,entry] of pages)if(entry&&entry.view===child)return id===tabId?'page*':'page';return 'other';};
   const list=kids.map((child,i)=>{const f=viewFacts(child);return {k:kindOf(child),i,shown:f.shown,b:f.b};});
   const fits=b=>!!b&&b.width>=2&&b.height>=2&&(!size||(b.x<size.width&&b.y<size.height&&b.x+b.width>0&&b.y+b.height>0));
   const problems=[],uiAt=list.findIndex(x=>x.k==='ui'),entry=tab&&tab.contentKind==='web'&&pages&&!pageNow()?pages.get(tabId):null;
   let pageAt=-1;
   if(entry&&entry.view){
    pageAt=kids.indexOf(entry.view);const f=viewFacts(entry.view);
    if(pageAt<0)problems.push('the active page is not in the window');
    else{if(!f.shown)problems.push('the active page is hidden');if(!fits(f.b))problems.push('the active page has no place in the window');if(uiAt>pageAt)problems.push('the active page is under the interface');}
   }
   if(view&&((sideShown()&&!sideMotion)||pageNow())){
    const at=kids.indexOf(view),f=viewFacts(view);
    if(at<0)problems.push('the panel is not in the window');
    else{if(!f.shown)problems.push('the panel is hidden');if(!fits(f.b))problems.push('the panel has no place in the window');if(pageAt>at)problems.push('the panel is under the page');}
   }
   if(!problems.length)return;
   const now=Date.now();if(now-viewCheckLogged<VIEW_CHECK_QUIET_MS)return;viewCheckLogged=now;
   log('view check',reason+':',problems.join('; '),'| surface',surface,'side',sideShown(),'window',size?size.width+'x'+size.height:'?','| views',JSON.stringify(list));
  }catch(error){log('view check failed:',error&&error.message);}
 }
 /**
  * Problem 10 (QA, console only, ACIRA_QA_VIEW_LOG=1): 2 s after the chat page arrives, its arrival (html[data-entering], the Formation blur-to-focus) should be off (the app's own timer, ~1.08 s) and
  * the view drawing. Main asks the view once; still set, no frame in 300 ms, or no answer in 2 s writes ONE "[views] chat arrival" line with where the view is: a view that stopped drawing in the
  * middle of an arrival leaves a blurred chat as its last frame on screen. Not asked when the view has gone from the page in the meantime, and never without the log.
  */
 // `due`: when the app's own timer takes the arrival off (App.tsx enteringMs: 1020 ms x the motion speed + 60): ~1.08 s at the default speed, longer when the motion is slower. A page still
 // arriving before due + 0.5 s is looked at once more then, never called stuck early.
 const ARRIVAL_CHECK_MS=2000,ARRIVAL_SLACK_MS=500,ARRIVAL_PROBE=`new Promise(r=>{const root=document.documentElement,raw=(document.getElementById('root')||root).style.getPropertyValue('--motion-scale'),k=Number.parseFloat(raw),due=Math.round(1020*(Number.isFinite(k)&&k>=0?k:1))+60;const entering=root.hasAttribute('data-entering');let n=0;const s=performance.now();const t=()=>{n++;if(performance.now()-s<300)requestAnimationFrame(t);else r({entering,frames:n,due})};requestAnimationFrame(t);setTimeout(()=>r({entering,frames:n,due}),900)})`;
 let arrivalTimer=null;
 function watchArrival(tabId){
  if(process.env.ACIRA_QA_VIEW_LOG!=='1')return;
  if(arrivalTimer)clearTimeout(arrivalTimer);
  const arrivedAt=Date.now();
  const look=again=>{
   arrivalTimer=null;
   if(disposed||!live()||surface!=='page'||pageTab!==tabId)return;
   const facts=viewFacts(view);if(!facts.shown)return;
   const said=(problem,answer)=>{try{console.log('[views] chat arrival:',problem,tabId||'',JSON.stringify({answer,shown:facts.shown,bounds:facts.b}));}catch{/* no console */}};
   let timer;const late=new Promise(r=>{timer=setTimeout(()=>r('no answer'),2000);if(timer.unref)timer.unref();});
   Promise.race([Promise.resolve(view.webContents.executeJavaScript(ARRIVAL_PROBE,false)),late]).then(a=>{
    clearTimeout(timer);
    if(a==='no answer'){said('the view did not answer in 2 s',null);return;}
    if(!a||typeof a!=='object')return;
    const left=Number.isFinite(a.due)?arrivedAt+a.due+ARRIVAL_SLACK_MS-Date.now():0;
    if(a.entering===true&&a.frames!==0&&left>0&&!again&&!disposed&&pageTab===tabId){arrivalTimer=setTimeout(()=>look(true),left);if(arrivalTimer.unref)arrivalTimer.unref();return;} // the app's own timer has not run out yet (slower motion): once more then
    const problems=[];if(a.entering===true)problems.push('still arriving (data-entering is set, due at '+a.due+' ms)');if(a.frames===0)problems.push('no frame in 300 ms');
    if(problems.length)said(problems.join('; '),a);
   },()=>clearTimeout(timer));
  };
  arrivalTimer=setTimeout(()=>look(false),ARRIVAL_CHECK_MS);
  if(arrivalTimer.unref)arrivalTimer.unref();
 }
 function scheduleViewCheck(){
  const tab=activeTab();if(tab===viewCheckTab)return;viewCheckTab=tab;
  for(const t of viewCheckTimers)clearTimeout(t);
  viewCheckTimers=VIEW_CHECK_MS.map(ms=>{const t=setTimeout(()=>checkViews('tab switch +'+ms+' ms'),ms);if(t&&t.unref)t.unref();return t;});
 }
 /* an earlier pass F12: while the interface is floated over the panel (a Seamless reveal) the revealed bar or sidebar is translucent glass over the panel's own view, which cannot be blurred, so the panel's words
    showed faintly through it. The panel's page is cut by exactly the part the revealed interface covers (a CSS clip in the panel's own page: no resize, no reflow, no jump; 120 ms), and whole again when the reveal ends. */
 let revealClip='',revealBusy=false;
 const setRevealClip=css=>{if(css===revealClip||!live())return;revealClip=css;try{view.webContents.executeJavaScript('(()=>{const s=document.documentElement.style;s.transition=\'clip-path 120ms linear\';s.clipPath='+JSON.stringify(css)+';})()',false).catch(()=>{});}catch{/* closing */}};
 async function syncReveal(){
  if(!disposed&&live())syncCover(); // floated: nothing of the frame is under the pane, so it is covered; lowered again: see-through
  if(revealBusy||disposed||!live())return;
  let on=false;try{on=Boolean(floated())&&view.getVisible();}catch{on=false;}
  if(!on){setRevealClip('');return;}
  const ui=interfaceView();if(!ui||!ui.webContents||ui.webContents.isDestroyed())return;
  revealBusy=true;
  try{
   const rects=await ui.webContents.executeJavaScript('(()=>{const q=s=>{const e=document.querySelector(s);if(!e)return null;const b=e.getBoundingClientRect();return b.width>1&&b.height>1?[b.left,b.top,b.right,b.bottom]:null};return [q(\'.acira-sidebar\'),q(\'.browser-toolbar\')]})()',false);
   const k=scaleNow(),pb=view.getBounds();let top=0,right=0,left=0;
   for(const r of Array.isArray(rects)?rects:[]){
    if(!r)continue;const x0=r[0]*k,y0=r[1]*k,x1=r[2]*k,y1=r[3]*k;
    if(x1<=pb.x||x0>=pb.x+pb.width||y1<=pb.y||y0>=pb.y+pb.height)continue; // not over the panel
    const covers=(x1-x0)>=pb.width-2; // a bar across the panel: the top bar
    if(covers&&y0<=pb.y+2)top=Math.max(top,Math.min(pb.height,Math.round(y1-pb.y)));
    else if(x0>pb.x+2&&x1>=pb.x+pb.width-2)right=Math.max(right,Math.round(pb.x+pb.width-x0)); // a sidebar from the right edge
    else if(x0<=pb.x+2&&x1<pb.x+pb.width)left=Math.max(left,Math.round(x1-pb.x)); // a sidebar from the left edge, over the panel's left part
   }
   setRevealClip(top||right||left?`inset(${top}px ${right}px 0px ${left}px)`:'');
  }catch{/* the interface is closing */}finally{revealBusy=false;}
 }
 const stopSideMotion=()=>{if(sideMotion&&sideMotion.timer)clearTimeout(sideMotion.timer);sideMotion=null;};
 /** How many native page views are on screen (0: the page is one the chrome draws, the New Tab page). */
 const visiblePages=()=>{let n=0;try{const pages=adapter&&typeof adapter.pages==='function'?adapter.pages():null;if(pages)for(const entry of pages.values())if(entry&&entry.view&&typeof entry.view.getVisible==='function'&&entry.view.getVisible())n++;}catch{/* no pages yet */}return n;};
 /** The pane moves from where it is to `to` (1 in place, 0 gone) on the slide's curve. `rect`: the pane in place. */
 function runSideMotion(to,tab,rect){
  const ms=slideMs(to),was=sideMotion,from=was&&was.phase==='run'&&Number.isFinite(was.f)?was.f:to?0:1,ease=to?ENTER:EXIT;
  if(was&&was.timer)clearTimeout(was.timer);
  if(!ms||!rect||!live()){sideMotion=null;relayout();return;}
  const m={phase:'run',tab,rect,from,to,f:from,t0:Date.now(),ms,now:slideRect(rect,from,windowWidth()),timer:null};
  sideMotion=m;
  const tick=()=>{
   if(sideMotion!==m)return;
   if(!live()){sideMotion=null;return;}
   const p=Math.min(1,(Date.now()-m.t0)/m.ms);
   m.f=m.from+(m.to-m.from)*ease(Math.max(0,p));
   m.now=slideRect(m.rect,m.f,windowWidth());
   // a pane leaving is gone once less than 3 px of it would show: the curve's long tail must not leave a sliver standing at the window's edge
   const gone=m.to===0&&windowWidth()-m.now.x<3;
   try{if(gone)view.setVisible(false);else view.setBounds(m.now);}catch{/* closing */}
   if(p<1&&!gone){m.timer=setTimeout(tick,Math.max(1,GLIDE_TICK_MS-((Date.now()-m.t0)%GLIDE_TICK_MS)));return;} // R101 W-GLIDE (d): the next step is on the 16 ms grid of the motion's own clock, not 16 ms AFTER this one's work (measured 25-35 ms between pane steps)
   sideMotion=null;relayout(); // landed: the pane in place (opened) or hidden (closed), by the ordinary placement
  };
  // ONE placement: the native page takes its new width now (once), and the pane's first frame is already one step in (S14: click -> first moved frame), so this very pass moves it.
  // an earlier pass F6: a page the chrome draws itself (the New Tab) learns of the close from the state message below, a frame or two after the pane could move; its card then took its width back up to 12 px behind the pane's first steps.
  // On a close beside such a page the pane waits CLOSE_LEAD_MS in place (the exit curve is an ease-in: its first 32 ms are about 3 px), so the card and the pane start together. A native page takes its width back at once and needs no wait.
  // ONE SURFACE: a see-through pane is covered first (COVER_IN_MS, at the click): until it is, the pane stands, the page keeps the room it gave and the chrome is not told (trim, place: `hold`); then the close is exactly the one above.
  if(to===0&&clearNow()){
   m.hold=true;m.t0=Date.now()+60000;m.now=rect;
   void coverUp(COVER_IN_MS,()=>{if(sideMotion!==m){relayout();return;}m.hold=false;m.t0=Date.now()+(visiblePages()===0?CLOSE_LEAD_MS:-GLIDE_TICK_MS);relayout();pushState();syncShown();});
   m.timer=setTimeout(tick,GLIDE_TICK_MS);
   return;
  }
  if(to===0&&visiblePages()===0)m.t0=Date.now()+CLOSE_LEAD_MS;
  else{m.t0-=GLIDE_TICK_MS;m.f=m.from+(m.to-m.from)*ease(GLIDE_TICK_MS/m.ms);}
  m.now=slideRect(rect,m.f,windowWidth());
  relayout();
  m.timer=setTimeout(tick,GLIDE_TICK_MS);
 }
 /** Opening: the pane is on screen once it has drawn itself off-screen (two frames of the app at its final size, at most 120 ms), then it slides in. */
 async function revealSide(tab){
  const m=sideMotion;if(!m||m.phase!=='prep')return;
  // an earlier pass: a page that has not applied the browser's look yet (the first open after a start: it has just loaded) would show its own default colours for its first frames while the pane slides in (a light frame on a dark window). It paints nothing until the look is applied (index.html); the slide waits for that.
  if(!groundSeen)await Promise.race([new Promise(resolve=>groundWaiters.push(resolve)),new Promise(resolve=>setTimeout(resolve,GROUND_WAIT_MS))]);
  if(sideMotion!==m)return;
  try{await Promise.race([view.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(()=>r(1),'+SIDE_SUBMIT_MS+'))))',false),new Promise(resolve=>setTimeout(resolve,SIDE_WARM_MS))]);}catch{/* the view is closing */} // R101 W-GLIDE (d): the pane waits at its final size with 1 px inside the window (a view fully outside or fully covered draws no frame: the slide began on the stale layout and the side layout snapped in ~200 ms later); two frames of its final layout and the moment its renderer submits the second (measured: the frame carrying the new theme was submitted 6 ms AFTER a raise made on the second rAF callback, so the first composited frame was the stale one), at most SIDE_WARM_MS
  if(sideMotion!==m)return;
  if(!sideShown()||activeTab()!==tab){sideMotion=null;relayout();return;}
  runSideMotion(1,tab,sideRect());
 }
 const state=()=>({open:sideShown(),side:sideShown(),sidebar:sidebarDocked(),surface,...(surface==='settings'&&settingsSlot?{surfaceSection:settingsSlot.section,...(settingsSlot.title?{surfaceTitle:settingsSlot.title}:{}),...(settingsSlot.lede?{surfaceLede:settingsSlot.lede}:{}),...(settingsSlot.anchor?{surfaceAnchor:settingsSlot.anchor}:{})}:{}),appearance:tone(),appearanceSettings:look(),context:contextNow()});
 // `visibility {open}` means the agent view is on screen: the side panel of THIS tab (or the chat page / an Acira settings section is the active tab), and not covered by something the browser draws over the page area (suspended).
 const shownNow=()=>Boolean(view)&&!disposed&&(sideShown()||pageNow()||Boolean(settingsNow()))&&!suspended();
 // The panel build listens on 'acira-agent:shell' with {type}.
 // Audit 99 F4 (D17): the side panel's binding (sideTabs) is the chat the person asked in for that tab, and it never changes by itself. The agent view may follow the run that drives a tab by its own logic (it did, when
 // that tab was selected, and the binding followed it): the binding changes only for a swap the person made in the view (an input there AFTER the last tab switch) or one main asked for (open-chat).  Anything else is put back.
 let viewInputAt=0,sideSwitchAt=0,askedChat={chatId:'',until:0};const putBack=new Map(); // tab|bound chat -> how often the view was sent back (a reloaded chat page may report its fresh chat more than once before it takes the asked one; three times at most, so a chat deleted elsewhere cannot pin the tab) // tab|chat pairs a restored chat page was sent back to once (see showing)
 const SWAP_MS=5000,ASKED_MS=3000;
 // 14.11 (review): the browser's New chat doors (the sidebar's +, the toolbar menu) tell the view `new-chat` with force when the new Acira tab was folded into the one that exists: the fresh chat the view starts there is a swap main asked for, not a view that came back on a stale chat (it used to be put back to the old chat, so the + did nothing)
 let freshAskedUntil=0;
 const swapDeliberate=chatId=>(viewInputAt>sideSwitchAt&&Date.now()-viewInputAt<SWAP_MS)||(askedChat.chatId===chatId&&Date.now()<askedChat.until)||Date.now()<freshAskedUntil;
 const shell=message=>{if(message&&message.type==='open-chat'&&typeof message.chatId==='string')askedChat={chatId:message.chatId,until:Date.now()+ASKED_MS};if(message&&message.type==='new-chat'&&message.force===true)freshAskedUntil=Date.now()+ASKED_MS;raw('acira-agent:shell',message);};
 const pushState=()=>{const s=state();lastShown=shownNow();if(lastShown)markUsed();shell({type:'visibility',open:lastShown});shell({type:'appearance',value:s.appearance,settings:s.appearanceSettings});shell({type:'context',value:s.context});shell({type:'page-colour',value:pageColour.current()});};
 // Every change of what the person can see (open, closed, covered, uncovered) reaches the panel once, whichever path caused it.
 const pushVisibility=()=>{const now=shownNow();if(now===lastShown)return;lastShown=now;if(now)markUsed();shell({type:'visibility',open:now});};
 const pushContext=()=>{const s=state();shell({type:'context',value:s.context});};

 // ---- the selected text of the active page ----
 // the page's colour for the panel's glass (page-colour.cjs): one small picture of the tab in front, in memory only; seen to as the selection reader goes round, so it has no timer of its own
 const pageColour=require('./page-colour.cjs').createPageColour({send:value=>shell({type:'page-colour',value}),log});
 const seeColour=(ctx,tabId)=>{try{const chat=CHAT_PAGE.test(String(ctx&&ctx.url||'')),l=look(),solid=l.template||l.reducedTransparency||l.highContrast||l.windowFinish||(l.colorPreset==='Own'&&(l.frameMaterial==='matte'||l.frameMaterial==='glossy'));if(solid){pageColour.clear();return;}const entry=tabId&&adapter.pages().get(tabId);pageColour.look({tabId,url:ctx&&ctx.url,wc:entry&&entry.view&&entry.view.webContents,allowed:Boolean(tabId&&agent.host.peekTab(tabId)),front:!chat});}catch{/* the tab is closing */}};
 async function readSelection(){
  if(!agent||!adapter||!shownNow())return '';
  const ctx=safeContext(),tabId=ctx&&typeof ctx.tabId==='string'?ctx.tabId:null;
  seeColour(ctx,tabId);
  if(tabId!==selectionTab){selectionTab=tabId;watcher.reset();selection='';pushContext();} // text of another tab never carries over; S2: the panel also learns the new active page at once (site posture chip, page context)
  if(!tabId||!/^https?:/i.test(String(ctx.url||'')))return '';
  if(!agent.host.peekTab(tabId))return ''; // only tabs the agent may see: not private, Tor, secured or internal
  const entry=adapter.pages().get(tabId),wc=entry&&entry.view&&entry.view.webContents;
  if(!wc||wc.isDestroyed()||wc.isCrashed&&wc.isCrashed())return '';
  // 14.10: a page whose main thread is held (an alert, a dialog held for a run, a busy script) never answers: the watcher stopped for every tab and the old tab's text was sent as the new tab's
  const value=await Promise.race([wc.executeJavaScript(SELECTION_SCRIPT,false),new Promise(resolve=>{const t=setTimeout(()=>resolve(''),SELECTION_READ_MS);if(t.unref)t.unref();})]);
  return typeof value==='string'?value:'';
 }
 const watcher=createSelectionWatcher({read:readSelection,onChange:value=>{selection=value;pushContext();},log});
 const syncShown=()=>{if(shownNow())watcher.start();else{watcher.stop();watcher.reset();if(selection!==''){selection='';if(live())pushContext();}}};

 function attach(a){
  if(agent===a||disposed)return;
  agent=a;
  if(adapter)removeWindow=a.addWindow(adapter);
  unregister=a.registerPanel(panel);
  // NG-3: the global Ask Acira shortcut follows the person's setting (on unless they turned it off), decided once the agent's store can be read
  quickControl.apply(quickControl.wanted(a.store&&a.store.settings));
 }
 async function ensure(){
  if(!agentSwitch.enabled())throw new Error('Your AI is turned off.');
  const a=await agentMain.ensureAgent(electron,{agenticState});
  /* SEC-REAL-2: the person switched the agent off while it was starting: it does not stay up */
  if(!agentSwitch.enabled()){await shutDownAgentCore(log);throw new Error('Your AI is turned off.');}
  if(disposed)throw new Error('The window closed.');
  attachAll(a);
  hookManaged();
  return a;
 }
 /* ENTERPRISE control 2: the organisation's policy changed while the agent runs (agent.allowed = false takes effect live): the same Stop everywhere, then the agent is shut down like any OFF */
 let hookedManaged=null,offManaged=null;
 function hookManaged(){
  try{
   const inst=require('./managed-policy.cjs').sharedManaged();
   if(inst===hookedManaged)return;
   hookedManaged=inst;
   try{if(offManaged)offManaged();}catch{/* gone */}
   offManaged=inst.onChange(()=>{setImmediate(async()=>{
    try{
     if(agentSwitch.forbiddenByOrganisation(true)){
      const a2=agentMain.peek();if(a2)await a2.invoke('stopAll').catch(()=>undefined);
      agentSwitch.refreshManaged();
      await shutDownAgentCore(log);
      /* The core took its watch on the policy with it. While the organisation holds the agent off, one watch stays (nothing else runs), so a file that is put back, or a policy that allows the agent again, needs no restart. */
      for(const p of created)try{p.watchPolicy();}catch{/* that window is closing */}
      if(!agentSwitch.forbiddenByOrganisation(true))agentSwitch.refreshManaged();
     }else agentSwitch.refreshManaged();
    }catch(error){log('managed policy change failed:',error&&error.message);}
   });});
  }catch{/* no policy module in this build: nothing is managed */}
 }
 let lastFailAt=0;const AUTO_RETRY_MS=30*1000,CRASH_LIMIT=3,CRASH_WINDOW_MS=30*1000,SELECTION_READ_MS=800;
 function failed(error){
  lastFailAt=Date.now();
  log('the agent could not start:',error&&error.message);
  try{if(adapter)adapter.dispatch({type:'toast',text:'Your AI could not start. Details are in the log.',tone:'info'});}catch{/* the window is going away */}
 }

 function createView(a){
  const session=electron.session.fromPartition(PARTITION);
  a.configurePanelSession(session);
  const devTools=process.env.ACIRA_AGENT_DEVTOOLS==='1'||!electron.app.isPackaged;
  const v=new electron.WebContentsView({webPreferences:{
   session,preload:path.join(__dirname,'panel-preload.cjs'),
   sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,spellcheck:false,devTools,
  }});
  const wc=v.webContents;
  groundSeen=false;groundWaiters.length=0; // a new page: its look is not applied yet
  coverJob++;coverNow='solid';coverNo={key:'',times:0};
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  const keep=(event,url)=>{if(!String(url).startsWith(PANEL_PREFIX))event.preventDefault();};
  wc.on('will-navigate',keep);wc.on('will-redirect',keep);
  wc.on('will-attach-webview',event=>event.preventDefault());
  // F4 (D17): what the person does in this view (a key, a click) is the only thing that may change the chat the side panel shows for a tab, apart from what main asks for
  wc.on('before-input-event',(_event,input)=>{if(input&&input.type==='keyDown')viewInputAt=Date.now();});
  wc.on('before-mouse-event',(_event,mouse)=>{if(mouse&&mouse.type==='mouseDown')viewInputAt=Date.now();});
  require('./browser-keys.cjs').attach(wc,{interfaceView,log}); // KEY1: the browser's own shortcuts work from every agent surface (this one view)
  wc.on('will-prevent-unload',event=>event.preventDefault());
  const crashes=[];
  wc.on('render-process-gone',(_event,details)=>{log('panel process gone:',details&&details.reason);if(live()&&details&&details.reason!=='clean-exit'){
   /* 14.10: a page that dies on every load (out of memory, a launch failure) was reloaded for ever, a new renderer each time: past three crashes in 30 s the view is let go like a page that failed to load (the next door builds a fresh one) */
   const at=Date.now();while(crashes.length&&at-crashes[0]>CRASH_WINDOW_MS)crashes.shift();crashes.push(at);
   if(crashes.length>CRASH_LIMIT&&view&&view.webContents===wc){const dead=view;view=null;surfaceKey='';try{const w=window();if(w&&!w.isDestroyed())w.contentView.removeChildView(dead);}catch{/* the window is going */}try{if(!wc.isDestroyed())wc.close();}catch{/* gone */}failed(new Error('the panel page keeps stopping ('+(details.reason||'gone')+')'));return;}
   coverJob++;coverNow='solid';coverNo={key:'',times:0};try{v.setBackgroundColor(sideGround());}catch{/* closing */}groundSeen=false;/* 14.10 (architecture review): the reloaded page starts on a fresh chat and knows no surface: the surface (and its chat) is sent again once it has loaded, and until it shows the bound chat its first reports never rebind the Acira tab (showing) */surfaceKey='';reloadingUntil=Date.now()+8000;wc.once('did-finish-load',()=>{if(live()){relayout();pushState();}});try{wc.reload();}catch{/* closing */}}});
  try{v.setBackgroundColor(sideGround());}catch{/* older Electron */}
  return v;
 }
 /** Browser Settings on one Acira page (this window's Settings tab is selected, else a new one opens); false when the window's chrome cannot take it (private / Tor windows, no agent). */
 async function openSettingsPage(pageId){
  if(disposed||typeof pageId!=='string'||(pageId!=='yourai'&&!agentMain.SETTINGS_PAGE_IDS.includes(pageId)))return false;
  /* 14.12 clarity (C5): 'yourai' is Settings › Your AI at the agent's own switch (its row is a registered control) */
  try{return await agentMain.openSettingsTarget(panel,pageId==='yourai'?{setting:'agent-switch-row'}:{section:pageId})===true;}catch(error){log('open settings failed:',error&&error.message);return false;}
 }
 /** The element a person picked on the Shields menu waits here until the Rules page of Settings > Acira has reported its slot (the agent view is then in front, drawing Rules); it is handed over once. */
 function deliverTarget(){
  const held=pendingTarget;
  if(!held||!live())return false;
  if(Date.now()-held.at>30000){pendingTarget=null;return false;}
  const slot=settingsNow();
  if(!slot||slot.section!=='rules')return false;
  pendingTarget=null;
  shell({type:'target',target:held.pick});
  return true;
 }
 /** The side surface's ground: the colour the panel reported from its own --surface (shell.expand {ground}). Until it has, the view is see-through (the window's own frame shows through it): a guessed
  *  tone colour was a third colour on the way to the real one (an earlier pass, white flash on the first open). */
 function sideGround(){return groundColor||'#00000000';}
 /** an earlier pass: has THIS view's page applied the browser's look and reported its ground? The slide waits for it (revealSide), so the first frame the person sees is the real one. */
 let groundSeen=false;const groundWaiters=[];
 const groundReported=()=>{groundSeen=true;while(groundWaiters.length)groundWaiters.pop()();};
 /**
  * ONE SURFACE (the founder, 21 Dec 2026: the chat "should be matching" the glass sidebar "and blending in with it"). At rest the side view is see-through: the window's own frame, which the browser paints under it
  * (src/styles/agent-side-pane.css), is its ground, so the sidebar, the top bar and the chat are one paint. In every moment a page may lie under the view it is solid, as in 14.11: while it slides in the page keeps its right edge
  * (trim, F11), while it slides out the page has its width back at once (F6), in a window too narrow for both the panel lies over the page, and while the interface floats (a Seamless or Compact reveal) nothing of the frame is under it.
  * The panel's page holds one cover in the frame's own colours (ui/ground/PaneCover.tsx); this decides when it is there.
  *   coverNow: 'solid' the view may have anything under it | 'clear' see-through | 'asking' on the way to clear (the cover still stands) | 'closing' the cover is coming back: the page must not get under yet (trim, runSideMotion wait).
  * Order, to clear: the cover is on screen -> the view's own colour goes (nobody sees it) -> the cover fades. To solid: the cover is back on screen -> the view's own colour -> the page may move. A page that does not answer (an older
  * panel, a theme, a view that draws nothing) stays solid, the 14.11 look.
  */
 const COVER_IN_MS=70,COVER_OUT_MS=260,COVER_LATE_MS=160,COVER_AGAIN_MS=400,COVER_TRIES=3;
 let coverNow='solid',coverJob=0,coverNo={key:'',times:0},coverAgain=null; // coverNo: how often a page with this look has answered that it has no cover
 const clearNow=()=>coverNow!=='solid';
 const askCover=(on,ms)=>{let timer;const late=new Promise(resolve=>{timer=setTimeout(()=>resolve('late'),ms+COVER_LATE_MS);if(timer.unref)timer.unref();});
  let said;try{said=Promise.resolve(view.webContents.executeJavaScript('window.__aciraCover?window.__aciraCover('+Boolean(on)+','+Number(ms)+'):"none"',false)).catch(()=>'none');}catch{said=Promise.resolve('none');}
  const soon=Promise.race([said,late]).then(answer=>{clearTimeout(timer);return answer;});soon.said=said;return soon;}; // .said: the page's own answer, however long it takes
 const paintGround=color=>{try{if(view)view.setBackgroundColor(color);}catch{/* older Electron */}};
 const stillFor=ms=>{const s=look();return s.reducedMotion===true||s.animationSpeed==='off'?0:ms;};
 /** The chrome's own page has been cut to its card (features/newtab/agentSidePane.ts: 'moving' until the slide's time is over) and that frame is out. */
 const chromeMadeRoom=()=>{let timer;const late=new Promise(resolve=>{timer=setTimeout(resolve,700);if(timer.unref)timer.unref();});let said;
  try{const ui=interfaceView();said=ui&&ui.webContents&&!ui.webContents.isDestroyed()?ui.webContents.executeJavaScript('new Promise(r=>{const end=Date.now()+600,f=()=>document.documentElement.dataset.agentSide==="moving"&&Date.now()<end?requestAnimationFrame(f):requestAnimationFrame(()=>requestAnimationFrame(()=>r(1)));f()})',false):Promise.resolve();}catch{said=Promise.resolve();}
  return Promise.race([Promise.resolve(said).catch(()=>{}),late]).then(()=>clearTimeout(timer));};
 /** The side pane rests in its own place and the page beside it has made room: the frame may be seen through it. */
 function mayClear(){
  if(!live()||surface!=='side'||!sideShown()||sideMotion||!groundSeen||arrivalHold||(look().template&&look().frameMaterial!=='glass'))return false; /* build 36: a theme on Glass is see-through like any other look; as it is picked (Matte) it keeps its own ground (the panel's tokens.ts says the same) */
  const area=pageBounds();if(!area||panelOverlays(area.width,scaleNow()))return false;
  try{if(floated())return false;}catch{return false;}
  if(pageStillUnder())return false;
  return true;
 }
 /** Beta 15 (K24 follow-up; filmed in a 900 px window with the Wide sidebar, the same in build 35): the page AREA has room for both from the layout's first report, but the page's VIEW is still gliding out from under
  *  the pane (about 300 ms). Cleared on the area's word, the cover faded while the page was still there, and the page's words showed through a grey veil from about +100 to +240 ms. While main glides the page in front
  *  and its view still reaches under the pane, the pane stays covered; followPage asks again on each of the page's steps, so the cover goes as soon as the page has left. */
 function pageStillUnder(){
  let g;try{g=pageGlide();}catch{g=null;}
  if(!g||!g.now||!view)return false;
  try{return pageLiesUnder(g.now,view.getBounds());}catch{return false;}
 }
 /** The chat in full screen stands on the chrome's own ground; until the web page it replaces is off the screen it is solid, or that page is seen through it for a frame or two. */
 function solidUntilAlone(key){
  paintGround(groundColor);const until=Date.now()+600;
  const look=()=>{if(disposed||!live()||surfaceKey!==key||watchAhead)return;if(visiblePages()>0&&Date.now()<until){const t=setTimeout(look,8);if(t.unref)t.unref();return;}paintGround('#00000000');};
  look();
 }
 /** Called at the end of every placement. */
 function syncCover(){
  if(surface==='side'&&!sideShown()&&!sideMotion)return; // another tab is in front: the pane is hidden and comes back as it was, beside a page that has made room
  const may=mayClear();
  if(!may){if(coverNow==='clear'||coverNow==='asking')void coverUp(0);return;}
  const key=JSON.stringify(look());
  if(coverNow!=='solid'||(coverNo.key===key&&coverNo.times>=COVER_TRIES))return;
  const job=++coverJob;coverNow='asking';
  void (async()=>{
   const ask=askCover(true,0);let there=await ask;if(job!==coverJob)return;
   if(there==='late'){ /* build 36: the page answers once it has drawn the cover, and a page that is busy or was out of sight for a moment draws later than the cap. That was counted as "no cover here": three in a row, on any tabs, left the chat
    flat until the look changed. Its own answer is waited for instead (nothing is asked again and nothing is held up: it is solid meanwhile) */
    coverNow='solid';there=await ask.said;
    if(job!==coverJob||disposed||!mayClear())return; // (the next placement asks again)
    coverNow='asking';
   }
   if(there!=='solid'){ // no cover in this page: a look that is just arriving there (a theme taken off) is asked again in a moment, an older panel three times and then left solid until the look changes
    coverNow='solid';coverNo={key,times:coverNo.key===key?coverNo.times+1:1};
    clearTimeout(coverAgain);coverAgain=setTimeout(()=>{if(!disposed)syncCover();},COVER_AGAIN_MS);if(coverAgain.unref)coverAgain.unref();
    return;
   }
   coverNo={key:'',times:0};
   if(visiblePages()===0){await chromeMadeRoom();if(job!==coverJob)return;} // a page the browser draws itself (the New Tab, Settings) gives up its edge in its own frame
   if(!mayClear()){coverNow='solid';return;}
   paintGround('#00000000');
   coverNow='clear';
   await askCover(false,stillFor(COVER_OUT_MS));
  })();
 }
 /** The cover back over the pane in `ms`, then the view's own colour, then `then` (a page may lie under it from there). `ms` 0: something is under it already or in a moment: both at once. */
 async function coverUp(ms,then){
  const job=++coverJob;coverNow='closing';
  if(!ms)paintGround(sideGround());
  await askCover(true,ms);
  if(job!==coverJob)return;
  coverNow='solid';
  if(surface==='side')paintGround(sideGround());
  if(then)then();else if(live()&&!disposed)relayout();
 }
 const GROUND_WAIT_MS=700; // the cap: a page that never reports (it would only draw its own colours then) must not hold the pane back for ever

 /**
  * Starts a task from text the person typed outside the chat (the New Tab composer, the Ask Acira shortcut): the panel is open, the run starts on their active tab, and the panel shows the chat.
  * CH-1: with no model connected a run would fail at once and the task would be invisible, so the panel opens on the model setup instead and keeps the request as a draft there (returns null).
  */
 async function startFromText(objective,opts){
  /* ACCT-NT1: the start runs as the profile of the tab the text came from (this window's active profile): without it the core answers as the signed-out account */
  let profileId;try{profileId=panel.profileId();}catch{/* no profile: the core refuses on a build with accounts */}
  return startObjective(await ensure(),objective,shell,{...(opts||{}),...(profileId?{profileId}:{})});
 }

 /** Binds the side panel to tab `tabId` (and to `chatId` when given) and shows it if that tab is the active one. The ONLY way an entry is added besides the blocking auto-open and revealRun
  *  case 2, which call bind() as well. */
 function bind(tabId,chatId){
  if(!tabId||disposed)return false;
  markUsed();
  // UI-10: a pane that comes on screen now (the active tab, not shown yet) slides in; a tab switch to a bound tab does not (pages switch at once). Opened again while it was leaving: it turns back from where it is.
  const reveal=tabId===activeTab()&&live()&&!sideShown()&&!sideMoving(),back=tabId===activeTab()&&sideMoving()&&sideMotion.to===0;
  sideTabs.set(tabId,typeof chatId==='string'&&chatId?chatId:(sideTabs.get(tabId)||null));closedSide.delete(tabId);
  if(reveal&&sideShown()){sideMotion={phase:'prep',tab:tabId};relayout();pushState();syncShown();void revealSide(tabId);return true;}
  if(back&&sideShown()){runSideMotion(1,tabId,sideRect());pushState();syncShown();return true;}
  relayout();pushState();syncShown();
  return true;
 }
 async function openSide(tabId,chatId){
  if(disposed)throw new Error('COMPOSER_UNAVAILABLE');
  if(!tabId)return false;
  if(!await ensureView())return false;
  if(!bind(tabId,chatId))return false;
  if(live()&&tabId===activeTab())view.webContents.focus();
  return true;
 }
 async function takeoverCall(channel,tabId){
  if(disposed||!agent||typeof tabId!=='string'||!tabId||!agent.host||typeof agent.host.claimRunId!=='function'||typeof agent.invoke!=='function')return {ok:true,done:false};
  try{
   const host=agent.host;
   let win=null;try{win=window();}catch{win=null;}
   const owner=typeof host.windowOfTab==='function'?host.windowOfTab(tabId):null;
   if(owner&&win&&owner!==win)return {ok:true,done:false};
   const runId=host.claimRunId(tabId);
   if(!runId)return {ok:true,done:false};
   const result=await agent.invoke(channel,{runId,tabId});
   return {ok:true,done:Boolean(result&&result.ok===true),runId};
  }catch(error){log(channel+' failed:',error&&error.message);return {ok:false,done:false};}
 }
 /** The side panel moved from tab `before` to tab `next` (either may be null = none): remember what it showed on the tab it left, then show the chat `next` is bound to. */
 function switchSideChat(before,next){
  if(!live())return;
  // UX pass FA (U1-03): a side panel on a tab it was never bound to (nothing asked there yet) opens a clean conversation about that page, never the chat the view showed on another surface or earlier; an open-chat just sent (a question asked on this tab) is left alone
  const show=()=>{const chatId=next?sideTabs.get(next):null;if(lastSideTab!==next)return;sideShownFor=next;if(chatId)shell({type:'open-chat',chatId});else if(next&&Date.now()>=askedChat.until&&surface==='side')shell({type:'new-chat'});};
  // 14.10 (architecture review): what the view shows is `before`'s chat only if `before`'s own show() ran; on a quick A -> B -> C the B step was skipped as stale, the view still
  // showed A, and reading it here saved A's chat under B. The view is read for the tab it really belongs to, or not at all.
  if(before&&sideTabs.has(before)&&surface==='side'&&(sideShownFor===undefined||sideShownFor===before)){void shownChat().then(id=>{if(id&&sideTabs.has(before)&&(sideShownFor===undefined||sideShownFor===before))sideTabs.set(before,id);show();});return;}
  show();
 }
 /** 14.10 (an earlier pass): opened again on this tab, the panel shows a fresh conversation unless its chat still runs (the toggle's resume rule). It was told so only
  *  on the way in, and the pane slid in still showing the chat it had left, then swapped to the new one in mid-slide (a real window, frames at 90 and 160 ms). So the
  *  hidden view is put on the fresh conversation as soon as the close has landed: a reopen then shows its final content from its first frame. Never while it is on
  *  screen (a reopen during the close, a chat page, Settings), and never for a chat that still runs (that one is resumed). */
 let freshTimer=null;
 function freshenAfterClose(chatId){
  let running=false;try{running=Boolean(chatId&&agent&&typeof agent.liveRunsOfChat==='function'&&agent.liveRunsOfChat(chatId).length>0);}catch{running=false;}
  if(freshTimer)clearTimeout(freshTimer);freshTimer=null;
  if(running)return;
  const until=Date.now()+3000;
  const check=()=>{
   freshTimer=null;
   if(disposed||!live()||sideShown()||surface!=='side'||shownNow())return;
   if(sideMoving()){if(Date.now()<until)freshTimer=setTimeout(check,40);return;}
   sideShownFor=null; // the view now holds no tab's chat: nothing is saved from it for a tab
   shell({type:'new-chat'});
  };
  freshTimer=setTimeout(check,40);
 }
 /** Takes `tabId` out of the side panel's map (× / the toolbar on that tab). */
 function unbind(tabId){
  const leaving=Boolean(tabId)&&tabId===activeTab()&&sideShown()&&!sidePrep()&&slideMs()>0&&live(),rect=leaving?(sideMoving()?sideMotion.rect:sideRect()):null;
  const wasChat=tabId?sideTabs.get(tabId):null;
  if(!tabId||!sideTabs.delete(tabId))return false;
  if(wasChat)closedSide.set(tabId,wasChat);
  if(tabId===activeTab())freshenAfterClose(wasChat);
  if(leaving&&rect){if(sidePrep())sideMotion=null;runSideMotion(0,tabId,rect);pushState();syncShown();return true;} // UI-10: the pane leaves on the slide, the page grows back with it
  if(sidePrep())sideMotion=null;
  relayout();pushState();syncShown();
  return true;
 }
 /** The window comes to the front for a reveal (a notification click from another app, a hand-off). */
 function raiseWindow(){try{const win=window();if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus();}}catch{/* gone */}}

 /** The view exists (created and loaded) without opening the side panel: the chat page shows it by itself. */
 let closeHooked=false,openingQuiet=false;
 /* A view made for a resting pointer (warm, below) and not used goes again after WARM_KEEP_MS: its process and page, about 200 MB, are not left lying around for a hover. Used: a door asked
    for the view (every ensureView but warm's own, bind), or it was on screen. A used view stays for the session, as it always did. */
 const WARM_KEEP_MS=Number(opts&&opts.warmKeepMs)>0?Number(opts.warmKeepMs):30*1000;
 function markUsed(){viewUsed=true;if(warmTimer){clearTimeout(warmTimer);warmTimer=null;}}
 function dropUnused(mine,why){
  if(disposed||!mine||view!==mine||viewUsed||opening)return false;
  if(shownNow()||sideTabs.size>0||handoff.size>0)return false; // in use after all: it stays
  if(warmTimer){clearTimeout(warmTimer);warmTimer=null;}
  view=null;surfaceKey='';
  try{const win=window();if(win&&!win.isDestroyed())win.contentView.removeChildView(mine);}catch{/* the window is going */}
  try{if(!mine.webContents.isDestroyed())mine.webContents.close({waitForBeforeUnload:false});}catch{/* gone */}
  log('the chat\'s view made for a resting pointer was let go:',why);
  return true;
 }
 function keepWarmFor(mine){
  if(warmTimer)clearTimeout(warmTimer);
  warmTimer=setTimeout(()=>{warmTimer=null;dropUnused(mine,'not pressed in time');},WARM_KEEP_MS);
  if(warmTimer&&typeof warmTimer.unref==='function')warmTimer.unref();
 }
 /* `quiet` (warm, below: a pointer resting on the chat's button): the same single start, but one that fails says nothing; a press that joined it and saw it fail starts once more itself, so the error is the press's to show, as always. */
 async function ensureView(o){
  const quiet=Boolean(o&&o.quiet);
  if(disposed)throw new Error('COMPOSER_UNAVAILABLE');
  if(!quiet)markUsed();
  if(opening&&openingQuiet&&!quiet){await opening;return view?true:ensureView();} // a press while the view is being made for a pointer waits for it as for its own start (the view exists from the moment its page begins to load)
  if(view)return true;
  if(opening){await opening;return Boolean(view);}
  openingQuiet=quiet;viewUsed=!quiet;
  opening=(async()=>{
   try{
    const a=await ensure();
    const win=window();
    if(disposed||!win||win.isDestroyed())return false;
    view=createView(a);
    win.contentView.addChildView(view);
    view.setVisible(false);
    if(!closeHooked){closeHooked=true;win.once('closed',()=>panel.dispose());}
    if(process.env.ACIRA_AGENT_DEVTOOLS==='1')view.webContents.once('did-finish-load',()=>{try{view.webContents.openDevTools({mode:'detach'});}catch{/* gone */}});
    await view.webContents.loadURL(PANEL_URL);
    /* 14.10: a new page knows no surface: what a layout pass sent while it loaded (or what the previous view was told before an OFF and ON) is sent again, and its first reports never rebind the Acira tab (as after a crash's reload) */
    surfaceKey='';reloadingUntil=Date.now()+8000;
    relayout();pushState();syncShown();
    return true;
   }catch(error){
    // 14.10 (architecture review): a page that did not load left the view attached and blank, and ensureView() said yes for good (a blank panel until a restart): it is taken
    // away, so the next door makes a fresh one
    const dead=view;
    if(dead){view=null;surfaceKey='';try{const win=window();if(win&&!win.isDestroyed())win.contentView.removeChildView(dead);}catch{/* the window is going */}try{if(!dead.webContents.isDestroyed())dead.webContents.close();}catch{/* gone */}}
    if(quiet)log('the chat was not made ready ahead of the press:',error&&error.message);else failed(error);
    return false;
   }
   finally{opening=null;openingQuiet=false;}
  })();
  return opening;
 }

 /** Whether the person on screen uses the chat: an AI is connected (a provider, or a coding agent that is ready), or this profile has a chat. Asked of the running core only (the same two
  *  questions the New Tab box asks every few seconds, and the chat list); what cannot be read counts as no. */
 async function usesChat(a){
  try{const list=await a.invoke('providers.list');if(Array.isArray(list)&&list.length>0)return true;}catch{/* unknown */}
  try{if(await codingAgentReady(a))return true;}catch{/* unknown */}
  try{let profileId;try{profileId=panel.profileId();}catch{profileId=undefined;}const chats=await a.invoke('chats.list',undefined,profileId?{profileId}:undefined);return Array.isArray(chats)&&chats.length>0;}catch{return false;}
 }

 /** Page, side or settings, and which chat page tab: told to the app once per change (it lays itself out for the surface and shows that tab's chat).
  *  'settings' (96 §4.9, helper H3): the view draws only the rows of the Acira Settings section `section` over the browser's own Settings page. */
 function setSurface(kind,tabId,section,pageWords){
  const key=kind+':'+(tabId||'')+':'+(section||'');
  if(key===surfaceKey||!view)return;
  surfaceKey=key;surface=kind;pageTab=kind==='page'?tabId||null:null;
  // 99 §26.2 (B6): a typed acira://chat in a window that already has an Acira tab is de-duplicated; an Acira tab brought back (restore, pin, Undo) shows its own chat again
  hookHost();
  if(kind==='page'&&tabId){if(dedupeTyped(tabId))return;if(!chatTabs.has(tabId)){const saved=savedChatOf(tabId);if(saved){chatTabs.set(tabId,saved);expectChat.add(tabId);}}lastAciraTab=tabId;}
  if(coverNow!=='solid'){coverJob++;coverNow='solid';void askCover(true,0);} // the side pane begins solid again when it comes back
  try{view.setBackgroundColor(kind==='page'||kind==='settings'?'#00000000':sideGround());}catch{/* older Electron */}
  if(kind==='page'&&groundColor&&visiblePages()>0)solidUntilAlone(key); // from beside a page to full screen: the page leaves a moment after the chat has its size
  const chatId=pageTab?chatTabs.get(pageTab)||null:null,from=kind==='page'?arrival:'';arrival='';
  /* A3-34: the page's title, lede and row go in THIS message, so the view draws the right title in its first picture and nothing waits for a second read */shell(kind==='settings'?{type:'surface',value:kind,chatId:null,section:section||null,...(pageWords&&pageWords.title?{title:pageWords.title}:{}),...(pageWords&&pageWords.lede?{lede:pageWords.lede}:{}),...(pageWords&&pageWords.anchor?{anchor:pageWords.anchor}:{})}:{type:'surface',value:kind,chatId,...(from?{from}:{})});
  if(kind==='page'&&chatId)shell({type:'open-chat',chatId});
  else if(kind==='page'&&pageTab&&freshPages.delete(pageTab))shell({type:'new-chat',force:true}); // problem 2: its chat was deleted: a fresh chat, never the one the view showed elsewhere
  if(kind==='page')watchArrival(pageTab); // problem 10 (QA, ACIRA_QA_VIEW_LOG=1): the arrival should be over 2 s later
  if(kind==='page'&&live())view.webContents.focus();
  noteAciraTabs();
 }

 /** The chat the app shows right now (window.__aciraViewing), or null. */
 async function shownChat(){
  if(!live())return null;
  try{const id=await Promise.race([view.webContents.executeJavaScript('window.__aciraViewing||null',false),new Promise(resolve=>setTimeout(()=>resolve(null),400))]);return typeof id==='string'&&id?id:null;}catch{return null;}
 }

 // ---- 99 §26.2 "One Acira tab": one reusable Acira tab per window (B6) ---------------------------------------------------------------------------------
 // Every door (a chat row, Review, "Go to chat", a notification, the Continue strip, "Open as page", aciraAgentic.showChat -> revealRun) RE-TARGETS this window's Acira tab:
 // it comes forward and switches to that chat in place; with none, an empty New Tab in front becomes it; otherwise ONE Acira tab opens right of the active tab. A question
 // typed in a New Tab (box or address bar, BOX-7) turns THAT tab into an Acira tab: the person made it. A typed `acira://chat` is de-duplicated. The chat id is saved with
 // the tab (agent store, by tab id), so a restored, pinned or undone-close Acira tab comes back with its chat. Closing the Acira tab closes a view, never a chat: the first
 // time, the next Acira view says once "The chat is still in Chats".
 const CHAT_TABS_KEY='acira.chatTabs',CHATS_HINT_KEY='acira.chatsHintShown',CHAT_ID=/^[A-Za-z0-9_-]{1,120}$/;
 const ALL_CHATS='all-chats'; // B10's doors: "All chats" (never a chat id)
 let allChatsAt=0;
 /** {type:'all-chats'} to the agent view: now, and again as it finishes loading (a message sent before the app listens is lost; opening the list twice is harmless). */
 function sendAllChats(){
  const at=allChatsAt;if(!at)return;
  const send=()=>{if(allChatsAt===at&&live()&&(pageTab||chatTabNow()))shell({type:'all-chats'});};
  send();
  for(const ms of [400,1500])setTimeout(send,ms).unref?.();
  setTimeout(()=>{if(allChatsAt===at)allChatsAt=0;},1600).unref?.();
 }
 const expectChat=new Set(); // tabs a door turned into an Acira tab (never de-duplicated)
 let knownAciraTabs=new Set(),hintPending=false,hooked=null,lastAciraTab=null,pendingSplit=null;
 const agentSettings=()=>{try{return agent&&agent.store&&agent.store.settings&&typeof agent.store.settings.get==='function'?agent.store.settings:null;}catch{return null;}};
 const behaviourOf=key=>{try{return agent&&agent.host&&typeof agent.host.behaviour==='function'?agent.host.behaviour(key):undefined;}catch{return undefined;}};
 function savedChatOf(tabId){
  const s=agentSettings();if(!s||!tabId)return null;
  try{const map=s.get(CHAT_TABS_KEY,{}),id=map&&typeof map==='object'?map[tabId]:null;return typeof id==='string'&&CHAT_ID.test(id)?id:null;}catch{return null;}
 }
 /** TABCHAT1: the chats that have had a chat page tab (any way: made for their group, opened by the person, switched to). The group's own chat tab is made only for a chat that never had one, so a tab the person closed stays closed (also across restarts). */
 const CHAT_TAB_MADE_KEY='acira.chatTabMade';
 function chatTabMadeBefore(chatId){const s=agentSettings();if(!s)return false;try{const map=s.get(CHAT_TAB_MADE_KEY,{});return Boolean(map&&typeof map==='object'&&map[chatId]);}catch{return false;}}
 function markChatTabMade(chatId){
  const s=agentSettings();if(!s)return;
  try{const map=s.get(CHAT_TAB_MADE_KEY,{}),next=map&&typeof map==='object'&&!Array.isArray(map)?{...map}:{};if(next[chatId])return;next[chatId]=Date.now();const keys=Object.keys(next);for(const k of keys.slice(0,Math.max(0,keys.length-400)))delete next[k];s.set(CHAT_TAB_MADE_KEY,next);}
  catch(error){log('chat tab mark not saved:',error&&error.message);}
 }
 /** The short word on the chat tab of a chat's group (the group's head already carries the task's name), in the interface language. */
 function chatTabWord(){try{return String(require('../tm.cjs').tm('agent.chatTab.name')||'Chat').slice(0,40);}catch{return 'Chat';}}
 /** TABCHAT1: is this tab (one of this window's) in a tab group of the agent (a group that carries a chat's mark)? Such a tab is a chat's own tab: the doors never switch it to another chat. */
 function inAgentGroup(tab){
  try{if(!tab||!tab.group||!adapter)return false;return(adapter.state().tabGroups||[]).some(g=>g.agent&&g.name===tab.group&&g.browserProfileId===tab.browserProfileId&&(g.workspaceId??'')===(tab.workspaceId??''));}catch{return false;}
 }
 /** The word the tab carries while it sits in the group of the chat it shows (else ''): its title stays that word, whatever the chat is called. */
 function ownGroupWord(tabId){
  try{
   const chatId=chatTabs.get(tabId);if(!chatId||!adapter)return '';
   const st=adapter.state(),tab=(st.tabs||[]).find(t=>t.id===tabId);if(!tab||!tab.group)return '';
   const group=(st.tabGroups||[]).find(g=>g.name===tab.group&&g.browserProfileId===tab.browserProfileId&&(g.workspaceId??'')===(tab.workspaceId??''));
   return group&&group.agent&&group.agent.chatId===chatId?chatTabWord():'';
  }catch{return '';}
 }
 /** Every chat tab of this window that sits in its own chat's group wears the word (a tab that joined, a restored one, a changed language). */
 function labelChatTabs(){
  if(!adapter)return;
  for(const tabId of chatTabs.keys()){
   const word=ownGroupWord(tabId);if(!word)continue;
   try{const tab=(adapter.state().tabs||[]).find(t=>t.id===tabId);if(tab&&tab.title!==word)adapter.dispatch({type:'tab.chatTitle',id:tabId,title:word});}catch(error){log('chat tab label not set:',error&&error.message);}
  }
 }
 /**
  * TABCHAT1 (founder, 16 Dec): the chat's own tab, made when its group is made (browser-host.cjs groupTabs asks every window; only the window that holds the group answers). It opens in the BACKGROUND: nothing is selected, no view
  * or focus moves, the New Tab the person is on and its side panel stay as they are; the host then puts it first in the group. Only for a chat that never had a chat tab here (the person may have closed it: it stays closed).
  */
 function makeChatTabFor(chatId,o){
  if(disposed||!adapter||!o||o.adapter!==adapter||typeof chatId!=='string'||!CHAT_ID.test(chatId)||chatId===ALL_CHATS)return null;
  if(chatTabMadeBefore(chatId))return null;
  try{
   const st=adapter.state(),before=new Set((st.tabs||[]).map(t=>t.id));
   const action={type:'tab.new',url:'acira://chat',background:true};
   if(typeof o.afterTabId==='string'&&before.has(o.afterTabId))action.afterId=o.afterTabId;
   if(typeof o.profileId==='string'&&o.profileId)action.browserProfileId=o.profileId;
   if(typeof o.workspaceId==='string'&&o.workspaceId)action.workspaceId=o.workspaceId;
   adapter.dispatch(action);
   const made=(adapter.state().tabs||[]).find(t=>!before.has(t.id)&&CHAT_PAGE.test(String(t.url||'')));
   if(!made)return null;
   setChatTab(made.id,chatId);
   try{adapter.dispatch({type:'tab.chatTitle',id:made.id,title:chatTabWord()});}catch{/* the title stays the browser's own */}
   return made.id;
  }catch(error){log('chat tab not made:',error&&error.message);return null;}
 }
 /** The chat of an Acira tab, remembered with the tab (by its id: session restore, pin and Undo of a close keep the id). */
 function setChatTab(tabId,chatId){
  if(!tabId||typeof chatId!=='string'||!CHAT_ID.test(chatId))return;
  const moved=chatTabs.get(tabId)!==chatId;
  chatTabs.set(tabId,chatId);expectChat.add(tabId);freshPages.delete(tabId);
  // R101 UI-6 (N3): a forked chat's tab joins its parent chat's group (the core says whose fork a chat is: agent.forkOf; the host puts the tab in the parent's group when that group exists)
  // R101 UI-4 (4.1): a chat tab that takes a chat whose group already exists joins it (the group is made by the chat's first page, which may be before the person opens the chat page)
  if(moved){try{if(agent&&agent.host&&typeof agent.host.groupChatTab==='function')agent.host.groupChatTab(chatId);}catch(error){log('chat tab not grouped:',error&&error.message);}}
  if(moved){try{const parent=agent&&typeof agent.forkOf==='function'?agent.forkOf(chatId):'';if(parent&&agent.host&&typeof agent.host.groupForkTab==='function')agent.host.groupForkTab(tabId,parent);}catch(error){log('fork tab not grouped:',error&&error.message);}}
  // UX pass FA (U2-16): the tab strip's lights name the chat each Acira tab holds (agent-main tabsFor); when a tab takes another chat the chrome hears it now, not at the next run event
  if(moved){const t=setTimeout(()=>{try{if(!disposed&&agent&&typeof agent.badgeOf==='function')panel.chromeState(agent.badgeOf(panel));}catch{/* chrome closing */}},0);if(t.unref)t.unref();}
  markChatTabMade(chatId);
  const s=agentSettings();if(!s)return;
  try{const map=s.get(CHAT_TABS_KEY,{}),next=map&&typeof map==='object'&&!Array.isArray(map)?{...map}:{};if(next[tabId]===chatId)return;delete next[tabId];next[tabId]=chatId;const keys=Object.keys(next);for(const k of keys.slice(0,Math.max(0,keys.length-200)))delete next[k];s.set(CHAT_TABS_KEY,next);}
  catch(error){log('chat tab not saved:',error&&error.message);}
 }
 const isChatTab=t=>Boolean(t)&&CHAT_PAGE.test(String(t.url||''));
 const isEmptyNewTab=t=>Boolean(t)&&!t.privacy&&/^(?:acira:\/\/new\/?|about:blank|)$/i.test(String(t.url||''));
 /** This window's Acira tab: the one in front if it is one, else the last one a door used, else the first. */
 function aciraTabOf(except){
  const st=adapter.state(),list=(st.tabs||[]).filter(t=>isChatTab(t)&&t.id!==except&&!handoff.has(t.id)&&!inAgentGroup(t)); // TABCHAT1: a chat's own tab in its group is never switched to another chat by a door
  return list.find(t=>t.id===st.activeTabId)||list.find(t=>t.id===lastAciraTab)||list[0]||null;
 }
 /** The chat a visible, focused Acira view of this window shows right now ("read" for the sweep of Acira's pages), or null. */
 function viewedChat(){
  if(disposed){try{if(unregisterHooks)unregisterHooks();}catch{/* gone */}unregisterHooks=null;return null;}
  try{
   if(!shownNow())return null;
   const win=window();if(!win||win.isDestroyed()||!win.isFocused())return null;
   if(surface==='page'&&pageTab)return chatTabs.get(pageTab)||null;
   if(surface==='side'){const tab=activeTab();return tab?sideTabs.get(tab)||null:null;}
  }catch{/* closing */}
  return null;
 }
 /** Once per agent: the host learns what this window shows (read), reads the Behaviour rows, and tells run states (a split held back until Run). */
 function hookHost(){
  const host=agent&&agent.host;if(!host||hooked===agent)return;
  hooked=agent;
  try{if(typeof host.setSettings==='function'&&agentSettings())host.setSettings(agentSettings());}catch{/* no settings */}
  // Round 101 (I3): which tab holds which chat, so a chat's tab can join its group
  try{if(typeof host.addChatTabs==='function'){const off=host.addChatTabs(()=>panel.chatPages());const prev=unregisterHooks;unregisterHooks=()=>{try{off();}catch{}if(prev)prev();};}}catch{/* older host */}
  try{if(typeof host.addChatTabMaker==='function'){const off=host.addChatTabMaker(makeChatTabFor);const prev=unregisterHooks;unregisterHooks=()=>{try{off();}catch{}if(prev)prev();};}}catch{/* older host */}
  try{if(typeof host.addViewer==='function'){const off=host.addViewer(viewedChat);const prev=unregisterHooks;unregisterHooks=()=>{try{off();}catch{}if(prev)prev();};}}catch{/* older host */}
  try{if(typeof host.onWorkingTab==='function'){const off=host.onWorkingTab(move=>{panel.followWorking(move);});const prev=unregisterHooks;unregisterHooks=()=>{try{off();}catch{}if(prev)prev();};}}catch{/* older host */}
  // FOLLOW2: a tab the agent holds changed address (committed) or title: the panel's tab list and its "Working on <site>" line follow at once (the host raises it only for committed changes, not a #hash)
  try{if(typeof host.onTabAddress==='function'){const off=host.onTabAddress(e=>{if(e&&typeof e.tabId==='string')shell({type:'tab-address',tabId:e.tabId,url:String(e.url||'').slice(0,2048),title:String(e.title||'').slice(0,300)});});const prev=unregisterHooks;unregisterHooks=()=>{try{off();}catch{}if(prev)prev();};}}catch{/* older host */}
  try{if(typeof host.onRunState==='function'){const off=host.onRunState((_runId,state)=>{if(pendingSplit&&(state==='running'||state==='planning'))setTimeout(retrySplit,0);});const prev=unregisterHooks;unregisterHooks=()=>{try{off();}catch{}if(prev)prev();};}}catch{/* older host */}
 }
 let unregisterHooks=null;
 const LATE_SPLIT_MS=60*1000;
 function retrySplit(){
  const held=pendingSplit;if(!held||disposed)return;
  const state=agent&&agent.host&&typeof agent.host.runStateOfTab==='function'?agent.host.runStateOfTab(held.tabId):undefined;
  if(state==='awaiting_rules')return; // still on the plan card
  pendingSplit=null;
  if(Date.now()-held.at<LATE_SPLIT_MS&&(pageTab||chatTabNow())===held.chatTab)panel.sideBySide(held.tabId); // UXB1 b3: a split that was wanted but held back opens by itself only within 60 s of being asked for
 }
 /** An Acira split may open by itself only after Run (PLAN-2: no split and no focus change while the plan card waits), and never for Acira's own pages in the One Acira tab
  *  layout (they are watched from the chat's live page card); the site a task started on, or "Acira pinned beside your pages", may split. */
 function autoSplitAllowed(siteTabId,chatTab){
  const host=agent&&agent.host;if(!host)return true;
  const state=typeof host.runStateOfTab==='function'?host.runStateOfTab(siteTabId):undefined;
  if(state==='awaiting_rules'){pendingSplit={tabId:siteTabId,chatTab,at:Date.now()};return false;}
  if(typeof host.isAgentPage==='function'&&host.isAgentPage(siteTabId)&&behaviourOf('behaviour.layout')!=='pinned')return false;
  return true;
 }
 /** Closing the Acira tab closes a view, never a chat: the first time ever, the next Acira view on screen says so once (the agent view shows it as a quiet line). */
 function noteAciraTabs(){
  if(!adapter)return;
  let now;try{now=new Set((adapter.state().tabs||[]).filter(isChatTab).map(t=>t.id));}catch{return;}
  for(const id of knownAciraTabs)if(!now.has(id)&&!hintPending){const s=agentSettings();try{if(s&&s.get(CHATS_HINT_KEY,false)!==true)hintPending=true;}catch{/* unreadable: no hint */}}
  knownAciraTabs=now;
  if(hintPending&&live()&&shownNow()&&(surface==='page'||surface==='side')){
   hintPending=false;
   try{const s=agentSettings();if(s)s.set(CHATS_HINT_KEY,true);}catch{/* shown once anyway */}
   shell({type:'pages-hint',hint:'chats'});
  }
 }
 /** For the chrome's hooks (tab menu "Keep as tab", group menu "Close Acira's pages"): this window's open Acira pages and its Acira group. */
 function pagesState(){
  try{const host=agent&&agent.host;if(!host||!adapter||typeof host.agentPagesIn!=='function')return{};return{agentPages:host.agentPagesIn(adapter),agentGroup:host.agentGroupIn(adapter),...(typeof host.agentGroupsIn==='function'?{agentGroups:host.agentGroupsIn(adapter)}:{}),/* R101 UI-4 (4.3): the chat tabs of this window that show a fork: the chrome draws the fork glyph after their title */forkTabs:[...chatTabs].filter(([,chatId])=>{try{return Boolean(agent&&typeof agent.forkOf==='function'&&agent.forkOf(chatId));}catch{return false;}}).map(([tabId])=>tabId).slice(0,24)};}catch{return{};}
 }
 /** A tab of THIS window (a page of another window is never driven from here). */
 const inThisWindow=tabId=>{try{const host=agent&&agent.host,owner=host&&typeof host.windowOfTab==='function'?host.windowOfTab(tabId):null,win=window();return Boolean(owner)&&owner===win;}catch{return false;}};
 const PAGE_TAB=/^[\w:.-]{1,100}$/;
 /** "Open the page" (a sign-in, 2FA or CAPTCHA step the run stopped before) and "Watch beside": the page beside the chat in the split, or selected outright when the window is too narrow. */
 /** UX1 A (founder, 11 Dec: "Watch beside: open the page directly in the main screen ... just for visuals"): the chat is docked beside the tab the person is on (the side panel, e.g. over an empty New Tab) and the agent's page is
  *  another tab. Showing that page must not take the chat away: the side panel is bound to the page as well (the same chat, the browser's own slide-in), so the page fills the main area with the chat beside it.
  *  Nothing of the person's is touched: the tab they came from keeps its own binding and stays where it is in the strip; no tab is made or closed. */
 function dockBeside(siteTabId){
  try{
   const from=activeTab(),chatId=from?sideTabs.get(from):null;
   if(!chatId||from===siteTabId||sideTabs.has(siteTabId)||!adapter)return false;
   const tab=(adapter.state().tabs||[]).find(t=>t.id===siteTabId);
   if(!tab||!/^https?:/i.test(String(tab.url||'')))return false;
   return bind(siteTabId,chatId);
  }catch(error){log('docking the chat beside the page failed:',error&&error.message);return false;}
 }
 async function showPage(tabId,focus){
  const host=agent.host;
  const split=(pageTab||chatTabNow())?panel.sideBySide(tabId,{user:true}):false;
  if(!split&&surface==='side')dockBeside(tabId);
  if(focus||!split){try{await host.activateTab(tabId,{user:true});}catch(error){log('show page failed:',error&&error.message);return false;}}
  return true;
 }
 /**
  * SHOP6: "Open <site>" on a finished task's refusal line (the site did not let the agent in; the person may pass its check themselves): the TASK'S tab when it still exists and is still on that site, else the person's OWN new tab
  * (a normal tab, never the agent's) on the address the task tried, in the background right of the active tab; then the same showPage as Watch beside / Open the page: the chat beside it (the browser's split or the same chat on the
  * site's own side panel, nothing when the person closed the panel on purpose, the tab selected outright when the window is too narrow). Only http(s), no credentials, only the site the line names. agent-main checked the click.
  */
 async function openSiteTab(r){
  const site=typeof r.site==='string'&&/^[A-Za-z0-9.-]{1,253}$/.test(r.site)?r.site.toLowerCase().replace(/^www\./,''):'';
  if(!site||!adapter)return{ok:false};
  const sameSite=u=>{try{const h=new URL(String(u)).hostname.toLowerCase().replace(/^www\./,'');return h===site||h.endsWith('.'+site);}catch{return false;}};
  const tabs=()=>adapter.state().tabs||[];
  const tabId=typeof r.tabId==='string'&&PAGE_TAB.test(r.tabId)?r.tabId:'';
  if(tabId&&inThisWindow(tabId)&&tabs().some(t=>t.id===tabId&&!t.privacy&&/^https?:/i.test(String(t.url||''))&&sameSite(t.url)))return{ok:await showPage(tabId,true),tabId};
  let parsed;try{parsed=new URL(String(r.url));}catch{return{ok:false};}
  if(!/^https?:$/.test(parsed.protocol)||parsed.username||parsed.password||String(r.url).length>2048||!sameSite(parsed.href))return{ok:false};
  const before=new Set(tabs().map(t=>t.id)),st=adapter.state(),active=tabs().find(t=>t.id===st.activeTabId);
  adapter.dispatch({type:'tab.new',url:parsed.href,background:true,...(active&&!active.privacy?{afterId:active.id}:{})});
  const made=tabs().find(t=>!before.has(t.id));
  if(!made)return{ok:false};
  return{ok:await showPage(made.id,true),tabId:made.id};
 }
 /** A tab the person TYPED acira://chat into while this window already has an Acira tab: that tab comes forward, the typed one goes back to a New Tab. True when it did. */
 function dedupeTyped(tabId){
  if(!adapter||!tabId||expectChat.has(tabId)||chatTabs.has(tabId)||handoff.has(tabId)||savedChatOf(tabId))return false;
  // TABCHAT-REAL (REAL49, restart with two chat tabs): a chat tab in a chat's own group is that chat's tab, not a typed one, and while the saved chats cannot be read (the start of the app) nothing can be told to be typed: the second restored chat tab went back to a New Tab otherwise
  if(!agentSettings())return false;
  try{if(inAgentGroup((adapter.state().tabs||[]).find(t=>t.id===tabId)))return false;}catch{/* unreadable: decided below */}
  const other=aciraTabOf(tabId);if(!other)return false;
  try{adapter.dispatch({type:'tab.navigate',url:'acira://new',tabId});adapter.dispatch({type:'tab.select',id:other.id});}catch(error){log('acira://chat de-duplication failed:',error&&error.message);return false;}
  lastAciraTab=other.id;surfaceKey='';relayout();
  return true;
 }

 /** The ordinary web page an address-bar request was typed on (the request's tab, else the active one), or null (the New Tab, a chat page, anything else). */
 function omniSiteTab(asked){
  try{
   const id=typeof asked.tab_id==='string'&&asked.tab_id?asked.tab_id:activeTab();
   const tab=adapter&&id?(adapter.state().tabs||[]).find(t=>t.id===id):null;
   return tab&&/^https?:/i.test(String(tab.url||''))?id:null;
  }catch{return null;}
 }

 /**
  * Show `chatId` in an Acira tab of this window. `inTab`: the New Tab the person typed in becomes it. Otherwise (a door) this window's Acira tab comes forward and switches to
  * the chat in place; with none, the empty New Tab in front becomes it; else ONE new Acira tab opens right of the active tab.
  * opts.typed (address bar, BOX-7): a New Tab in front becomes the chat even when another Acira tab exists. opts.fresh: "Open in new tab" (an explicit second Acira tab).
  */
 function openChatTab(chatId,inTab,opts){
  if(!adapter)return null;
  const o=opts&&typeof opts==='object'?opts:{};
  const st=adapter.state(),tabs=st.tabs||[],active=tabs.find(t=>t.id===st.activeTabId)||null;
  let tabId=typeof inTab==='string'&&inTab?inTab:null;
  if(!tabId&&o.typed&&isEmptyNewTab(active))tabId=active.id;
  const home=!tabId&&!o.fresh?aciraTabOf():null;
  if(tabId){
   if(chatId)setChatTab(tabId,chatId);else expectChat.add(tabId);
   adapter.dispatch({type:'tab.navigate',url:'acira://chat',tabId});
  }else if(home){
   tabId=home.id;
   if(chatId)setChatTab(tabId,chatId);
   if(st.activeTabId!==tabId)adapter.dispatch({type:'tab.select',id:tabId});
  }else if(!o.fresh&&isEmptyNewTab(active)){
   tabId=active.id;
   if(chatId)setChatTab(tabId,chatId);else expectChat.add(tabId);
   adapter.dispatch({type:'tab.navigate',url:'acira://chat',tabId});
  }else{
   const before=new Set(tabs.map(t=>t.id));
   adapter.dispatch({type:'tab.new',url:'acira://chat',...(active&&!active.privacy?{afterId:active.id}:{})});
   const made=(adapter.state().tabs||[]).find(t=>!before.has(t.id)&&CHAT_PAGE.test(String(t.url||'')));
   tabId=made?made.id:null;
   if(tabId){if(chatId)setChatTab(tabId,chatId);else expectChat.add(tabId);}
  }
  if(tabId){
   lastAciraTab=tabId;
   // 26.6 "Acira pinned beside your pages": the Acira tab is pinned (the browser's own Pin)
   try{const t=(adapter.state().tabs||[]).find(x=>x.id===tabId);if(t&&!t.pinned&&behaviourOf('behaviour.layout')==='pinned')adapter.dispatch({type:'tab.pin',id:tabId});}catch{/* not pinned */}
  }
  surfaceKey='';relayout();
  return tabId;
 }

 const panel={
  get contents(){return view?view.webContents:undefined;},
  window,context,navigate,
  appearance:tone,
  attach,
  /** Toolbar badge to this window's chrome (opts.browser.chromeState, or the older opts.agenticState): {running, awaiting, liveTotal, side, panelInset, tabs}. `side`: the side panel is shown for the
   *  ACTIVE tab (the toolbar button's pressed state); `liveTotal`: runs + waits in every window (the presence menu's "Stop all tasks" appears from 2); panelInset is the width in px the
   *  side panel takes from the right of the page area (0 when it is closed or hidden), so a page the chrome itself draws (the New Tab page) can leave room for it. */
  chromeState(next){lastCounts={...next};lastSide=sideShown()&&!sidePrep();try{if(agent&&agent.host&&typeof agent.host.groupChatTab==='function')for(const chatId of new Set(chatTabs.values()))agent.host.groupChatTab(chatId);labelChatTabs();}catch(error){log('chat tab not grouped:',error&&error.message);}try{followDriven(next&&next.tabs);}catch(error){log('split follow failed:',error&&error.message);}try{hookHost();noteAciraTabs();}catch(error){log('acira tab check failed:',error&&error.message);}const send=(browser&&typeof browser.chromeState==='function')?browser.chromeState:agenticState;if(typeof send==='function')send({...next,enabled:agentSwitch.enabled(),...(typeof agentSwitch.policyMissing==='function'&&agentSwitch.policyMissing()?{policyMissing:agentSwitch.policyMissing()}:{}),liveTotal:Number.isFinite(next&&next.liveTotal)?next.liveTotal:(Number(next&&next.running)||0)+(Number(next&&next.awaiting)||0),side:lastSide,panelInset:inset,...(typeof modelMissing==='boolean'?{noModel:modelMissing}:{}),aiRev,...pagesState()});},
  /** "Open as page" (true): the chat on screen moves to a chat page tab. "Open beside pages" (false, from a chat page): the side panel opens with that
   *  chat beside the last web page of the window. (The old full-width overlay is retired: the chat page is the full surface.) */
  expand(value){
   if(value){
    const tab=activeTab();
    void shownChat().then(id=>{if(tab)sideTabs.delete(tab);if(id)panel.showChatPage(id);else openChatTab(null,null);}); // a chat that already has its page goes back to that tab (H3: no second tab for one chat); it leaves the side panel it came from
    return;
   }
   const chatId=pageTab?chatTabs.get(pageTab)||null:null;
   const tabs=adapter?(adapter.state().tabs||[]):[];
   const site=[...tabs].reverse().find(t=>/^https?:/i.test(String(t.url||'')));
   if(!site||!adapter)return; // no web page to open it beside
   adapter.dispatch({type:'tab.select',id:site.id});
   bind(site.id,chatId);
   if(chatId)shell({type:'open-chat',chatId});
  },
  /** shell.expand {openSettings: pageId}: every in-chat "Settings ›" / "Change rule" link lands on Settings > Acira (98 D13). */
  /** PAY5: at 'plan' = "See plans": the Plan section is not the first on its page, so the view is told the row (as for a search result), whether the page is being opened now or already open. */
  openSettings(pageId,at){
   if(at==='plan'&&pageId==='model'){
    slotAsk={section:'model',anchor:'settings-section-plan',until:Date.now()+8000};
    if(settingsSlot&&settingsSlot.section==='model'&&live()){settingsSlot.anchor=slotAsk.anchor;shell({type:'settings-page',section:'model',title:settingsSlot.title,lede:settingsSlot.lede,anchor:settingsSlot.anchor});}
   }
   return openSettingsPage(pageId);},
  /** shell.expand {ground:'#rrggbb'}: the side surface's ground, reported by the panel from its own --surface (replaces the hard-coded tones). Validated; never anything else. */
  setGround(color){
   if(typeof color!=='string'||!HEX6.test(color))return false;
   groundColor=color.toLowerCase();
   try{if(view&&surface==='side'&&(coverNow==='solid'||coverNow==='closing'))view.setBackgroundColor(groundColor);}catch{/* older Electron */} // see-through at rest: the frame is the ground
   groundReported();
   coverNo={key:'',times:0};syncCover(); // build 36: the page has just put a look on, so it is asked anew; a report that came after the pane had landed was followed by no placement and left it flat
   return true;
  },
  /** The app tells which chat it shows; on a chat page that chat belongs to the tab (a new chat started there stays with the tab); beside a page it belongs to the side panel of the active tab. */
  showing(chatId,title){
   if(typeof chatId!=='string'||!chatId)return;
   if(surface==='side'){
    const tab=activeTab(),bound=tab&&sideTabs.has(tab)?sideTabs.get(tab):null;
    // F4 (D17): the view switched chats by itself (it follows the run that drives this tab, or reloaded on a fresh chat): the tab keeps the chat it was asked in, and the view goes back to it. An approval of another chat
    // reaches the person through the presence (lights, banner, notification), never by swapping the panel.
    if(bound&&bound!==chatId&&!swapDeliberate(chatId)){if(live())shell({type:'open-chat',chatId:bound});return;}
    if(tab&&sideTabs.has(tab)&&bound!==chatId)sideTabs.set(tab,chatId);
    return;
   }
   if(surface!=='page'||!pageTab)return;
   // TABCHAT-REAL: a chat page that was brought back (restart, crash, undo, moved window) loads on a fresh chat first and reports it before it has taken the chat it was asked to open: the tab keeps the chat it is bound to
   // (the saved one), and the view goes back to it. A swap the person made in the view (an input there after the last tab switch) or one main asked for (open-chat) is still taken.
   // Three times per tab and bound chat at most: a chat deleted elsewhere would otherwise send the view back to it for ever; the fourth fresh chat is taken. The mark is cleared when the view shows the bound chat.
   {const bound=chatTabs.get(pageTab)||savedChatOf(pageTab),key=pageTab+'|'+bound;if(bound&&bound===chatId)putBack.delete(key);else if(bound&&!swapDeliberate(chatId)&&(putBack.get(key)||0)<3){putBack.set(key,(putBack.get(key)||0)+1);if(putBack.size>200)putBack.delete(putBack.keys().next().value);if(live())shell({type:'open-chat',chatId:bound});return;}}
   setChatTab(pageTab,chatId); // 99 §26.2: saved with the tab
   // the tab is named after its chat (the tab strip, the address bar's "Acira / <title>", History)
   if(adapter&&typeof title==='string'&&title.trim()&&!(named.has(chatId)&&title.trim()==='New chat'))try{adapter.dispatch({type:'tab.chatTitle',id:pageTab,title:(ownGroupWord(pageTab)||title).slice(0,200)});}catch(error){log('chat tab title not set:',error&&error.message);}
  },
  /** 96 §4.2 (Strawberry's side by side, in the browser's own split view): the chat page and the agent's site as two panes; the chat
   *  keeps the agent view (whichever pane is active) and the site keeps its glow. `chatOnly` closes the site's pane again. */
  sideBySide(siteTabId,opts){
   if(disposed||!adapter||typeof siteTabId!=='string')return false;
   const chatTab=(opts&&typeof opts.chatTab==='string'&&opts.chatTab)||pageTab||chatTabNow();if(!chatTab||chatTab===siteTabId)return false; // opts.chatTab: the chat tab openComposer has just made or re-targeted (the layout has not moved the surface to it yet)
   const tabs=adapter.state().tabs||[];if(!tabs.some(t=>t.id===siteTabId&&/^https?:/i.test(String(t.url||'')))||!tabs.some(t=>t.id===chatTab))return false; // U2-17: split.open only ever gets two real, different tabs (the browser answers anything else with its "Choose two to four different open tabs" toast)
   if(!(opts&&opts.user===true)&&!autoSplitAllowed(siteTabId,chatTab))return false; // 99 PLAN-2, §26.4 (B6): by itself only after Run; Acira's own pages only on Watch beside
   const ratio=splitRatioFor();if(ratio===null)return false; // SPL-4: no split when the chat pane would be under 400 px (the thread keeps the live tab card)
   glideArm=Date.now();
   try{adapter.dispatch({type:'split.open',tabIds:[chatTab,siteTabId],ratio});}catch(error){log('side by side refused:',error&&error.message);return false;}
   try{agent&&agent.host&&typeof agent.host.noteSplit==='function'&&agent.host.noteSplit(siteTabId);}catch{/* the host's page note is best effort */} // F4: the split takes an Acira page out of its group; the host puts it back when the split ends
   pairedFor.set(chatTab,{chatId:chatTabs.get(chatTab)||'',site:siteTabId});
   // R101 UI-10 (QA101 #4, "Watch beside starts ~0.8 s late"): the browser draws the split at once but plays its morph (the panes' pictures gliding) before it lays the
   // native views out, so the chat view waited ~800 ms over the whole page. It now glides to its column on the click's next frame: the column is the one the browser's
   // split gives the first pane (the page area less the split gap, at `ratio`, under the pane's 26 px ribbon); the site's picture slides in beneath it from the browser's
   // own morph, and the layout that lands retargets the glide to the exact pane (glideBounds).
   try{
    const area=pageBounds(),s=look(),scale=Number.isFinite(s.interfaceScale)&&s.interfaceScale>0?s.interfaceScale/100:1;
    if(area&&live()&&!s.reducedMotion&&s.animationSpeed!=='off'&&chatTab===(pageTab||chatTabNow())){
     const ribbon=Math.round(26*scale),toChat={x:area.x,y:area.y+ribbon,width:Math.round((area.width-SPLIT_GAP)*ratio),height:Math.max(1,area.height-ribbon)};
     const now=view.getBounds();
     if(now.width-toChat.width>=GLIDE_MIN_PX){
      watchAhead={rect:toChat,until:Date.now()+1600,tab:chatTab};
      glideStop(true);lastChatBounds={...toChat,pane:true};
      glide={t0:Date.now(),dur:GLIDE_IN_MS,fromChat:now,toChat,site:null,opening:true,edge:area.x+area.width,fromSite:null,toSite:null};
      glideTimer=setInterval(glideStep,GLIDE_TICK_MS);if(glideTimer.unref)glideTimer.unref();glideStep();
      // S14: the chat view is see-through over the chat ground the chrome paints, and during the morph the chrome paints a PICTURE of the whole chat there: its words showed
      // faintly under the live ones for ~100 ms. The view takes that ground's own colour (read from the chrome under the chat pane's corner) until the browser's pane lands.
      try{
       const win=window(),chrome=win&&win.contentView.children.find(v=>{try{return /^acira-browser-ui:\/\/ui\/index\.html$/.test(v.webContents.getURL());}catch{return false;}});
       if(chrome)void chrome.webContents.capturePage({x:Math.round(area.x+4),y:Math.round(area.y+area.height-4),width:1,height:1}).then(img=>{
        const px=img&&img.toBitmap();if(!px||px.length<4||!watchAhead||!live())return;
        const hex='#'+[px[2],px[1],px[0]].map(n=>n.toString(16).padStart(2,'0')).join(''); // BGRA
        watchAhead.ground=true;try{view.setBackgroundColor(hex);}catch{/* closing */}
       },()=>undefined);
      }catch{/* no chrome view */}
     }
    }
   }catch(error){log('watch beside glide not started:',error&&error.message);}
   surfaceKey='';relayout();return true;
  },
  /** REP-6: a replay is open (true) or closed (false) in the chat pane of a split: the agent view covers both panes while it is open. Only the agent view calls it (shell.expand {replay}). */
  /** 14.11: {url, alt, box, from, ...} opens the enlarged screenshot over the whole browser window; null closes it ({instant} for a new question). False when it cannot, and the panel draws the picture itself. */
  lightbox(request,instant){
   if(disposed)return false;
   if(request===null||request===undefined){lightbox.close('asked',instant===true);return true;}
   if(!live()||!(sideShown()||pageNow()||chatPaneNow()))return false;
   lightboxTab=activeTab();
   const ok=lightbox.open(request);
   if(!ok)lightboxTab=null;
   return ok;
  },
  replayWide(open){const next=open===true&&Boolean(chatPaneNow())&&inSplit();if(next===replayCover)return next;replayCover=next;relayout();return next;},
  /** SIDE-6: the side panel's edge was dragged to `px` wide (window DIPs). Clamped (320 to 720, and the page beside it keeps 320); commit false while the pointer is down (nothing is saved), true when it is released (saved with the preset). Returns the width now in use, 0 when no side panel is shown. */
  setSideWidth(px,commit=true){
   if(disposed||!sideShown()||!Number.isFinite(px))return 0;
   const area=pageBounds();if(!area)return 0;
   const width=sideWidth(area.width,{px:Math.round(px)},scaleNow());
   liveSide=width;
   if(commit!==false){
    try{const settings=agent&&agent.store&&agent.store.settings;if(settings&&typeof settings.set==='function')settings.set(SIDE_KEY,{px:width,preset:presetOf(settings)});}catch(error){log('side panel width not saved:',error&&error.message);}
    liveSide=null;
   }
   relayout();
   return width;
  },
  chatOnly(){
   const pane=chatPaneNow();if(disposed||!pane||!adapter)return false;
   const split=adapter.state().windowUi&&adapter.state().windowUi.split,ids=split&&Array.isArray(split.tabIds)?split.tabIds:[];
   for(const id of ids)if(id!==pane.tabId){try{adapter.dispatch({type:'split.remove',tabId:id});}catch{/* already gone */}}
   try{adapter.dispatch({type:'tab.select',id:pane.tabId});}catch{/* closing */}
   // 99 §26.4 (B6): "Chat only" folds an Acira page back under its chip (the split took it out of the group)
   const host=agent&&agent.host;if(host&&typeof host.regroupPage==='function')for(const id of ids)if(id!==pane.tabId){try{host.regroupPage(id);}catch{/* the page is gone */}}
   surfaceKey='';relayout();return true;
  },
  /** "Open as page": the chat page tab that holds `chatId` comes to the front, or a new one opens for it. */
  showChatPage(chatId){
   if(disposed||!adapter||typeof chatId!=='string'||!chatId)return false;
   const tabs=adapter.state().tabs||[];
   const held=[...chatTabs].find(([tabId,id])=>id===chatId&&tabs.some(t=>t.id===tabId&&CHAT_PAGE.test(String(t.url||''))));
   if(held){adapter.dispatch({type:'tab.select',id:held[0]});surfaceKey='';relayout();return true;}
   return Boolean(openChatTab(chatId,null));
  },
  /**
   * UX calibration (98 §A): the ONE destination of Review, "Go to chat", a notification click and a Continue row: the run's home.
   *   1. the chat is held by a chat page tab of this window -> that tab is selected (a split re-pairs the chat with its site);
   *   2. else it is bound to a side panel -> that tab is selected and its side panel shows;
   *   3. else a new chat page tab opens for it.
   * It never opens a side panel on an unrelated tab. Returns true when the person was taken somewhere.
   */
  async revealRun(target){
   const chatId=target&&typeof target.chatId==='string'?target.chatId:'',runId=target&&typeof target.runId==='string'?target.runId:undefined;
   if(disposed||!adapter||!chatId)return false;
   raiseWindow();
   // 99 §26.3 (B6 for B10): 'all-chats' is a reserved id, never a chat: the Acira tab comes forward by the same door order, keeps its chat, and the view opens its full list
   if(chatId===ALL_CHATS){
    if(!view&&!await ensureView())return false;
    const tab=openChatTab(null,null);if(!tab)return false;
    allChatsAt=Date.now();sendAllChats();
    return true;
   }
   if(!view)void ensureView(); // the chat page needs the agent view (a notification click can come before anything made it)
   const tabs=adapter.state().tabs||[],has=id=>tabs.some(t=>t.id===id);
   let done=false,keep=false;
   // UXB1 b2: a notification click lands where the person is and never swaps a chat that is live in the panel in front (the panel's own "needs you" / "is done" rows offer the asking chat)
   const fromNote=Boolean(target)&&target.from==='notification',liveOf=id=>{try{return Boolean(id)&&Boolean(agent)&&typeof agent.liveRunsOfChat==='function'&&agent.liveRunsOfChat(id).length>0;}catch{return false;}};
   const held=[...chatTabs].find(([tabId,id])=>id===chatId&&has(tabId)&&tabs.some(t=>t.id===tabId&&CHAT_PAGE.test(String(t.url||''))));
   if(held){adapter.dispatch({type:'tab.select',id:held[0]});surfaceKey='';relayout();done=true;}
   else{
    // the side panel that shows the active tab's chat may have moved to another chat since it was bound: the view knows
    const here=activeTab();
    if(here&&sideShown()&&(sideShownFor===undefined||sideShownFor===here)){const id=await shownChat();if(id&&sideTabs.has(here)&&(sideShownFor===undefined||sideShownFor===here))sideTabs.set(here,id);} // 14.10: only the chat this tab's own show() put in the view
    const side=[...sideTabs].find(([tabId,id])=>id===chatId&&has(tabId));
    if(side){adapter.dispatch({type:'tab.select',id:side[0]});relayout();pushState();syncShown();if(live())view.webContents.focus();done=true;}
    else if(fromNote&&here&&sideShown()&&sideTabs.has(here)){
     // the person is in a side panel: the asking chat opens there when that panel is idle; a live chat there stays
     const shown=sideTabs.get(here);
     if(shown!==chatId&&liveOf(shown))keep=true;
     else{sideTabs.set(here,chatId);relayout();pushState();syncShown();done=true;}
    }else if(fromNote&&chatTabNow()){
     // the Acira tab is in front: an idle chat there is replaced in place, a live one stays
     const shown=chatTabs.get(chatTabNow())||await shownChat();
     if(shown!==chatId&&liveOf(shown))keep=true;else done=Boolean(openChatTab(chatId,null));
    }else if(fromNote&&aciraTabOf()&&chatTabs.get(aciraTabOf().id)!==chatId&&liveOf(chatTabs.get(aciraTabOf().id))){
     // an Acira tab elsewhere holds a live chat: it comes forward as it is
     const home=aciraTabOf();if(adapter.state().activeTabId!==home.id)adapter.dispatch({type:'tab.select',id:home.id});surfaceKey='';relayout();keep=true;
    }else done=Boolean(openChatTab(chatId,null));
   }
   if(keep)return true; // the person was taken to their window; what they are looking at is untouched
   if(done&&runId&&live())shell({type:'open-chat',chatId,runId}); // the chat opens at that run (its card, its answer)
   return done;
  },
  /** The chat page tabs of this window and their chats (for the chrome: tab names, "Go to chat"). */
  chatPages(){return[...chatTabs].map(([tabId,chatId])=>{let forkOf='';try{forkOf=agent&&typeof agent.forkOf==='function'?agent.forkOf(chatId):'';}catch{forkOf='';}return{tabId,chatId,...(forkOf?{forkOf}:{})};});}, // R101 UI-6 (N3): forkOf = the parent chat's id, only on a fork's tab
  /** 99 OUT-6: a web link clicked in the chat opens as the person's own tab in the background, right of the active tab (agent-main checked the click and the address). */
  openLinkBehind(url){
   if(disposed||!adapter||typeof url!=='string'||!/^https?:\/\//i.test(url)||url.length>2048)return false;
   try{const st=adapter.state(),active=(st.tabs||[]).find(t=>t.id===st.activeTabId);adapter.dispatch({type:'tab.new',url,background:true,...(active&&!active.privacy?{afterId:active.id}:{})});return true;}
   catch(error){log('link not opened behind:',error&&error.message);return false;}
  },
  /** 99 §26.2: a chat row's "Open in new tab" (shell.expand {openChat, newTab:true}): the one explicit way to see two chats at once, one more Acira tab right of the active tab. */
  openChatInNewTab(chatId){
   if(disposed||!adapter||typeof chatId!=='string'||!CHAT_ID.test(chatId)||chatId===ALL_CHATS)return false;
   const tabId=openChatTab(chatId,null,{fresh:true});
   if(tabId&&!view)void ensureView();
   return Boolean(tabId);
  },
  /**
   * 99 §26.4 (B6): the agent view's page actions (shell.expand {pages:{action, ...}}, agent-main checks the sender). Only Acira's pages and tabs a run holds, of THIS window.
   *   list {runIds}: "Pages Acira used" of those runs   capture {tabId}: the live page card's picture (masked, small)   watch {tabId}: beside the chat (Watch beside)
   *   open {tabId}: "Open the page" (beside the chat, the page focused; selected outright when too narrow)   switch {tabId}   keep {tabId}: Keep as tab
   *   reopen {tabId}: a closed page again, as the person's own tab   closeAll {runIds?}: Close Acira's pages   chatOnly: fold the page back
   */
  async pages(request){
   const r=request&&typeof request==='object'?request:{},host=agent&&agent.host;
   if(disposed||!host||!adapter)return null;
   const tabId=typeof r.tabId==='string'&&PAGE_TAB.test(r.tabId)?r.tabId:null;
   const runIds=Array.isArray(r.runIds)?r.runIds.filter(id=>typeof id==='string'&&PAGE_TAB.test(id)).slice(0,50):null;
   const ours=id=>Boolean(id)&&((typeof host.isAgentPage==='function'&&host.isAgentPage(id))||(typeof host.isClaimed==='function'&&host.isClaimed(id)))&&inThisWindow(id);
   try{
    switch(r.action){
     case 'list':return{pages:runIds&&typeof host.pagesOf==='function'?host.pagesOf(runIds):[]};
     case 'capture':return ours(tabId)&&typeof host.pageCapture==='function'?{image:await host.pageCapture(tabId)}:{image:null};
     case 'watch':return{ok:ours(tabId)&&await showPage(tabId,false)};
     case 'open':return{ok:ours(tabId)&&await showPage(tabId,true)};
     case 'openSite':return await openSiteTab(r);
     case 'switch':if(!ours(tabId))return{ok:false};await host.activateTab(tabId,{user:true});return{ok:true};
     case 'keep':return{ok:Boolean(tabId)&&inThisWindow(tabId)&&typeof host.keepPage==='function'&&host.keepPage(tabId)===true};
     case 'reopen':return{ok:Boolean(tabId)&&typeof host.reopenPage==='function'&&host.reopenPage(tabId,adapter)===true};
     case 'closeAll':return{closed:typeof host.closeAgentPages==='function'?host.closeAgentPages({adapter,...(runIds?{runIds}:{}),...(typeof r.groupId==='string'&&PAGE_TAB.test(r.groupId)?{groupId:r.groupId}:{})}):0};
     case 'chatOnly':return{ok:panel.chatOnly()};
     default:return null;
    }
   }catch(error){log('page action failed:',error&&error.message);return{ok:false};}
  },
  /** The chrome's hooks (main.cjs checks the sender): "Keep as tab" on an Acira page's tab menu, "Close Acira's pages" on the Acira group's menu. */
  pagesFromChrome(request){
   const r=request&&typeof request==='object'?request:{},host=agent&&agent.host;
   if(disposed||!host||!adapter)return false;
   if(r.action==='keep'&&typeof r.tabId==='string'&&PAGE_TAB.test(r.tabId))return inThisWindow(r.tabId)&&typeof host.keepPage==='function'&&host.keepPage(r.tabId)===true;
   if(r.action==='closeAll')return typeof host.closeAgentPages==='function'?host.closeAgentPages({adapter,...(typeof r.groupId==='string'&&PAGE_TAB.test(r.groupId)?{groupId:r.groupId}:{})})>0:false;
   return false;
  },
  /** The side panel's map (tab id -> chat id | null), copied; for the tests and the shell info. */
  sideTabs(){return Object.fromEntries(sideTabs);},
  /** × on the side panel (shell.close): this tab leaves the map; the other tabs keep theirs. */
  close(){unbind(activeTab());},
 /** FOLLOW: the agent's working tab moved while the person watched with this chat's side panel on the old tab: the side panel goes with them (it belongs to the tab they look at). */
 followWorking(move){
  const from=move&&move.fromTabId,to=move&&move.tabId,chatId=move&&move.chatId;
  if(disposed||!from||!to||!chatId||sideTabs.get(from)!==chatId||sideTabs.has(to))return false;
  sideTabs.delete(from);sideTabs.set(to,chatId);closedSide.delete(to);
  return true;
 },
  look(settings){
   if(settings&&typeof settings==='object'){
    const next=cleanLook(settings);
    if(JSON.stringify(next)!==JSON.stringify(pushedLook)){pushedLook=next;if(live()){lastAppearance=tone()+JSON.stringify(look());pushState();syncCover();/* build 36: a look alone (a theme's Material to Glass and back) decides whether the frame may be seen through the pane, with no layout after it */}}
   }
   return look();
  },
  shellInfo:state,
  /** The last ordinary page tab the person was on, or null (99 RUL-1). */
  lastWebTab(){return lastWebTab;},
  /** HI-2: the browser profile this window is showing right now. History, replay and audit are limited to it; a run's events reach only the panels of its profile. */
  profileId(){try{return adapter&&typeof adapter.state==='function'?adapter.state().activeBrowserProfileId:undefined;}catch{return undefined;}},
  /** AP-7: is the person looking at this chat in this panel right now (open, on screen, window focused, that chat shown)? Used to skip a notification they would only duplicate. */
  async viewing(chatId){
   try{
    if(!shownNow())return false;
    const win=window();if(!win||win.isDestroyed()||!win.isFocused())return false;
    if(typeof chatId!=='string'||!chatId)return true;
    const shown=await Promise.race([view.webContents.executeJavaScript('window.__aciraViewing||null',false),new Promise(resolve=>setTimeout(()=>resolve(null),400))]);
    return shown===chatId;
   }catch{return false;}
  },
  /** Flash the window's taskbar button until the person comes back to it (a run waits for them). */
  flash(){try{if(b8Row('behaviour.flashTaskbar')===false)return;const win=window();if(win&&!win.isDestroyed()&&!win.isFocused())win.flashFrame(true);}catch{/* no window */}},
  /** an earlier pass: the panel's own view while it exists, for the interface's float (desktop/chrome-float.cjs puts the interface above every view in this list). */
  views(){return live()?[view]:[];},
  /** an earlier pass F12: the interface was floated or lowered (desktop/main.cjs floatChrome): the panel's page is cut by what the revealed interface covers, or whole again. */
  floatChanged(){void syncReveal();lightbox.raise();},
  /** K24 (build 36): main has just placed the active page's view (page-motion.cjs pagePlacements): the resting side pane follows it on the same frame. */
  followPage(){
   try{if(!live()||surface!=='side'||!sideShown()||sideMotion||sidePrep()||glide||!view)return;const r=gluedSide(sideRect());if(!r)return;const b=view.getBounds();if(b.x!==r.x||b.y!==r.y||b.width!==r.width||b.height!==r.height)view.setBounds(r);}catch{/* closing */}
   // Beta 15: a pane kept covered because the page was still under it (mayClear, pageStillUnder) is looked at again on each of the page's steps, and once more when the glide has landed
   try{if(live()&&surface==='side'&&sideShown()&&!sideMotion&&coverNow==='solid')syncCover();}catch{/* closing */}
  },
  trim(bounds){
   const held=sideMoving()&&sideMotion.hold===true; // ONE SURFACE: closing from see-through, the page waits for the cover (runSideMotion)
   if((!sideShown()&&!held)||sidePrep())return bounds; // UI-10: while the pane draws itself off-screen the page has not started to move
   // 96 §2.3: beside the side panel the page becomes the inset card the browser uses beside its own sidebar (benchmark §2 rank 1):
   // 6px from the window's left and bottom edges where it touched them, the 8px gap to the panel, no change under the toolbar.
   const area=pageBounds();if(area&&!clearNow()&&panelOverlays(area.width,scaleNow()))return bounds; // (see-through: not under it before it is solid; coverUp lays out again) too narrow for both: the panel lies over the page, which keeps its whole width
   let t=trimForPanel(bounds,panelBounds(area,false,sidePref(),scaleNow()));
   // an earlier pass F11: while the pane slides IN the page keeps its right edge (the pane covers it as it comes) and gives it up once, when the pane has landed: narrowing it at the first frame left the frame colour
   // showing between the page and the pane for the whole slide (up to 415 px for about 33 frames, measured). Closing is the other way round: it takes its width back at once under the leaving pane.
   if(!clearNow()) // (a pane that turned back while it was still see-through: the page keeps the room it gave)
    if(t&&sideMoving()&&sideMotion.to===1)t={...t,width:Math.max(1,bounds.x+bounds.width-t.x)};
   try{
    const win=window(),size=win&&!win.isDestroyed()?win.getContentBounds():null;if(!size||!t)return t;
    const left=t.x<6?6-t.x:0,bottom=Math.max(0,(t.y+t.height)-(size.height-6));
    return left||bottom?{...t,x:t.x+left,width:Math.max(1,t.width-left),height:Math.max(1,t.height-bottom)}:t;
   }catch{return t;}
  },
  /** The page's corner radius beside the side panel: the card's 8, whatever the layout asked (main's layout pass passes its own). */
  pageRadius(radius){return (sideShown()||(sideMoving()&&sideMotion.hold===true))&&!sidePrep()?Math.max(8,Number(radius)||0):radius;},
  /** 96 §4.9 (helper H3): the chrome's Settings page says where the open Acira section's rows go ({section, rect} in window DIPs), or null when none is open. */
  settingsSlot(request){
   if(disposed)return false;
   const r=request&&typeof request==='object'?request.rect:null,section=request&&typeof request.section==='string'&&/^[a-z][a-z-]{0,31}$/.test(request.section)?request.section:null;
   const sane=Boolean(section&&r&&[r.x,r.y,r.width,r.height].every(n=>Number.isFinite(n))&&r.width>=80&&r.height>=80&&r.width<=20000&&r.height<=20000);
   const ctx=safeContext();
   const words=(v,max)=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max):''; // 99 SET-2: the page's title and lede, as the chrome translated them (plain text, short)
   const make=tabId=>({tabId,section,title:words(request&&request.title,80),lede:words(request&&request.lede,240),anchor:/^[A-Za-z0-9_.-]{1,80}$/.test(String(request&&request.anchor||''))?String(request.anchor):slotAsk&&slotAsk.section===section&&Date.now()<slotAsk.until?slotAsk.anchor:'',rect:{x:r.x,y:r.y,width:r.width,height:r.height}});
   const next=sane&&ctx&&typeof ctx.tabId==='string'&&SETTINGS_PAGE.test(String(ctx.url||''))?make(ctx.tabId):null;
   // UX pass FA (U1-02): coming back to the Settings tab from a chat tab, the page can report its slot a moment before this window's context says the Settings tab is the active one. The report is kept for a
   // few seconds and place() takes it as soon as the context agrees; the page also asks again when this answers false (AciraAgentSettings.tsx). Before this the rows never came back (blank page).
   slotWait=!next&&sane?{make,at:Date.now()}:null;
   if(!next&&!settingsSlot)return false;
   const wordsBefore=settingsSlot?settingsSlot.section+'|'+settingsSlot.title+'|'+settingsSlot.lede+'|'+settingsSlot.anchor:'';
   settingsSlot=next;
   // 99 SET-2 / SETP-4: the title, lede and the row a search result named reach the view when they change (a page change also tells it through the surface message)
   if(next&&live()&&wordsBefore!==next.section+'|'+next.title+'|'+next.lede+'|'+next.anchor)shell({type:'settings-page',section:next.section,title:next.title,lede:next.lede,anchor:next.anchor});
   if(next&&!view){void ensureView().then(ok=>{if(ok){relayout();deliverTarget();}});return true;}
   relayout();
   deliverTarget();
   return Boolean(next);
  },
  place(){
   if(!view||disposed){if(!view&&!disposed&&chatTabNow()&&!suspended()&&agentSwitch.enabled()&&Date.now()-lastFailAt>AUTO_RETRY_MS)void ensureView();return;} // 14.10: with the agent OFF (an Acira tab left open) or a panel page that keeps failing, every layout pass started it again and showed "could not start" each time // B6: a restored or pinned Acira tab shows its saved chat without the toolbar being pressed (ensureView is idempotent)
   // a closed tab takes its side panel / chat page binding with it
   try{
    const ids=new Set((adapter?adapter.state().tabs||[]:[]).map(t=>t.id));
    if(adapter&&ids.size){for(const id of [...sideTabs.keys()])if(!ids.has(id))sideTabs.delete(id);for(const id of [...closedSide.keys()])if(!ids.has(id))closedSide.delete(id);for(const id of [...chatTabs.keys()])if(!ids.has(id))chatTabs.delete(id);}
   }catch{/* layout not ready */}
   if(!settingsSlot&&slotWait){ // UX pass FA (U1-02): a slot the Settings page reported before the context was its tab
    const held=slotWait,ctx=safeContext();
    if(Date.now()-held.at>5000)slotWait=null;
    else if(ctx&&typeof ctx.tabId==='string'&&SETTINGS_PAGE.test(String(ctx.url||''))){
     slotWait=null;settingsSlot=held.make(ctx.tabId);
     if(live())shell({type:'settings-page',section:settingsSlot.section,title:settingsSlot.title,lede:settingsSlot.lede,anchor:settingsSlot.anchor});
    }
   }
   const slot=settingsNow(),slotRect=slot?slotBounds(slot):null;
   const pane=!slotRect?chatPaneNow():null;
   const side=sideShown(),page=!slotRect&&pageNow(),win=window();
   /* the chat page is held in front of a page that has not drawn yet (see arrivalHold): nothing changes until it has */
   if(arrivalHold){
    if(page||slotRect||pane||activeTab()!==arrivalHold.tab){clearTimeout(arrivalHold.timer);arrivalHold=null;}
    else return;
   }else if(wasChatPage&&!page&&!slotRect&&!pane&&activeTab()!==arrivalDone){
    const tab=activeTab();let wait=null;try{wait=tab?pageArrival(tab):null;}catch{wait=null;}
    if(wait&&typeof wait.then==='function'){
     const hold={tab,timer:null};arrivalHold=hold;hold.timer=setTimeout(()=>endArrival(hold),ARRIVE_SAFETY_MS);if(hold.timer&&hold.timer.unref)hold.timer.unref();
     wait.then(()=>endArrival(hold),()=>endArrival(hold));
     return;
    }
   }
   if(page)arrivalDone=null;
   wasChatPage=Boolean(page)&&!pane;
   // UI-10: the side pane while it draws off-screen (prep: just past the window's right edge, at its final size) or slides (run: where the motion has it)
   // S17: the pane moves only for an open or close on the tab in front; another tab in front (a switch, a new tab), a chat page or Settings: the destination's layout, at once
   if(sideMotion&&(slotRect||pane||page||activeTab()!==sideMotion.tab||(!side&&(sidePrep()||sideMotion.to===1))))stopSideMotion(); // another tab, a chat page or Settings in front: an opening pane is simply not there (pages switch at once)
   if(sideMoving()&&side&&sideMotion.to===1){const rect=sideRect();if(rect)sideMotion.rect=rect;}
   const sideBounds=sidePrep()&&side?(r=>r&&{...r,x:Math.max(r.x,windowWidth()-1),y:Math.max(r.y,windowHeight()-1)})(sideRect()):sideMoving()?sideMotion.now:side?sideRect():null; // R101 W-GLIDE (d): prep = the pane at its final size with ONE PIXEL inside the window (a view fully outside draws no frame). FIX-3: that pixel is the window's LAST one (right edge AND bottom edge), not the pane's whole left column down the right edge (measured: 822 px of a 1 px dark column on a light page for 33-85 ms before the slide)
   const bounds=slotRect?slotRect:pane?(replayCover?coverBoth(pane.bounds):pane.bounds):page?panelBounds(pageBounds(),true):side&&!sidePrep()&&!sideMoving()?gluedSide(sideBounds):sideBounds; // K24 (build 36): beside a page main is gliding (a layout switch), the pane stands beside the page where it is now (gluedSide)
   const held=sideMoving()&&sideMotion.hold===true; // closing from see-through: the chrome hears of the close when the cover is there
   const sideOut=(side||held)&&!sidePrep(); // what the chrome is told (the toolbar's pressed state, the page's cut): from the motion's first frame
   view.setVisible(Boolean(bounds));
   if(slotRect)setSurface('settings',slot.tabId,slot.section,slot);
   else setSurface(page?'page':'side',page?(pane?pane.tabId:chatTabNow()):null);
   // the side panel of another tab is now the one in front: it shows the chat it is bound to (the one it showed on the tab we left is remembered first)
   const sideTab=side&&!page&&!slotRect?activeTab():null;
   if(sideTab!==lastSideTab){const before=lastSideTab;lastSideTab=sideTab;sideSwitchAt=Date.now();switchSideChat(before,sideTab);}
   // UI-10: what the page card gives up on its right (the pane in place and the gap), so a page the chrome draws is cut exactly like a native one (0 while it draws off-screen and
   // from the first frame of a close). Set before the pressed state is told, so the chrome hears both in one message.
   const nextInset=sideOut&&!page&&!slotRect&&!pane?(p=>p?Math.round(p.width+PANE_GAP):0)(panelBounds(pageBounds(),false,sidePref(),scaleNow())):0; // also while the panel lies over the page (panelOverlays): the New Tab page then leaves room for it, the chrome cuts nothing (agentSidePane.ts)
   if(sideOut!==lastSide){lastSide=sideOut;inset=nextInset;try{panel.chromeState(lastCounts);}catch{/* chrome closing */}}
   // the chat page knows it shares the page with its site. A pane of a single chat page (the layout gives one while a sidebar floats over the page, only to cut the view around it) is not a split.
   const splitNow=Boolean(pane)&&inSplit();
   if(!splitNow&&replayCover)replayCover=false; // the replay's cover ends with the split
   {const docked=sidebarDocked();if(docked!==sidebarShown){sidebarShown=docked;shell({type:'sidebar',value:docked});}} // 99 §26.3: told to the app once per change (shell.info carries it too)
   if(splitNow!==splitShown){splitShown=splitNow;shell({type:'split',value:splitShown});}
   if(pane)noteRatio(); // SPL-4: the divider the person dragged is the next split's
   pushVisibility();syncShown();
   if(lightboxTab!==null&&lightboxTab!==activeTab())lightbox.close('tab',true); // the approval card it belongs to is on another tab now
   const profileNow=panel.profileId();
   if(profileNow!==undefined&&profileNow!==lastProfile){const first=lastProfile===null;lastProfile=profileNow;if(!first){if(!viewUsed&&dropUnused(view,'the window shows another profile'))return;/* a view made for a resting pointer was made for the other profile's person */shell({type:'profile',value:profileNow});}} // HI-2: the window now shows another profile: the panel reloads its history
   if(nextInset!==inset){inset=nextInset;try{panel.chromeState(agent&&typeof agent.badgeOf==='function'?agent.badgeOf(panel):agent&&agent.notifier&&agent.notifier.state?agent.notifier.state():{running:0,awaiting:0});}catch{/* chrome closing */}}
   // FIX-3: the browser's own toast is drawn at the bottom centre of the page area by the chrome, ABOVE this view: the composer was drawn through it. While it is up the view keeps its bottom clear of it (the toast keeps its own place).
   {let clear=0;try{const t=toastRect();if(bounds&&t&&[t.x,t.y,t.width,t.height].every(Number.isFinite)&&t.x<bounds.x+bounds.width&&t.x+t.width>bounds.x&&t.y<bounds.y+bounds.height&&t.y+t.height>bounds.y)clear=Math.max(0,Math.min(Math.round(bounds.y+bounds.height-t.y+8),Math.round(bounds.height/2)));}catch{clear=0;}
    if(clear!==lastClear){lastClear=clear;shell({type:'bottom-clear',value:clear});}}
   if(bounds&&win&&!win.isDestroyed()){
    if(!glideBounds(bounds,!slotRect&&(pane||page)?(pane?pane.tabId:chatTabNow()):null,Boolean(pane)))view.setBounds(bounds); // Watch beside: the pane's bounds glide (glideBounds); everything else is set at once
    if(typeof view.setBorderRadius==='function')view.setBorderRadius(page||slotRect?0:8); // side: one radius with the page view (--geometry-pageRadius 8); page: the whole page area; settings: the section's slot
    const kids=win.contentView.children,index=kids.indexOf(view);
    if(index>=0){
     // an earlier pass: above the page views; while the interface is floated over them (a Seamless reveal) just UNDER it, so the revealed top bar and sidebar are not hidden by the panel
     let ui=null;try{if(floated())ui=interfaceView();}catch{ui=null;}
     /* Build 36 (a), the freeze the founder felt (the full chat stood still for about a second when a task started): this used to take the view out of the window and put it back on EVERY pass, also when it
        was in its place already. A view that leaves the window is "hidden" for Chromium and "visible" again when it is back: the page's renderer stopped and started each time (three passes in
        15 ms as the split formed), and now and then it was shown again only about a second later (traced on try 34: SetVisible false, then true 1018 ms on, no frame between). In its place, it stays. */
     const over=ui?kids.indexOf(ui):-1,inPlace=over>=0?index===over-1:index===kids.length-1;
     /* Build 37: not in its place (another layer is the last child: the pop-up layer after a menu, a page's still, scrim or dissolve, the aura): it is REORDERED there, never taken out of the window first.
        One leave is one hidden / visible pair for Chromium, and one pair can already be the one that comes back a second late (a menu open, then a task started). */
     if(!inPlace)raiseInWindow(win.contentView,view,ui);
    }
    void syncReveal();
    const mode=tone()+JSON.stringify(look());
    const current=safeContext(),encoded=JSON.stringify(current);
    if(mode!==lastAppearance||encoded!==lastContext){lastAppearance=mode;lastContext=encoded;pushState();}
   }
   // the element picker overlay and the agent's glow window follow the layout; `covered`: a browser popup or toast is over the page area (96 §4.6)
   syncCover(); // see-through at rest, covered whenever a page may lie under it
   scheduleViewCheck(); // problem 10: the views are looked at 400 ms and 1.5 s after a tab switch (log only)
   if(agent&&typeof agent.placePicker==='function'){let over=false;try{over=Boolean(covered());}catch{/* window closing */}if(page&&!pane&&!slotRect)over=true;/* 14.11: the chat page covers the page area: an agent page's glow (an OS window above it) steps aside with the tab switch, not a layout later */agent.placePicker({covered:over});}
  },
  /** R101 (D6/C9): what is connected changed (an AI sign-in ended, or an AI was signed out): this window's panel reads providers and settings again. Never starts the agent. */
  connectionsChanged(change){
   if(disposed)return;
   try{shell({type:'connections',...(change&&typeof change.id==='string'?{id:change.id}:{}),...(change&&typeof change.status==='string'?{status:change.status}:{})});}catch{/* the panel is closing */}
   /* the New Tab box and its "Connect your AI" row follow the same store at once (not at the next 8 s look) */
   try{void refreshModel();}catch{/* the panel is closing */}
   /* the browser window's sentences name the AI the next chat starts with: tell it to read the choices again */
   aiRev+=1;try{panel.chromeState(lastCounts);}catch{/* the chrome is closing */}
  },
  /** Problem 10 follow-up: is this page view in the middle of this panel's split glide right now (main then leaves its bounds alone: the glide owns them)? */
  glidingView(v){return Boolean(v&&glide&&glide.site===v);},
  /** ENTERPRISE (ENT2): is the agent switched on (and allowed by the organisation)? The kill-switch key does nothing at all when it is not (rule zero: the browser behaves as upstream with the agent off). */
  agentEnabled(){try{return agentSwitch.enabled()!==false;}catch{return false;}},
  /**
   * Problem 2 (co-founder, 17 Dec, about 2,500 chats: the deleted chat's words stayed on screen): a chat that was deleted (a row's menu in any window, the browser's own doors, Delete all history; agent-main
   * calls this for every window after the core removed it) is no tab's chat any more. Its side panels keep their place on a fresh chat, its chat tabs show a fresh chat the next time they are shown, and its
   * saved binding goes, so nothing sends a view back to it: not the put-back of a swap that came more than 5 s after the last input (a long list can take that long to draw the fresh chat), not a tab switch,
   * not a restart. The view is told, so a view that still shows it moves to a fresh chat at once: every view for one chat (another window may show it), for many only the ones bound here.
   */
  chatsDeleted(ids){
   if(disposed||!Array.isArray(ids))return;
   const gone=new Set(ids.filter(id=>typeof id==='string'&&id.length>0));
   if(!gone.size)return;
   const bound=new Set();
   for(const [tab,id] of sideTabs)if(id&&gone.has(id)){bound.add(id);sideTabs.set(tab,null);}
   for(const [tab,id] of closedSide)if(gone.has(id)){bound.add(id);closedSide.delete(tab);}
   for(const [tab,id] of chatTabs)if(gone.has(id)){bound.add(id);chatTabs.delete(tab);freshPages.add(tab);}
   const s=agentSettings();
   if(s){try{const map=s.get(CHAT_TABS_KEY,{});if(map&&typeof map==='object'&&!Array.isArray(map)){const next={...map};let changed=false;for(const [tab,id] of Object.entries(next))if(gone.has(id)){delete next[tab];freshPages.add(tab);bound.add(id);changed=true;}if(changed)s.set(CHAT_TABS_KEY,next);}}catch(error){log('chat tab binding not cleared:',error&&error.message);}}
   for(const key of [...putBack.keys()])if(gone.has(key.slice(key.indexOf('|')+1)))putBack.delete(key);
   if(gone.has(askedChat.chatId))askedChat={chatId:'',until:0};
   const tell=gone.size===1?[...gone]:[...bound];
   if(tell.length&&live())try{shell({type:'chats-changed',deleted:tell});}catch{/* the view is closing */}
  },
  /** ENTERPRISE control 3a (ENT2): the agent was paused or resumed (tray, shortcut, Settings, phone): the composer here reads the state again. Never starts the agent. */
  enterpriseChanged(){
   if(disposed)return;
   try{shell({type:'enterprise'});}catch{/* the panel is closing */}
  },
  /** ENTERPRISE control 3a: the kill switch (Mod+Alt+Shift+., the tray, the agent's menu): stops every run, hosted coding agent and outside app, and keeps the agent paused until a person resumes. Never starts the agent. */
  async killSwitch(source){
   const live=agent||agentMain.peek();
   if(disposed||!live||typeof live.invoke!=='function')return {ok:true,paused:false};
   try{await live.invoke('enterprise.pause',{source:typeof source==='string'?source:'menu'});return {ok:true,paused:true};}catch(error){log('kill switch failed:',error&&error.message);return {ok:false,paused:false};}
  },
  /** Stop every running task (the browser's Mod+Shift+. from any tab). Never starts the agent: with no agent running there is nothing to stop. */
  async stopAll(){
   if(disposed||!agent||typeof agent.invoke!=='function')return {ok:true,stopped:false};
   try{await agent.invoke('stopAll');return {ok:true,stopped:true};}catch(error){log('stopAll failed:',error&&error.message);return {ok:false,stopped:false};}
  },
  /**
   * First-run setup, agent-first (the browser's setup card asks through acira:agentic-setup, main checks the sender): the state of the AI connection (and whether a local Ollama is
   * ready), connecting that local model, remembering which other way the person picked (the agent panel offers it next), the recording choice (the same answers as the card in the
   * chat: Record runs, or Not now = ask again in a week) and one of the three starter tasks.
   */
  async setupAction(request){
   const r=request&&typeof request==='object'?request:{};
   const a=agent||await ensure();
   const settings=a.store&&a.store.settings;
   const localModel=async()=>{try{const found=await a.invoke('providers.detectLocal');return(Array.isArray(found)?found:[]).find(f=>f&&f.kind==='ollama'&&Array.isArray(f.models)&&f.models.length>0)||null;}catch{return null;}};
   /* R101 (D6/C9): first-run setup acts with the panel's own authority for the sign-in and coding-agent channels (main.cjs checked the sender of acira:agentic-setup; the names are an allow-list), and every connect tells every window's panel to read the one store again. */
   const asPanel=(name,payload)=>typeof a.invokeSetup==='function'?a.invokeSetup(name,payload):Promise.reject(new Error('This build cannot do that from setup.'));
   const announce=(id,status)=>{try{for(const p of typeof a.panels==='function'?a.panels():[])if(p&&typeof p.connectionsChanged==='function')p.connectionsChanged({id,status});}catch{/* a panel is closing */}};
   const plain=error=>String(error&&error.message?error.message:error).replace(/^Error invoking remote method '[^']*':\s*/,'').replace(/^\w*Error:\s*/,'').slice(0,300);
   /* R101 UI-13: a coding agent with limited isolation that the person has not confirmed ("needs_ack" from acp.select): answered as a code, never as the engine's long sentence; the card opens its confirm */
   const ackNeeded=error=>/(^|\W)needs_ack\b/.test(String(error&&error.message?error.message:error));
   const text=(v,n=200)=>typeof v==='string'?v.slice(0,n):undefined;
   /* names, status and the words to show; never a token (the service keeps those) */
   const safeSub=s=>{
    if(!s||typeof s!=='object'||typeof s.id!=='string')return null;
    const p=s.pending&&typeof s.pending==='object'?s.pending:null;
    return{id:s.id,name:text(s.name)||s.id,button:text(s.button)||'',plans:text(s.plans)||'',method:s.method==='device'?'device':'browser',keyOnly:s.keyOnly===true,status:['none','pending','connected','expired','error'].includes(s.status)?s.status:'none',
     ...(text(s.account)?{account:text(s.account)}:{}),...(text(s.plan)?{plan:text(s.plan)}:{}),...(text(s.notice,400)?{notice:text(s.notice,400)}:{}),...(text(s.error,400)?{error:text(s.error,400)}:{}),...(text(s.errorCode,40)?{errorCode:text(s.errorCode,40)}:{}),
     ...(p?{pending:{...(text(p.userCode,40)?{userCode:text(p.userCode,40)}:{}),...(text(p.verificationUri,600)?{verificationUri:text(p.verificationUri,600)}:{}),...(text(p.authUrl,2000)?{authUrl:text(p.authUrl,2000)}:{}),...(p.acceptsPaste===true?{acceptsPaste:true}:{})}}:{})};
   };
   /* R101 UI-2: panel-only core channels (providers.test / save / useEnvKey / detectAll / presets) go through the same allow-listed door as the sign-ins (agent-main.cjs SETUP_CHANNELS); a rig without that door falls back to the plain call. */
   const privileged=(name,payload)=>typeof a.invokeSetup==='function'?a.invokeSetup(name,payload):a.invoke(name,payload);
   const opt=(key,value)=>value===undefined||value===''?{}:{[key]:value};
   const arr=v=>Array.isArray(v)?v:[];
   /* the scan, reduced to names, states and the variable NAME of a key: nothing else crosses to the card (a key's value never leaves main) */
   const safeReport=rep=>({
    servers:arr(rep&&rep.servers).map(s=>s&&typeof s==='object'&&text(s.id,60)?{id:text(s.id,60),name:text(s.name,80)||text(s.id,60),kind:text(s.kind,40)||'',...opt('preset',text(s.preset,40)),baseUrl:text(s.baseUrl,200)||'',status:s.status==='running'?'running':'installed',models:arr(s.models).slice(0,12).map(m=>({id:text(m&&m.id,120)||''})).filter(m=>m.id),...(s.needsKey===true?{needsKey:true}:{}),...(s.added===true?{added:true}:{})}:null).filter(Boolean),
    agents:arr(rep&&rep.agents).map(g=>g&&typeof g==='object'&&text(g.id,40)?{id:text(g.id,40),name:text(g.name,60)||text(g.id,40),...opt('version',text(g.version,40)),login:g.login==='signed_in'||g.login==='signed_out'?g.login:'unknown',...opt('plan',text(g.plan,40)),supported:g.supported===true,...opt('acpId',text(g.acpId,40))}:null).filter(Boolean),
    keys:arr(rep&&rep.keys).map(k=>k&&typeof k==='object'&&text(k.id,60)?{id:text(k.id,60),name:text(k.name,80)||text(k.id,60),kind:text(k.kind,40)||'',...opt('preset',text(k.preset,40)),envVars:arr(k.envVars).slice(0,4).map(v=>text(v,80)).filter(Boolean),usable:k.usable===true,...opt('reason',text(k.reason,200)),...(k.added===true?{added:true}:{})}:null).filter(Boolean),
   });
   /* one provider of the preset table, reduced to what a form needs (field descriptions only; a secret field has no value here) */
   const safeField=f=>f&&typeof f==='object'&&text(f.key,40)?{key:text(f.key,40),label:text(f.label,160)||text(f.key,40),kind:['text','url','secret','secret-text','select'].includes(f.kind)?f.kind:'text',secret:f.secret===true,...(f.required===true?{required:true}:{}),...opt('placeholder',text(f.placeholder,200)),...opt('help',text(f.help,300)),...(f.secret!==true?opt('defaultValue',text(f.defaultValue,200)):{}),...(Array.isArray(f.options)?{options:f.options.slice(0,60).map(o=>({value:text(o&&o.value,80)||'',label:text(o&&o.label,120)||''}))}:{}),...(f.showWhen&&typeof f.showWhen==='object'?{showWhen:{key:text(f.showWhen.key,40)||'',value:text(f.showWhen.value,80)||''}}:{})}:null;
   const safePreset=p=>p&&typeof p==='object'&&text(p.id,40)?{id:text(p.id,40),name:text(p.name,80)||text(p.id,40),group:text(p.group,20)||'hosted',groupLabel:text(p.groupLabel,40)||'',description:text(p.description,300)||'',recipient:text(p.recipient,160)||'the provider',needsKey:p.needsKey===true,local:p.local===true,fields:arr(p.fields).map(safeField).filter(Boolean),...opt('baseUrl',text(p.baseUrl,200)),baseUrlEditable:p.baseUrlEditable===true,...opt('keyUrl',/^https:\/\//.test(String(p.keyUrl||''))?text(p.keyUrl,300):undefined),modelLabel:text(p.modelLabel,60)||'Model',...opt('modelPlaceholder',text(p.modelPlaceholder,120)),liveModels:p.liveModels===true,hasCatalog:p.hasCatalog===true,verified:p.verified===true,verification:{...opt('note',text(p.verification&&p.verification.note,300))}}:null;
   const presetList=async()=>{const out=await privileged('providers.presets',{});return arr(out&&out.presets).map(safePreset).filter(Boolean);};
   /* test, then save: nothing is saved unless the provider's own check passed; the model that passed is the one saved */
   const connectVia=async(test,save,id)=>{
    let tested=null;try{tested=await privileged('providers.test',test);}catch(error){return{ok:false,error:plain(error)};}
    if(!(tested&&tested.ok===true))return{ok:false,error:text(tested&&tested.error,300)||'That was not accepted.',...opt('code',text(tested&&tested.code,40))};
    const model=text(test.model,120)||text(tested.model,120)||(typeof arr(tested.models)[0]==='string'?arr(tested.models)[0].slice(0,120):'');
    if(!model)return{ok:false,error:'Name the model to use first, then connect again.'};
    try{await privileged('providers.save',{...save,model});}catch(error){return{ok:false,error:plain(error)};}
    announce(id,'connected');
    const note=(tested.quotaExceeded&&text(tested.warning,300))||(tested.context&&tested.context.tooSmall&&text(tested.context.warning,300))||'';
    return{ok:true,model,...opt('note',note)};
   };
   const cleanFields=(input,allowed)=>{
    const out={};
    const src=input&&typeof input==='object'&&!Array.isArray(input)?input:{};
    for(const key of Object.keys(src)){
     if(!allowed.has(key))return null;
     const v=typeof src[key]==='string'?src[key].trim().slice(0,4000):'';
     if(v)out[key]=v;
    }
    return out;
   };
   const subs=async()=>{const out=await asPanel('subscriptions.list');return(out&&Array.isArray(out.subscriptions)?out.subscriptions:[]);};
   const modelCount=async()=>{try{const list=await a.invoke('providers.list');return Array.isArray(list)?list.length:0;}catch{return 0;}};
   switch(r.action){
    case 'composer-usage':{ /* USAGE (23 Nov): what each connection reported about its plan / quota, for the New Tab box's ring and model menu (facts only: percent, reset time; the same usage.get the panel reads). `refresh` also reads the provider's own usage endpoint, throttled in the core. */ const keys=Array.isArray(r.keys)?r.keys.filter(k=>typeof k==='string').slice(0,40).map(k=>text(k,120)):undefined;try{const raw=await a.invoke('usage.get',{...(r.refresh===true?{refresh:true}:{}),...(keys?{keys}:{})});return raw&&typeof raw==='object'&&Array.isArray(raw.reports)?{reports:raw.reports}:{reports:[]};}catch{return{reports:[]};}}
    case 'composer-choices':{ /* R101 UI-14: what the New Tab box's controls row (Ask Acira) shows and starts the chat with: the same defaults the side panel's composer starts a NEW chat with (setting defaultPosture, defaultProviderId or the first provider, a ready coding agent first), names and facts only, never a key. */ let list=[];try{const raw=await a.invoke('providers.list');list=Array.isArray(raw)?raw:[];}catch{list=[];}const providers=list.filter(p=>p&&typeof p==='object'&&text(p.id,120)).slice(0,12).map(p=>({id:text(p.id,120),kind:text(p.kind,40)||'',label:text(p.label,60)||'',model:text(p.model,200)||'',local:p.local===true,...(p.subscription&&typeof p.subscription==='object'&&text(p.subscription.name,60)?{subscriptionName:text(p.subscription.name,60)}:{}),...(text(p.presetName,60)?{presetName:text(p.presetName,60)}:{}),...(p.subscription&&typeof p.subscription==='object'&&p.subscription.status==='expired'?{state:'signedout'}:p.hasKey===false&&p.local!==true&&!p.subscription&&!p.presetName&&p.kind!=='acira'?{state:'setup'}:{})}));const coding=await codingAgentReady(a);const savedPosture=settings?settings.get('defaultPosture',null):null,savedProvider=settings?settings.get('defaultProviderId',null):null;const de=settings?settings.get('defaultEffort',null):null,memo=settings?settings.get('modelEfforts',null):null;return{...(de&&typeof de==='object'&&typeof de.providerId==='string'&&typeof de.model==='string'&&typeof de.effort==='string'&&/^[a-z][a-z-]{1,40}$/.test(de.effort)?{defaultEffort:{providerId:de.providerId.slice(0,120),model:de.model.slice(0,200),effort:de.effort}}:{}),...(memo&&typeof memo==='object'&&!Array.isArray(memo)?{modelEfforts:Object.fromEntries(Object.entries(memo).filter(([k,v])=>k.length<=240&&typeof v==='string'&&/^(?:[a-z][a-z-]{1,40})?$/.test(v)).slice(-60))}:{}),posture:['read_only','ask_first','skip_confirmations'].includes(savedPosture)?savedPosture:'ask_first',providers,defaultProviderId:typeof savedProvider==='string'?savedProvider.slice(0,120):null,...(coding?{codingAgent:{...coding,id:text(coding.id,40)||'',name:text(coding.name,60)||''}}:{})};}
    case 'ai-name':{ /* premium pass: the browser window tells main which AI a new chat starts with, so the glow's pill and toast name it (host-ai.cjs); names only */ require('./host-ai.cjs').set(r.name);return{ok:true};}
    case 'composer-remember':{ /* FIX-MENU: the last pick of one model (its Thinking level and Fast switch), kept in setting modelEfforts so every menu that opens reads the same: switching to another model and back restores it */ const pid=text(r.providerId,120),model=text(r.model,200),eff=typeof r.effort==='string'?r.effort:'';if(!pid||!model||!/^(?:[a-z][a-z-]{1,40})?$/.test(eff)||!settings)return{ok:false};const cur=settings.get('modelEfforts',null),key=(pid+'::'+model).slice(0,240),next={};for(const [k,v] of Object.entries(cur&&typeof cur==='object'&&!Array.isArray(cur)?cur:{}))if(k!==key&&typeof v==='string')next[k]=v;next[key]=eff;const keys=Object.keys(next);for(const k of keys.slice(0,Math.max(0,keys.length-60)))delete next[k];settings.set('modelEfforts',next);return{ok:true};}
    case 'composer-default':{ /* FIX-MENU: "Use for new chats" from the New Tab box: the whole choice (connection, its model, the Thinking level and the Fast switch) becomes what every new chat starts with: the same three settings the panel's menu writes */ const pid=text(r.providerId,120),model=text(r.model,200),eff=typeof r.effort==='string'?r.effort:'';if(!pid||!model||!/^(?:[a-z][a-z-]{1,40})?$/.test(eff)||!settings)return{ok:false};let rows=[];try{const raw=await a.invoke('providers.list');rows=Array.isArray(raw)?raw:[];}catch{rows=[];}const row=rows.find(p=>p&&p.id===pid);if(!row||row.kind==='acira')return{ok:false};if(row.model!==model){try{await privileged('providers.save',row.preset?{id:pid,preset:row.preset,model}:{id:pid,kind:row.kind,model,...(row.baseUrl?{baseUrl:row.baseUrl}:{})});}catch(error){return{ok:false,error:plain(error)};}}settings.set('defaultProviderId',pid);settings.set('defaultEffort',{providerId:pid,model,effort:eff});const key=(pid+'::'+model).slice(0,240),cur=settings.get('modelEfforts',null),next={};for(const [k,v] of Object.entries(cur&&typeof cur==='object'&&!Array.isArray(cur)?cur:{}))if(k!==key&&typeof v==='string')next[k]=v;next[key]=eff;settings.set('modelEfforts',next);/* PICK: the side panel reads the saved defaults again now that all three are written */try{shell({type:'connections'});}catch{/* the panel is closing */}return{ok:true};}
    case 'composer-models':{ /* R101 UI-14: one provider's model list for the New Tab box's switcher (the same providers.models the panel's chip reads); a list that cannot be read answers empty and the box keeps the saved model. */ const id=text(r.providerId,120);if(!id)return{models:[]};try{const raw=await a.invoke('providers.models',{providerId:id,choices:true});if(Array.isArray(raw))return{models:raw.filter(m=>typeof m==='string').slice(0,200).map(m=>m.slice(0,200))};const rows=raw&&typeof raw==='object'&&Array.isArray(raw.models)?raw.models:[];return{models:rows.filter(m=>m&&typeof m==='object'&&text(m.id,200)).slice(0,200).map(m=>({id:text(m.id,200),name:text(m.name,120)||text(m.id,200),...(Array.isArray(m.efforts)&&m.efforts.length>1?{efforts:m.efforts.filter(e=>typeof e==='string'&&/^[a-z][a-z-]{1,19}$/.test(e)).slice(0,8),...(typeof m.defaultEffort==='string'&&/^[a-z][a-z-]{1,19}$/.test(m.defaultEffort)?{defaultEffort:m.defaultEffort}:{})}:{}),...(m.fast&&typeof m.fast==='object'?{fast:typeof m.fast.note==='string'&&m.fast.note?{note:text(m.fast.note,90)}:{}}:{})})),...(raw&&raw.source==='fixed'?{source:'fixed'}:{})};}catch{return{models:[]};}}
    case 'status':{
     let models=0,ollama=null,names=[],providers=[];
     try{const list=await a.invoke('providers.list');models=Array.isArray(list)?list.length:0;names=(Array.isArray(list)?list:[]).slice(0,3).map(p=>text(p&&(p.label||p.name||p.kind),60)).filter(Boolean);providers=(Array.isArray(list)?list:[]).slice(0,3).filter(p=>p&&typeof p==='object').map(p=>({kind:text(p.kind,40)||'',label:text(p.label,60)||'',model:text(p.model,80)||'',local:p.local===true,subscription:text(p.subscription&&p.subscription.name,40)||'',preset:text(p.presetName,60)||''}));}catch{models=0;} /* R101 UI-1: the fields the model chip names a connection from (the setup card's summary row says the same words) */
     if(models===0&&await codingAgentReady(a))models=1; /* a ready coding agent the person chose is a connected AI too (ACP-1) */
     if(models===0){const found=await localModel();if(found)ollama=String(found.models[0]).slice(0,60);}
     const recording=settings?settings.get('recordingEnabled',null):null;
     /* Board #4: the included Acira AI is offered on the first run only when accounts are set up in this build */const cloud=Boolean(a.cloudAuth&&a.cloudAuth.configured);return{models,ollama,cloud,...(names.length?{names}:{}),...(providers.length?{providers}:{}),recording:typeof recording==='boolean'?recording:null};
    }
    case 'connect-local':{
     const found=await localModel();
     if(!found)return{ok:false,error:'No local model server was found on this computer. Start Ollama (or LM Studio) and try again.'};
     try{await privileged('providers.save',{kind:'ollama',model:String(found.models[0]),baseUrl:String(found.baseUrl)});}catch(error){return{ok:false,error:plain(error)};}
     announce('ollama','connected');
     return{ok:true};
    }
    case 'connect-key':{
     /* 99 ONBP-2: the first-run card takes an API key right there: tested, saved (encrypted by the providers service) only when it works. The key never goes anywhere else and is not logged.
      * R101: like the panel's own key form, NO model is guessed here: the providers service tests with its catalog, skips ids that do not exist and reports the one that passed, which is the one saved. */
     const kind=['anthropic','openai','google','openrouter'].includes(r.kind)?r.kind:null;
     const apiKey=typeof r.apiKey==='string'?r.apiKey.trim().slice(0,500):'';
     if(!kind||!apiKey)return{ok:false,error:'Paste your key first.'};
     let tested=null;try{tested=await privileged('providers.test',{kind,apiKey});}catch(error){return{ok:false,error:plain(error)};}
     const cannotTest=tested&&tested.ok===false&&/not available in this build/i.test(String(tested.error||''));
     if(!cannotTest&&!(tested&&tested.ok===true))return{ok:false,error:text(tested&&tested.error,300)||'That key was not accepted.',...(tested&&tested.code?{code:text(tested.code,40)}:{})};
     const model=text(tested&&tested.model,120)||(tested&&Array.isArray(tested.models)&&typeof tested.models[0]==='string'?tested.models[0].slice(0,120):undefined);
     try{await privileged('providers.save',{kind,...(model?{model}:{}),apiKey});}catch(error){return{ok:false,error:plain(error)};}
     announce(kind,'connected');
     return{ok:true};
    }
    case 'detect-all':{
     /* R101 UI-2 "Ready to use": the one scan of this computer (providers.detectAll): names and states only, never a key value */
     try{return{ok:true,report:safeReport(await privileged('providers.detectAll',{refresh:r.refresh===true}))};}catch(error){return{ok:false,error:plain(error),report:{servers:[],agents:[],keys:[]}};}
    }
    case 'presets':{
     /* the provider table for the key list (names, field descriptions, who receives data) */
     try{return{ok:true,presets:await presetList()};}catch(error){return{ok:false,error:plain(error),presets:[]};}
    }
    case 'connect-preset':{
     /* a provider of the preset table (Azure, Bedrock, Groq ...): the same test-then-save path as the panel; the id must be in the table and only that provider's own field keys are accepted */
     let list;try{list=await presetList();}catch(error){return{ok:false,error:plain(error)};}
     const preset=list.find(p=>p.id===r.preset);
     if(!preset)return{ok:false,error:'Choose one of the providers in the list.'};
     const allowed=new Set(preset.fields.map(f=>f.key));if(preset.baseUrlEditable)allowed.add('baseUrl');
     const fields=cleanFields(r.fields,allowed);
     if(!fields)return{ok:false,error:'That form has a field this provider does not use.'};
     const model=text(r.model,200)?text(r.model,200).trim():'';
     return connectVia({preset:preset.id,...opt('model',model),fields},{preset:preset.id,fields},preset.id);
    }
    case 'connect-core':{
     /* Ollama / LM Studio at an address, or any OpenAI-compatible server (the first two need no key): test, then save */
     const kind=['ollama','lmstudio','openai-compatible'].includes(r.kind)?r.kind:null;
     if(!kind)return{ok:false,error:'Choose a local server or an OpenAI-compatible address.'};
     const baseUrl=text(r.baseUrl,300)?text(r.baseUrl,300).trim():'';
     let okUrl=true;if(baseUrl){try{okUrl=/^https?:$/.test(new URL(baseUrl).protocol);}catch{okUrl=false;}}
     if(!okUrl||(kind==='openai-compatible'&&!baseUrl))return{ok:false,error:'That address does not look right. It starts with http:// or https://.'};
     const model=text(r.model,200)?text(r.model,200).trim():'',apiKey=text(r.apiKey,500)?text(r.apiKey,500).trim():'';
     return connectVia({kind,...opt('baseUrl',baseUrl),...opt('model',model),...opt('apiKey',apiKey)},{kind,...opt('baseUrl',baseUrl),...opt('apiKey',apiKey)},kind);
    }
    case 'use-found':{
     /* "Ready to use": connects ONE thing the scan found. The id is checked against a fresh scan (never trusted from the card); a key from the environment is read in main and never returned. */
     const type=['key','server','agent'].includes(r.type)?r.type:null,id=text(r.id,60)||'';
     if(!type||!id)return{ok:false,error:'Choose something Acira found.'};
     let report;try{report=safeReport(await privileged('providers.detectAll',{}));}catch(error){return{ok:false,error:plain(error)};}
     if(type==='key'){
      const k=report.keys.find(x=>x.id===id&&x.usable&&!x.added);
      if(!k)return{ok:false,error:'That key is not available on this computer any more.'};
      try{const saved=await privileged('providers.useEnvKey',{id:k.id});announce(k.id,'connected');return{ok:true,...opt('model',text(saved&&saved.model,120))};}catch(error){return{ok:false,error:plain(error)};}
     }
     if(type==='server'){
      const s=report.servers.find(x=>x.id===id&&x.status==='running'&&x.models.length>0);
      if(!s)return{ok:false,error:'That server is not running any more.'};
      const model=text(r.model,120)&&s.models.some(m=>m.id===r.model)?r.model:s.models[0].id;
      if(s.preset)return connectVia({preset:s.preset,model,fields:{baseUrl:s.baseUrl}},{preset:s.preset,fields:{baseUrl:s.baseUrl}},s.preset);
      if(s.kind!=='ollama'&&s.kind!=='lmstudio')return{ok:false,error:'Acira cannot connect that server from here.'};
      return connectVia({kind:s.kind,model,baseUrl:s.baseUrl},{kind:s.kind,baseUrl:s.baseUrl},s.kind);
     }
     const g=report.agents.find(x=>x.id===id&&x.supported&&x.acpId);
     if(!g)return{ok:false,error:'That coding agent is not available.'};
     try{
      const view=await privileged('acp.select',{id:g.acpId,...(r.acknowledge===true?{acknowledge:true}:{})});
      const chosen=Boolean(view&&view.engine===g.acpId);
      if(chosen)announce(g.acpId,'connected');
      return chosen?{ok:true}:{ok:false,error:'That coding agent is not ready yet. Finish its step first, then use it again.'};
     }catch(error){return ackNeeded(error)?{ok:false,code:'needs_ack',error:'This coding agent needs your OK first.'}:{ok:false,error:plain(error)};}
    }
    case 'open-key-page':{
     /* "Get a key": the provider's own key page, found by provider id (the table's https address, or the four core providers'), never an address the card supplies */
     const id=text(r.id,40)||'';
     const core={anthropic:'https://console.anthropic.com/settings/keys',openai:'https://platform.openai.com/api-keys',google:'https://aistudio.google.com/apikey',openrouter:'https://openrouter.ai/keys'};
     let url=Object.prototype.hasOwnProperty.call(core,id)?core[id]:'';
     if(!url){try{const p=(await presetList()).find(x=>x.id===id);url=p&&p.keyUrl&&String(p.keyUrl).startsWith('https://')?p.keyUrl:'';}catch{url='';}}
     if(!url)return{ok:false,error:'That provider has no key page.'};
     try{await a.openExternal(url);return{ok:true};}catch(error){return{ok:false,error:plain(error)};}
    }
    case 'subscriptions':{
     /* the AI plans a person can sign in with (ChatGPT, Claude, Copilot, ...): names, state and the words to show */
     try{return{ok:true,subscriptions:(await subs()).map(safeSub).filter(Boolean)};}catch(error){return{ok:false,error:plain(error),subscriptions:[]};}
    }
    case 'sign-in':{
     /* starts the REAL sign-in (the page opens in a tab); the card then watches `sign-in-status` until it is connected or says why it is not */
     /* via:'system': the sign-in page opens in the person's system browser. While setup is open the browser's own pages are hidden (the layout is not visible), so a page opened in a tab would load where nobody can see it. */
     const id=text(r.id,40)||'';
     /* R101 N8 (spec 105 section 4.4): the sign-in opens in a compact Acira window over the setup card (address field visible, cookies in the profile); the card may ask for the system browser instead (r.via:'system', the quiet "Use another browser" link), and a window that cannot open falls back to it inside the service. A build with no window host keeps the system browser, as before. */
     const windowHost=opts&&opts.browser&&opts.browser.signInWindow,via=r.via==='system'||!windowHost||typeof a.setSignInWindow!=='function'?'system':'window';
     try{if(via==='window')a.setSignInWindow(windowHost);const view=await asPanel('subscriptions.signIn',{id,via});return{ok:true,subscription:safeSub(view)};}catch(error){return{ok:false,error:plain(error)};}
    }
    case 'open-sign-in-page':{
     /* "Open the page again": only the page of a sign-in that is waiting right now (never a link the card supplies) */
     const id=text(r.id,40)||'';
     try{
      const view=(await subs()).find(s=>s&&s.id===id&&s.status==='pending');
      const p=view&&view.pending&&typeof view.pending==='object'?view.pending:null;
      const page=p&&(p.verificationUri||p.authUrl);
      if(!page)return{ok:false,error:'That sign-in is not waiting any more.'};
      await a.openExternal(page);
      return{ok:true};
     }catch(error){return{ok:false,error:plain(error)};}
    }
    case 'sign-in-status':{
     const id=text(r.id,40)||'';
     try{
      const view=(await subs()).find(s=>s&&s.id===id)||null;
      return{ok:true,subscription:safeSub(view),connected:Boolean(view&&view.status==='connected'),models:await modelCount()};
     }catch(error){return{ok:false,error:plain(error)};}
    }
    case 'sign-in-paste':{
     const id=text(r.id,40)||'',code=typeof r.code==='string'?r.code.trim().slice(0,4096):'';
     if(!code)return{ok:false,error:'Paste the code or the address shown after you signed in.'};
     try{const view=await asPanel('subscriptions.paste',{id,code});return{ok:true,subscription:safeSub(view)};}catch(error){return{ok:false,error:plain(error)};}
    }
    case 'sign-in-cancel':{
     const id=text(r.id,40)||'';
     try{const view=await asPanel('subscriptions.cancel',{id});return{ok:true,subscription:safeSub(view)};}catch(error){return{ok:false,error:plain(error)};}
    }
    case 'coding-agents':{
     /* Claude Code, Codex and Gemini CLI found on this computer (the same answer as Settings > Model): what is ready, what needs a step */
     try{
      const view=await asPanel('acp.status',{});
      const agents=(view&&Array.isArray(view.agents)?view.agents:[]).map(x=>({id:text(x&&x.id,40)||'',name:text(x&&(x.name||x.label),80)||'',status:text(x&&x.status,30)||'not_installed',guidance:text(x&&x.guidance,300)||'',installUrl:text(x&&x.installUrl,400)||'',selected:Boolean(x&&x.selected),limited:Boolean(x&&x.isolation==='limited'&&!x.acknowledged),caution:Boolean(x&&x.isolation==='limited'),note:text(x&&x.isolationNote,600)||'',version:text(x&&x.version,40)||'',lines:(x&&Array.isArray(x.isolationLines)?x.isolationLines:[]).slice(0,14).map(l=>({sentence:text(l&&l.sentence,400)||'',say:(()=>{const s={id:text(l&&l.say&&l.say.id,60)||''},q=l&&l.say&&l.say.p;if(q&&typeof q==='object'){const p={};for(const [k,v] of Object.entries(q).slice(0,4))if(/^\w{1,20}$/.test(k)&&(typeof v==='number'||(typeof v==='string'&&v.length<=80)))p[k]=v;if(Object.keys(p).length)s.p=p;}return s;})()})).filter(l=>l.sentence),setupLines:(x&&Array.isArray(x.setupLines)?x.setupLines:[]).slice(0,3).map(l=>({sentence:text(l&&l.sentence,400)||'',say:{id:text(l&&l.say&&l.say.id,60)||'',p:{name:text(l&&l.say&&l.say.p&&l.say.p.name,80)||''}}})).filter(l=>l.sentence)})).filter(x=>x.id);
      return{ok:true,agents,engine:text(view&&view.engine,40)||''};
     }catch(error){return{ok:false,error:plain(error),agents:[]};}
    }
    case 'choose-coding-agent':{
     const id=text(r.id,40)||'';
     try{
      const view=await asPanel('acp.select',{id,...(r.acknowledge===true?{acknowledge:true}:{})});
      const chosen=Boolean(view&&view.engine===id);
      if(chosen)announce(id,'connected');
      return{ok:chosen,...(chosen?{}:{error:'That coding agent is not ready yet. Finish its step first, then choose it again.'})};
     }catch(error){return ackNeeded(error)?{ok:false,code:'needs_ack',error:'This coding agent needs your OK first.'}:{ok:false,error:plain(error)};}
    }
    case 'setup-coding-agent':{
     /* R101 W-UX: the one-time connector step of a coding agent (the same call as the panel's "Set up"): without it the first-run list showed
        "needs a one-time setup" with no button at all, a dead end */
     const id=text(r.id,40)||'';
     try{const out=await asPanel('acp.setup',{id});return out&&out.ok===false?{ok:false,error:text(out.message,300)||'The connector could not be set up. Try again.'}:{ok:true};}catch(error){return{ok:false,error:plain(error)};}
    }
    /* ACCT-ID3: the browser's profile place shows this profile's AGENT account (masked e-mail, name, picture: never a token) and can end that session. Main checked the sender of acira:agentic-setup. */
    case 'account-state':case 'account-sign-out':{
     const id=text(r.profileId,120)||'';const auth=a.cloudAuth;
     if(!auth||!id||!/^[A-Za-z0-9_.:-]{1,120}$/.test(id))return{ok:false};
     try{
      if(r.action==='account-sign-out'){const h=auth.profile(id).ipcHandlers()['account.signOut'];if(typeof h!=='function')return{ok:false};await h({});return{ok:true};}
      const s=auth.state(id),acc=(s&&s.account)||{};
      return{ok:true,configured:Boolean(auth.configured),signedIn:acc.signedIn===true,...(acc.signedIn===true?{name:text(acc.name,80)||'',emailMasked:text(acc.emailMasked,120)||'',picture:typeof acc.picture==='string'&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(acc.picture)&&acc.picture.length<=100000?acc.picture:''}:{})};
     }catch{return{ok:false};}
    }
    /* PLANS (24 Dec 2026): the plan card on Settings > Account and Settings > Your AI: this profile's AGENT plan as plain numbers (tasks left this month, the plan's state, its renewal or end), never a token, an e-mail or an id. */
    case 'account-plan':{
     const id=text(r.profileId,120)||'';const auth=a.cloudAuth;
     if(!auth||!id||!/^[A-Za-z0-9_.:-]{1,120}$/.test(id))return{ok:false};
     try{
      const s=auth.state(id)||{},acc=s.account||{},b=s.billing||{},g=s.guardCredits,t=s.tasks,n=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null;
      if(acc.signedIn!==true)return{ok:true,configured:Boolean(auth.configured),signedIn:false};
      const factor=g&&n(g.factor)&&g.factor>0?g.factor:0;
      const left=factor&&n(g.left)!==null?Math.floor(g.left/factor):t&&n(t.limit)&&n(t.remaining)!==null?Math.floor(t.remaining):null;
      const limit=factor&&n(g.limit)?Math.max(1,Math.floor(g.limit/factor)):t&&n(t.limit)?Math.floor(t.limit):null;
      /* what is used, as the panel's own meter counts it (features/account/model.ts creditsView, for an older server tasksView): settled credits of the limit, full only when they are used up; tests/agent-plan-card.test.ts holds the two together */
      const usedPercent=g&&n(g.limit)&&g.limit>0&&n(g.used)!==null?(g.used>=g.limit||(n(g.left)===0&&!n(g.held))?100:Math.round(100*g.used/g.limit)):t&&n(t.limit)&&n(t.remaining)!==null?(t.remaining<=0?100:Math.round(100*Math.min(t.limit,Math.max(n(t.used)||0,t.limit-t.remaining))/t.limit)):null;
      /* what Plus gives, from the same answer's per-plan limits, else from the public plans answer; neither: nothing is said */
      const pub=(()=>{try{const c=auth.profile(id).cloud;return c&&typeof c.publicPlans==='function'?c.publicPlans():null;}catch{return null;}})();
      const plusCredits=n(s.plans&&s.plans.plus&&s.plans.plus.limits&&s.plans.plus.limits.credits)||n(pub&&pub.plans&&pub.plans.plus),per=factor||n(pub&&pub.perTask)||0,plusTasks=plusCredits&&per?Math.floor(plusCredits/per):null;
      const plan=['free','plus','pro','team'].includes(acc.plan)?acc.plan:'free',status=b.status||acc.status;
      const state=plan==='free'?(status==='past_due'?'grace_over':status==='canceled'?'ended':acc.insider===true?'insider':'free'):status==='past_due'?'grace':(b.cancelAtPeriodEnd||b.endsAt)?'cancel':status==='trialing'?'trial':'active';
      const helpers=Math.max(1,Math.floor(n(s.entitlements&&s.entitlements.maxParallelWorkers)||1));
      return{ok:true,configured:Boolean(auth.configured),signedIn:true,emailMasked:text(acc.emailMasked,120)||'',plan,state,helpers,left,limit,usedPercent,plusTasks,periodEnd:n(factor?g.periodEnd:t&&t.periodEnd),renewsAt:n(b.renewsAt)||n(acc.periodEnd),endsAt:n(b.endsAt),graceEndsAt:n(b.graceEndsAt),amount:Number.isInteger(b.amount)&&b.amount>0?b.amount:null,currency:typeof b.currency==='string'&&/^[a-z]{3}$/i.test(b.currency)?b.currency.toUpperCase():null};
     }catch{return{ok:false};}
    }
    case 'choose':{
     /* only REMEMBERS which way the person leans (the panel offers it next). It connects nothing, and says so: ok:false + connected:false. */
     const kind=['key','subscription','claude-code','acira'].includes(r.kind)?r.kind:null;
     if(kind&&settings)settings.set('agentSetupChoice',kind);
     return{ok:Boolean(kind),connected:false};
    }
    case 'posture':{ /* R101 UI-1: "How careful should Acira be?" in first-run setup: the default posture of every new chat (the panel's state/app.ts reads setting `defaultPosture`); a chat's own menu still changes it per chat */
     if(settings&&['read_only','ask_first','skip_confirmations'].includes(r.value))settings.set('defaultPosture',r.value);
     return{ok:true};
    }
    case 'recording':{
     if(settings){
      if(r.on===true)settings.set('recordingEnabled',true);
      else{settings.set('recordingPromptDeclines',1);settings.set('recordingPromptSnoozeUntil',Date.now()+7*24*60*60*1000);}
     }
     return{ok:true};
    }
    case 'start':{
     const objective=typeof r.objective==='string'?r.objective.trim():'';
     if(!SETUP_STARTERS.includes(objective))throw new Error('That is not one of the starter tasks.');
     // 98 D11: the starter runs in the conversation's home: THIS New Tab becomes the chat page (never the side panel, which belongs to a page the person asked about)
     if(!await ensureView())throw new Error('COMPOSER_UNAVAILABLE');
     raiseWindow();
     const here=safeContext(),tab=here&&typeof here.tabId==='string'&&!/^https?:/i.test(String(here.url||''))&&!CHAT_PAGE.test(String(here.url||''))?here.tabId:null;
     const started=await startFromText(objective);
     const home=openChatTab(started?started.chatId:null,tab);
     return{ok:true,...(started?{chatId:started.chatId,runId:started.runId}:{draft:true}),...(home?{tabId:home}:{})};
    }
    default:throw new Error('Unknown setup action');
   }
  },
  /**
   * "Stop Acira on this tab" (the presence menu on the address field, the tab's context menu): stops the ONE run that holds tab `tabId` of this window, which reaches every worker of that
   * run (the runtime's own stop). A tab no run holds, or one of another window, is a no-op ({ok:true, stopped:false}). Never starts the agent. main.cjs checks the sender.
   */
  async stopTab(tabId){
   if(disposed||!agent||typeof tabId!=='string'||!tabId||!agent.host||typeof agent.host.claimRunId!=='function'||typeof agent.invoke!=='function')return {ok:true,stopped:false};
   // UX pass FA (U2-24): an Acira chat tab holds a chat, not a page a run claims: its "Stop this task" stops that chat's own live run(s) (the runtime's own stop, every worker of it)
   const heldChat=chatTabs.get(tabId);
   if(heldChat&&typeof agent.liveRunsOfChat==='function'){
    try{
     const ids=agent.liveRunsOfChat(heldChat);
     for(const runId of ids)await agent.invoke('stop',{runId});
     return ids.length?{ok:true,stopped:true,runId:ids[0]}:{ok:true,stopped:false};
    }catch(error){log('stopTab (chat tab) failed:',error&&error.message);return {ok:false,stopped:false};}
   }
   try{
    const host=agent.host;
    let win=null;try{win=window();}catch{win=null;}
    const owner=typeof host.windowOfTab==='function'?host.windowOfTab(tabId):null;
    if(owner&&win&&owner!==win)return {ok:true,stopped:false};
    const runId=host.claimRunId(tabId);
    if(!runId)return {ok:true,stopped:false};
    await agent.invoke('stop',{runId});
    // UX pass FD (U2-25): stopped from the page (the lights menu, the tab menu, the pill): the lights and the pill vanish, so say it once, on the page, in the browser's own toast. Never over a chat page or the side panel
    // (they say it themselves and the toast would sit on their composer).
    try{if(adapter&&!chatTabNow()&&!chatPaneNow()&&!sideShown())adapter.dispatch({type:'toast',text:'Task stopped. What was done so far is kept.'});}catch{/* the toast is only a courtesy */}
    return {ok:true,stopped:true,runId};
   }catch(error){log('stopTab failed:',error&&error.message);return {ok:false,stopped:false};}
  },
  /**
   * "Take over" / "Hand back to Acira" on a tab's presence menu: the same two core paths the pill and the in-page bar use (`takeover.start` / `takeover.handback`) for the run that holds tab `tabId` of
   * this window, so the input guard, the exact-step resume and "a hand-back resumes only through the existing path" are exactly as they were. A tab no run holds, or one of another window: {ok:true, done:false}.
   */
  takeOver(tabId){return takeoverCall('takeover.start',tabId);},
  handBack(tabId){return takeoverCall('takeover.handback',tabId);},
  /**
   * The pointer rested on the chat's button (main.cjs 'acira:agentic-warm': the browser window only, never a private or Tor one): the chat's view is made and loaded ahead of the press,
   * hidden, by the very start a press uses (ensureView: one view per window; a press during it joins it, never a second start or view). 25 Dec 2026, measured on a person's set-up, 5 cold
   * starts: a first opening waited 0.28 s for the view's process and page before anything moved (0.47 s in all), a later one 0.03 s (0.19 s).
   * Only for somebody who uses the chat (usesChat), and only while the core runs: it is NEVER started for a pointer (the interface starts it with the window when the agent is on; where it
   * does not run, the press opens the chat as always). Never during first-run setup, never with the agent off. Nothing is shown, bound to a tab or focused, no chat is made, and the page
   * asks the person's AI and their account for nothing, and nothing about the site in front, before it is first on screen (apps/agent-panel ipc/client.ts, features/rules/SitePosture.tsx).
   * A start that fails says nothing: the press says it. Pressed (or asked for by any other door, or shown) within WARM_KEEP_MS, 30 s, the view stays for the session exactly as after a
   * press and a close; otherwise it goes again, and so it does at once when the window turns to another profile. Resolves true when the view is there.
   * With the pointer at rest 0.3 s before the press: first movement after 0.135 s instead of 0.28, settled after 0.31 to 0.33 s instead of 0.47 to 0.48 (5 cold starts each).
   */
  async warm(){
   if(disposed)return false;
   if(view&&!viewUsed&&warmTimer&&!opening){keepWarmFor(view);return true;} // the pointer is back on the button: the time starts again
   if(view||opening)return Boolean(view);
   if(!agentSwitch.enabled()||suspended())return false;
   const a=agentMain.peek();
   if(!a)return false;
   if(!await usesChat(a))return false;
   if(disposed||!agentSwitch.enabled()||suspended()||agentMain.peek()!==a)return false; // what changed while the question was out
   let made=false;try{made=await ensureView({quiet:true});}catch{made=false;}
   if(made&&view&&!viewUsed&&!disposed)keepWarmFor(view); // nobody pressed meanwhile: it has WARM_KEEP_MS
   return made;
  },
  /** The toolbar button / Mod+Shift+Y: THIS tab's side panel (on a chat page: that page's composer, nothing else). Returns whether the side panel is shown afterwards. */
  async toggle(){
   if(!agentSwitch.enabled())return false;
   if(disposed)return false;
   // While first-run setup covers the page area the panel stays hidden by design (suspended()); the person is told why, not left with nothing: the chrome's setup card takes focus and says one line.
   try{if(suspended())panel.chromeState({...(agent&&typeof agent.badgeOf==='function'?agent.badgeOf(panel):{running:0,awaiting:0}),needsSetupAt:Date.now()});}catch{/* chrome closing */}
   // a chat page (or a chat pane of a split) is on screen: the button goes to its composer; it never flips a hidden panel (98 D7)
   if(chatTabNow()||chatPaneNow()){
    if(!await ensureView())return false;
    if(live()){view.webContents.focus();shell({type:'focus-composer'});}
    return false;
   }
   const tab=activeTab();
   if(!tab)return false;
   // An Acira section of Settings is in front (the nav group Acira: Your AI, Rules ...): this ONE view is laid over that section's slot and draws its rows (96 §4.9), so no side panel can stand beside
   // it, and sideShown() is false there. The press used to bind the tab unseen and end in nothing, and the next press unbound it again (review, 25 Dec 2026: a new person who had just connected the
   // AI on Settings > Your AI pressed the key five times; after an odd number of presses the panel came by itself on the next page). It leads to the chat's own page instead: the Acira tab if the
   // window has one, else a new one beside Settings; nothing is bound. There the key goes to the box, as above.
   if(settingsNow()){try{openChatTab(null,null);}catch(error){log('the agent key on Settings: the chat page did not open:',error&&error.message);}return false;}
   if(view&&sideTabs.has(tab)){unbind(tab);return sideShown();}
   const resume=closedSide.get(tab);closedSide.delete(tab);
   let resumeChat=null;try{if(resume&&agent&&typeof agent.liveRunsOfChat==='function'&&agent.liveRunsOfChat(resume).length>0)resumeChat=resume;}catch{resumeChat=null;}
   if(!await openSide(tab,resumeChat))return false;
   if(live())shell({type:'focus-composer'});
   return sideShown();
  },
  /**
   * The blocking auto-open (98 §A, once per run): a run is blocked on the person (approval, take-over / help, grant, lease) while they are looking at a tab that run drives and its chat is not
   * on screen. `info`: {runId, chatId, tabIds: the tabs the run claims}. Opens the side panel on THAT tab, bound to the run's chat, and never again for that run: the token is written FIRST,
   * so a crash, a ×, a worker restart or a second block cannot reopen it. Never on another tab, never while the chat is shown, never for the plan card (awaiting_rules is not a block).
   */
  async autoOpen(info){
   if(disposed||autoOpenBusy)return false;
   const runId=info&&typeof info.runId==='string'?info.runId:'',chatId=info&&typeof info.chatId==='string'?info.chatId:'';
   const tabIds=Array.isArray(info&&info.tabIds)?info.tabIds:[];
   if(!runId||!chatId||!agent||!agent.store||!agent.store.settings)return false;
   if(!require('./behaviour.cjs').enabled(agent.store.settings,'behaviour.sidePanelAutoOpen'))return false; // SIDE-5: Settings > Acira > Behaviour "Open the side panel when a task on this tab needs me" is off; read now, so the row needs no restart (no token is spent)
   autoOpenBusy=true;
   try{
    const win=window();if(!win||win.isDestroyed()||!win.isFocused()||suspended())return false;
    const tab=activeTab();
    if(!tab||!tabIds.includes(tab))return false;
    if(sideShown()||chatTabNow()||chatPaneNow()||settingsNow())return false; // the chat (or a panel) is already in front
    if(!view){if(!await ensureView()||activeTab()!==tab)return false;} // the view is made only now that the person really is where the run is blocked
    const seen=agent.store.settings.get('sidePanelAutoOpened',[]),list=Array.isArray(seen)?seen:[];
    if(list.includes(runId))return false;
    agent.store.settings.set('sidePanelAutoOpened',[...list,runId].slice(-500)); // the token first
    bind(tab,chatId); // UI-10: it slides in like any other opening
    return true;
   }catch(error){log('auto-open failed:',error&&error.message);return false;}
   finally{autoOpenBusy=false;}
  },
  /** The Acira box (New Tab, address bar): validated, replay-protected, and the run starts at once (no draft is held).
   *  Round 101 (G3): ONE AI mode. The box's mode ('ask', or the older 'agent', or none) never picks a posture: the run uses the chat's default posture and the engine and the model decide whether anything acts (the card, the rules).
   *  96 §3: the conversation's home is the chat page. From the New Tab, that tab BECOMES the chat page; from the address bar on a site, the run starts first
   *  (the active page is its context, core attachActive) and a new chat page opens next to the site, which stays as it was. */
  async openComposer(input){
   const at0=Date.now(),mark=what=>log('composer hand-off: '+what+' +'+(Date.now()-at0)+'ms');
   const queued=intents.add(input);
   if(queued.state!=='queued')return queued;
   const asked=composerRequest(input);
   // Audit 99 HND-1 / PRF-1. From the New Tab the renderer has already made THIS tab the chat page and painted the first frames (the box with its text, the message, a live line). The agent view
   // stays hidden (the `handoff` hold) until the chat exists and the panel has drawn it, then takes over under the same pixels. The hold is ALWAYS released: when the chat is drawn, on any
   // error, and after HOLD_MS whatever happens (a start that hangs must never leave the tab without its chat).
   const HOLD_MS=3500,DRAWN_MS=900,SETTLE_MS=40,TIMELINE_MS=330; // TIMELINE_MS: the browser's hand-off layer (boxGlide.ts HANDOFF, 300ms + a frame margin) is done; the view never appears under a glide that is still moving
   // Round 101 S-11 (D7): with no AI connected yet the New Tab STAYS (no acira://chat flip, no hand-off): the side panel opens beside it on the connect view with the typed text kept as the draft (startFromText announces it).
   let connectFirst=modelMissing&&asked.source!=='omnibox'&&asked.place!=='side'&&typeof asked.tab_id==='string'&&Boolean(asked.tab_id);
   // the first-paint answer (a read of the database) may be stale: when the agent runs, ask it
   if(connectFirst){try{const live=await ensure(),list=await live.invoke('providers.list');if(Array.isArray(list)&&(list.length>0||await codingAgentReady(live)))connectFirst=false;}catch{/* unknown: the first-paint answer stands */}}
   const home=!connectFirst&&asked.source!=='omnibox'&&asked.place!=='side'&&typeof asked.tab_id==='string'&&asked.tab_id?asked.tab_id:null;
   const release=()=>{if(home&&handoff.delete(home)){try{relayout();}catch{/* closing */}}};
   let holdTimer=null;
   if(home){
    handoff.add(home);holdTimer=setTimeout(release,HOLD_MS);
    // Audit 99 D2: the New Tab box's suggestion list goes away at once, not with its exit animation (the box glides away; the list's exit was left floating over the page). Only this hand-off path does it; every other close keeps the browser's own exit.
    try{if(adapter&&typeof adapter.hideSuggestions==='function')adapter.hideSuggestions();}catch(error){log('suggestions not hidden:',error&&error.message);}
    // the tab is the chat page, named after its first message, from the first moment (the renderer cannot send tab.chatTitle: this is the only place that can); CHR-3
    try{if(adapter){adapter.dispatch({type:'tab.navigate',url:'acira://chat',tabId:home});adapter.dispatch({type:'tab.chatTitle',id:home,title:require('./continue-strip.cjs').handOffTitle(asked.objective)||String(asked.objective).replace(/\s+/g,' ').trim().slice(0,60)});}}catch(error){log('chat tab not flipped early:',error&&error.message);}
   }
   /** The panel (hidden) has the chat and its first message in its DOM: it paints at once when shown. Gives up after DRAWN_MS. */
   const chatDrawn=async chatId=>{
    const until=Date.now()+DRAWN_MS;
    while(live()&&Date.now()<until&&handoff.has(home)){
     try{if(await view.webContents.executeJavaScript("window.__aciraViewing===" + JSON.stringify(String(chatId)) + "&&Boolean(document.querySelector('.ap-chat[data-chat-id=\"" + String(chatId).replace(/[^\w-]/g,'') + "\"] .ap-bubble--user'))",false))return true;}catch{return false;}
     await new Promise(resolve=>setTimeout(resolve,30));
    }
    return false;
   };
   try{
    if(!await ensureView())throw new Error('COMPOSER_UNAVAILABLE');
    mark('view ready');
    const started=await startFromText(asked.objective,{posture:asked.posture,providerId:asked.provider_id,model:asked.model,effort:asked.effort,attachTabs:asked.attach_tabs,forceCard:asked.force_card===true});/* R101 UI-14: the choice made in the New Tab box's controls row (each part optional; start-task.cjs validates it again) */
    mark('run started');
    intents.finish({request_id:asked.request_id,disposition:'transferred'});
    // UX pass FD (U2-17/U2-18, 99 section 26.1): a question or task typed in the address bar of a SITE keeps that site in view, side by side with the conversation, never in a full chat page that hides it.
    // Behaviour > "Questions about the page I'm on open in" decides how: the side panel (default) or an Acira tab in the browser's own split (needs room for both panes, else the side panel).
    const siteTab=asked.source==='omnibox'&&asked.place!=='side'?omniSiteTab(asked):null;
    const siteHow=siteTab?(b8Row('behaviour.pageQuestionsOpenIn')==='tab'&&splitRatioFor()!==null?'split':'side'):null;
    if(siteHow==='split'){
     const chatTab=openChatTab(started?started.chatId:null,null,{typed:true});
     if(chatTab&&!panel.sideBySide(siteTab,{user:true,chatTab})&&live())view.webContents.focus(); // no split possible after all: the chat tab is in front, say nothing more
    }else if(asked.place==='side'||siteHow==='side'){
     // "Ask beside this page" (address bar only, composer-intents): the conversation stays beside the page it is about, on THAT tab only
     const tab=siteTab||(typeof asked.tab_id==='string'&&asked.tab_id?asked.tab_id:activeTab());
     if(tab&&!(chatTabNow()||chatPaneNow())){
      bind(tab,started?started.chatId:null);
      if(live()&&tab===activeTab())view.webContents.focus();
      if(started)shell({type:'open-chat',chatId:started.chatId});
     }else openChatTab(started?started.chatId:null,null);
    }else if(connectFirst){
     // the draft is already in the panel (no model: startFromText kept it); the panel opens beside the New Tab, which stays as it is
     if(!started&&!chatTabNow()&&!chatPaneNow())bind(asked.tab_id,null);
     else openChatTab(started?started.chatId:null,null);
    }else if(home){
     // the tab is bound to the chat (the view is still held), the panel draws the thread hidden, then the view appears and the browser's layer goes
     openChatTab(started?started.chatId:null,home);
     if(started){named.add(started.chatId);await chatDrawn(started.chatId);}
     mark('chat drawn');
     {const s=look(),wait=!s.reducedMotion&&s.animationSpeed!=='off'?TIMELINE_MS-(Date.now()-at0):0;if(wait>0&&handoff.has(home))await new Promise(resolve=>setTimeout(resolve,wait));}
     // 96 §4.2: the page forms like the box that glided in: no entry animation for the composer (the box's twin sat there); with reduced motion or the speed Off there was no glide
     {const s=look();if(!s.reducedMotion&&s.animationSpeed!=='off')arrival='box';}
     // The view's FIRST visible frame must be the chat page. A hidden view shows its last old frame (an old chat, the side layout, an opaque ground) for a moment when it appears, so the surface,
     // the transparent ground and the page layout are made right while it is still out of sight, and it draws two frames off-screen (left of the window) before release() puts it in place.
     if(started&&live()&&handoff.has(home)){
      try{
       setSurface('page',home);
       const area=panelBounds(pageBounds(),true);
       /* R101 W-GLIDE (founder W15): a view that is off-screen draws NO frames (its rAF never fires: this wait always ran out its 400 ms, and the first frame on screen was the old surface: the side layout, flashing before the chat). So it is warmed IN PLACE, visible to the compositor, but UNDER the browser's own view (index 0): the chat ground the chrome draws is opaque, nothing shows, the view draws its two frames in ~40 ms, and release() raises it above the page already drawn. */
       if(area){view.setBounds(area);view.setVisible(true);try{const w=window();if(w&&!w.isDestroyed()){w.contentView.addChildView(view,0);/* build 37: reordered to the bottom, never taken out of the window first (out and in again is a hidden / visible pair for Chromium, right when the view should draw its two frames) */}}catch{/* the window is closing */}}
       await Promise.race([view.webContents.executeJavaScript('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,20))))',false),new Promise(resolve=>setTimeout(resolve,400))]);
       mark('chat page drawn off-screen');
      }catch(error){log('hand-off warm-up failed:',error&&error.message);}
     }
     release();
     await new Promise(resolve=>setTimeout(resolve,SETTLE_MS));
     mark('chat on screen');shell({type:'handoff-landed'});/* R101 W-GLIDE: the same tick as the reply below that cuts the browser's hand-off layer: the view draws its plate's field and the message's fill now (page.css html[data-landing]), so two translucent fills never stack and nothing cross-fades */
    }else openChatTab(started?started.chatId:null,null,{typed:true}); // address bar (omnibox): BOX-7, B6's opts.typed
    if(!started)return{request_id:asked.request_id,state:'transferred'};
    return{request_id:asked.request_id,state:'transferred',chat_id:started.chatId,run_id:started.runId};
   }catch(error){
    try{intents.finish({request_id:asked.request_id,disposition:'dismissed'});}catch{/* already settled */}
    throw error;
   }finally{
    if(holdTimer)clearTimeout(holdTimer);
    release();
   }
  },
  /** The chats of this window for the browser's own doors (sidebar section, toolbar menu, notices: {chats, counts}; never the New Tab), or null in a private / Tor / secured window or before the agent has started
   *  (a door never starts the agent just to draw itself). */
  /**
   * R101 W8: what a chat row's menu does from the browser's own doors (the sidebar's Chats section, the toolbar button's menu): {chatId, action: facts | rename | delete | fork | pin | stop | openTab | replay}.
   * agent-main's chatDo acts with the core's own chat commands for THIS window's profile (so another profile's chat never answers); this method only lends it the agent view: it tells the view what changed
   * (its lists, its open chat and its marks then agree at once), opens a chat in a new Acira tab, and brings a replay forward (the view is made first when it does not exist yet, and the open-replay message is
   * repeated while it loads, as "All chats" is). Nothing here sends a message to a model, starts a run or touches a page.
   */
  async chatAction(request){
   try{
    /* ACCT-ID8: the browser's profile MENU is drawn in the overlay page, whose only door to the agent is this one (main lets chrome and overlay through, never private / Tor). Its two account rows ask here:
       the same two answers the Settings > Profiles place gets through setupAction. `chatId` carries the profile id (it must be one of this window's own profiles, else this window's active one); title / pinned are ignored. */
    if(request&&(request.action==='account-state'||request.action==='account-sign-out')){
     let id=panel.profileId();
     try{const own=adapter.state().browserProfiles.filter(p=>!p.private).map(p=>p.id);if(typeof request.chatId==='string'&&own.includes(request.chatId))id=request.chatId;}catch{/* the active profile */}
     return id?await panel.setupAction({action:request.action,profileId:id}):{ok:false};
    }
    const a=agentMain.peek();
    if(disposed||!a||typeof a.chatDo!=='function')return {ok:false};
    return await a.chatDo(panel,request,{
     shell:message=>{try{if(live())shell(message);}catch{/* no view yet: it reads the lists when it opens */}},
     openTab:chatId=>panel.openChatInNewTab(chatId),
     // a fresh chat: one more Acira tab, and the view starts a new conversation in it (it keeps showing the last chat otherwise); sent again once the view has loaded, which does nothing when it is already fresh
     newChat:async()=>{
      if(!view&&!await ensureView())return false;
      let tabId=openChatTab(null,null,{fresh:true});
      // the browser folds a second typed acira://chat into the window's Acira tab (no new tab is made): that tab then comes forward and starts the fresh conversation itself, as its own "New chat" does
      if(!tabId){const home=aciraTabOf();if(home){if(adapter.state().activeTabId!==home.id)adapter.dispatch({type:'tab.select',id:home.id});tabId=home.id;surfaceKey='';relayout();}}
      if(!tabId)return false;
      const send=()=>{try{if(live())shell({type:'new-chat',force:true});}catch{/* closing */}};
      send();setTimeout(send,600);
      return true;
     },
     watch:async(chatId,runId)=>{
      if(!view&&!await ensureView())return false;
      const done=await panel.revealRun({chatId,runId});
      const send=()=>{try{if(live())shell({type:'open-chat',chatId,runId,replay:true});}catch{/* closing */}};
      send();setTimeout(send,700);setTimeout(send,1800);
      return done;
     },
    });
   }catch(error){log('chat action failed:',error&&error.message);return {ok:false};}
  },
  async continueStrip(){
   try{
    if(disposed||!adapter||adapter.restricted())return null;
    const a=agentMain.peek();
    return a&&typeof a.continueOf==='function'?await a.continueOf(panel):null;
   }catch{return null;}
  },
  /** The Ask Acira shortcut (quick-ask.cjs): what this window offers to scope a question to, or null for a private / Tor / secured window or a closing one. */
  quickAskTarget(){
   try{
    if(disposed||!adapter||adapter.restricted())return null;
    const win=window();if(!win||win.isDestroyed())return null;
    const ctx=safeContext();
    return{window:win,title:ctx&&typeof ctx.title==='string'?ctx.title:'',panel};
   }catch{return null;}
  },
  /** The question typed into the Ask Acira mini window: the panel opens on a new chat for it, in front, with the active tab as the page it is about. */
  async quickAsk(text){
   if(disposed)throw new Error('COMPOSER_UNAVAILABLE');
   const objective=typeof text==='string'?text.trim().slice(0,4000):'';
   if(!objective)return{ok:false};
   if(!await ensureView())throw new Error('COMPOSER_UNAVAILABLE');
   // beside the page the person is on (that tab only); from a chat page, which already is the conversation's surface, the answer gets a chat page of its own
   const tab=activeTab(),onPage=pageNow()||!tab||b8Row('behaviour.quickAskOpens')==='page'; // Behaviour > "The Ask Acira shortcut opens: Side panel / Chat page"
   if(!onPage)bind(tab,null);
   try{const win=window();if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();}}catch{/* closing */}
   const started=await startFromText(objective);
   if(onPage)openChatTab(started?started.chatId:null,null);
   else if(started&&tab){sideTabs.set(tab,started.chatId);relayout();pushState();syncShown();}
   return{ok:true,...(started?{chatId:started.chatId,runId:started.runId}:{draft:true})};
  },
  /** Shields menu "Select an element for agent rules": the page picker runs, the result goes to the panel and to the core's element-rule flow. */
  async captureTarget(choose){
   if(disposed)throw new Error('TARGET_CAPTURE_UNAVAILABLE');
   await ensure();
   const held=await choose(()=>!disposed);
   // RU-1: the picker hands back a hold {payload:{source,target}, release}. Turn it into the same rule-shaped pick the Settings "Pick an element" flow gets, release the hold at
   // once (a rule pick has no receipt; keeping it would leave the page blocked for input until it times out) and give the result to the panel, which opens Rules > Elements prefilled.
   let pick=null;
   try{pick=normalizePick(held&&held.payload);}
   finally{try{if(held&&typeof held.release==='function')held.release();}catch{/* already closed */}}
   if(disposed)throw new Error('TARGET_CAPTURE_UNAVAILABLE');
   if(!pick)throw new Error('TARGET_METADATA_UNSUPPORTED');
   // 98 D12: the pick is handed to Rules in Settings > Acira (the one settings destination), once that page has reported its slot; the side panel is never opened for it
   if(!await ensureView())throw new Error('TARGET_CAPTURE_UNAVAILABLE');
   pendingTarget={pick,at:Date.now()};
   const opened=await openSettingsPage('rules');
   if(!opened)pendingTarget=null;
   return{selected:true,...(opened?{}:{delivered:false})};
  },
  /** R101 UI-1: the agent was switched on or off (agent-switch.cjs, from setSwitch in any window). Off: this window's side panels close; either way the chrome is told (its state carries `enabled`) and the Ask Acira shortcut follows. */
  agentSwitched(on){
   if(disposed)return;
   if(!on){/* the pages its tasks opened stay as the person's own tabs: out of the Acira group, not muted (browser-host.cjs keepAllPages) */try{const h=agent&&agent.host;if(h&&typeof h.keepAllPages==='function')h.keepAllPages();}catch(error){log('keeping the pages the agent opened failed:',error&&error.message);}
    try{for(const tab of [...sideTabs.keys()])sideTabs.delete(tab);relayout();pushState();syncShown();}catch(error){log('closing the side panel failed:',error&&error.message);}
    /* SEC-REAL-2: this window lets go of the core that setSwitch is about to shut down (a later ON attaches the new one; `agent||await ensure()` must never reach the old one) */
    try{if(typeof unregister==='function')unregister();}catch{/* gone */}
    try{if(typeof removeWindow==='function')removeWindow();}catch{/* gone */}
    /* PIXEL (rule zero): with the agent OFF no agent web contents lives in the window. The side panels above are only hidden; the panel view itself (a loaded renderer) was kept for the rest of the session after an ON then OFF in the same run. Let go of it here: a later ON builds a fresh one for the new core (ensureView; place() already treats a missing view as 'not made yet'). */
    if(warmTimer){clearTimeout(warmTimer);warmTimer=null;}
    try{const gone=view;view=null;if(gone){const w=window();try{if(w&&!w.isDestroyed())w.contentView.removeChildView(gone);}catch{/* closing */}if(!gone.webContents.isDestroyed())gone.webContents.close({waitForBeforeUnload:false});}}catch(error){log('closing the agent view failed:',error&&error.message);}
    unregister=null;removeWindow=null;agent=null;}
   try{const a=agentMain.peek();if(!on)quickControl.apply(false);else if(a)quickControl.apply(quickControl.wanted(a.store&&a.store.settings));/* not running yet: the shortcut is claimed when the agent attaches, as before */}catch{/* no shortcut in this process */}
   /* SEC-REAL-2: ON again: what runs without anyone opening the panel (turned-on schedules, "Let other apps control Acira") comes back by the same check as at launch */
   if(on&&!agentMain.peek()){try{if(process.env.ACIRA_AGENT_TEST==='1')ensure().catch(failed);else{const wake=needsAgent({userData:electron.app.getPath('userData'),argv:process.argv,log});if(wake.needed){log('starting the agent in the background after it was switched on:',wake.reasons.join(','));ensure().catch(failed);}}}catch(error){log('wake check failed:',error&&error.message);}}
   try{panel.chromeState(lastCounts);}catch{/* the chrome is closing */}
  },
  watchPolicy(){if(!disposed)hookManaged();},
  /** R101 UI-1: the switch's ONE writer (aciraAgentic.agentSwitch; main.cjs checked the sender). {enabled}: off stops every task first (Stop reaches all of them), then answers {ok, enabled}. Never touches AI-free mode: the two are separate things. */
  async setSwitch(request){
   const r=request&&typeof request==='object'?request:{};
   if(typeof r.enabled!=='boolean')return{ok:false,error:'enabled must be true or false'};
   if(!r.enabled){try{const a=agentMain.peek();if(a)await a.invoke('stopAll');}catch(error){log('stopping the tasks before switching the agent off failed:',error&&error.message);}}
   const out=agentSwitch.set(r.enabled);
   /* SEC-REAL-2: OFF means nothing agent-related runs or listens any more: the core (schedules, the local agent endpoint, connectors, the phone listener, recording) is shut down, not just hidden */
   if(!r.enabled){await shutDownAgentCore(log);if(hookedManaged&&!agentMain.peek())try{hookedManaged.dispose();}catch{/* gone */}}/* the person's own OFF: no watch either */
   return{ok:true,enabled:out.enabled&&!(typeof agentSwitch.forbiddenByOrganisation==='function'&&agentSwitch.forbiddenByOrganisation())};
  },
  dispose(){
   if(disposed)return;
   try{if(typeof offSwitch==='function')offSwitch();}catch{/* gone */}
   disposed=true;if(warmTimer){clearTimeout(warmTimer);warmTimer=null;}try{lightbox.dispose();}catch{/* gone */}if(arrivalHold){clearTimeout(arrivalHold.timer);arrivalHold=null;}if(followTimer){clearTimeout(followTimer);followTimer=null;}for(const t of viewCheckTimers)clearTimeout(t);viewCheckTimers=[];if(arrivalTimer){clearTimeout(arrivalTimer);arrivalTimer=null;}try{if(electron.ipcMain&&typeof electron.ipcMain.removeListener==='function')electron.ipcMain.removeListener('acira:agentic-chrome-card',onChromeCard);electron.ipcMain.removeListener('acira:agentic-refused',onRefused);}catch{/* closing */}try{if(privateKeys&&privateKeys.wc&&!privateKeys.wc.isDestroyed())privateKeys.wc.removeListener('before-input-event',privateKeys.onKey);}catch{/* closing */}glideStop();sideTabs.clear();watcher.stop();intents.close();created.delete(panel);if(modelTimer)clearInterval(modelTimer);
   try{if(unregister)unregister();}catch{/* gone */}
   try{if(removeWindow)removeWindow();}catch{/* gone */}
   /* 14.10: the host's hooks (chat pages, viewer, working tab, tab address, run state) and the policy listener held this closed window's whole scope until the agent stopped; a policy change ran a shut-down once per window ever opened */
   try{if(unregisterHooks)unregisterHooks();}catch{/* gone */}unregisterHooks=null;hooked=null;chatTabs.clear();
   try{if(offManaged)offManaged();}catch{/* gone */}offManaged=null;hookedManaged=null;
   if(view&&!view.webContents.isDestroyed())view.webContents.close({waitForBeforeUnload:false});
   view=null;
  },
 };

 created.add(panel);
 const offSwitch=agentSwitch.onChange(on=>{try{panel.agentSwitched(on);}catch(error){log('agent switch failed:',error&&error.message);}});
 /* DI-3: the Acira box shows "Connect AI" in Ask/Agent when no model and no ready coding agent is connected. Only a running agent is asked (never started
    for this); an answer that cannot be read never claims a missing model. Checked a moment after start and every 8 s, pushed only when it changes. */
 const refreshModel=async()=>{
  const a=agentMain.peek();if(!a||disposed)return;
  let ready=true;
  try{const list=await a.invoke('providers.list');ready=!Array.isArray(list)||list.length>0||Boolean(await codingAgentReady(a));}catch{ready=true;}
  if(modelMissing!==!ready&&!disposed){modelMissing=!ready;panel.chromeState(lastCounts);}
 };
 modelTimer=setInterval(()=>{void refreshModel();},8000);if(modelTimer.unref)modelTimer.unref();
 setTimeout(()=>{void refreshModel();},1500);
 /* R101 (D7): the agent loads on first use, so on a fresh profile the live check above cannot run yet and the box would say "Ask Acira" first and flip to "Connect your AI" a moment later.
    A read-only look at the agent's database (wake.cjs, a few ms) tells the first paint the truth; the live check takes over once the agent runs. An unreadable database claims nothing. */
 if(!agentMain.peek()){try{const looked=modelLooksMissing({userData:electron.app.getPath('userData'),log});if(typeof looked==='boolean'){modelMissing=looked;panel.chromeState(lastCounts);/* A3-04: told at once, so Settings does not wait for the next change to learn that nothing is connected */}}catch{/* unknown: the box shows the normal state */}}
 ensureQuickAsk();
 if(!announced){announced=true;log('shell ready pid='+process.pid+' stack=v2');}
 // The test harness needs the core without anyone opening the panel; a second window joins a core that is already running.
 if((process.env.ACIRA_AGENT_TEST==='1'||agentMain.peek())&&agentSwitch.enabled())ensure().catch(failed);
 // The agent loads on first use. Turned-on schedules, "Let agents connect" and a start by Windows at login still need it without anyone opening the panel: a read-only look at
 // the agent's database (wake.cjs, a few ms) decides, once per process, a moment after the window is up.
 if(!wakeScheduled&&process.env.ACIRA_AGENT_TEST!=='1'){
  wakeScheduled=true;
  const timer=setTimeout(()=>{
   if(disposed||agentMain.peek()||!agentSwitch.enabled())return;
   try{const wake=needsAgent({userData:electron.app.getPath('userData'),argv:process.argv,log});if(wake.needed){log('starting the agent in the background:',wake.reasons.join(','));ensure().catch(failed);}}
   catch(error){log('wake check failed:',error&&error.message);}
  },process.argv.includes('--acira-agent-login')?500:3000);
  if(timer.unref)timer.unref();
 }
 return panel;
}

/**
 * SEC-REAL-2: the agent was switched OFF. The core is shut down (every run was already stopped by setSwitch): turned-on schedules no longer fire, the local agent endpoint ("Let other
 * apps control Acira") and the phone listener close, connectors disconnect, nothing records. A later ON starts a new core (see agentSwitched / ensure). A shut-down that fails is logged only:
 * the switch itself already holds.
 */
async function shutDownAgentCore(log){
 const a=agentMain.peek();if(!a)return;
 try{const until=Date.now()+4000;while(a.keepAlive&&a.keepAlive.activeRuns()>0&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,100));}catch{/* the wait is a courtesy: Stop already reached every run */}
 try{await a.dispose();log('the agent was shut down (switched off)');}catch(error){log('shutting the agent down failed:',error&&error.message);}
}

/**
 * PL-14 (keep-alive.cjs): main.cjs asks these two. Both answer "nothing special" until the agent has started (a browser that never used the agent pays nothing).
 * interceptWindowClose(event, window): true when the close was turned into "hide the window, keep the work going in the tray".
 * confirmQuit({window}): resolves true when the app may quit (asks first when a run is going, and stops the runs).
 */
/** True when a window the background work had hidden is now back on screen. */
function showKeptWindows(){
 try{const agent=agentMain.peek();return Boolean(agent&&agent.keepAlive&&agent.keepAlive.showHidden&&agent.keepAlive.showHidden());}catch{return false;}
}
function interceptWindowClose(event,window){
 try{const agent=agentMain.peek();return Boolean(agent&&agent.keepAlive&&agent.keepAlive.interceptWindowClose(event,window));}catch{return false;}
}
async function confirmQuit(options){
 try{const agent=agentMain.peek();if(!agent||!agent.keepAlive)return true;return await agent.keepAlive.confirmQuit(options||{});}catch{return true;}
}

/** How many agent runs are going right now (0 until the agent has started): main.cjs holds "Restart to update" while this is above 0. */
function activeRuns(){
 try{const agent=agentMain.peek();return agent&&agent.keepAlive?agent.keepAlive.activeRuns():0;}catch{return 0;}
}

/** The tabs of the runs that THIS close / quit is stopping (agent-owned): the "Close Acira?" question does not count them as the person's tabs (close-guard.cjs ignoreTabs). */
function stoppedAgentTabs(){
 try{const agent=agentMain.peek();return agent&&agent.keepAlive?agent.keepAlive.stoppedAgentTabs():new Set();}catch{return new Set();}
}

module.exports={createPanel,scheme,showKeptWindows,interceptWindowClose,confirmQuit,activeRuns,stoppedAgentTabs};
