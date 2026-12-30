'use strict';
// The agent's working glow, its cursor and the input guard (.scratch/council/96-native-agent-design.md §4.6-4.7).
//
// The glow is drawn by the BROWSER, in a window of its own above the page, never inside the page: a light inside the page would be in
// every agent screenshot (Page.captureScreenshot / capturePage read the page's own surface), the 1 fps recording and approval frames,
// and a page could hide or imitate it. One window per agent tab that has a light: transparent, frameless, non-focusable, out of the
// taskbar, owned by the browser window (so it stays above it and minimises with it), exactly over that tab's page view (the layout
// pass, tab switches, move / resize / minimise / fullscreen), shown only while that page is visible, and click-through
// (setIgnoreMouseEvents) except while the INPUT GUARD holds the page.
//
// Input guard (founder, 17 Nov): while Acira acts on a page (mode 'working'), the person's clicks, wheel and keys on that page are held
// and a toast says how to take over. Clicks and wheel: the glow window stops being click-through, so they reach it and not the page,
// except over the in-page pill (Take over · Go to chat · Stop always work). Keys: the page's before-input-event is cancelled for typing
// and editing keys; a browser shortcut passes. The agent's own input is CDP input, which neither path sees. The guard lifts at once on
// Take over, Stop, the run's end and every pause (Acira needs you).
//
// R101 PERF: the light itself (the two bands) is NOT drawn in that page-sized window. Every present of a transparent window is a frame the Windows compositor (dwm) blends over the whole window, so one animated page-sized
// window kept dwm at half a laptop's GPU while an agent worked. The light is two small strip windows (light.html: the top band's height and the bottom band's, full width, always click-through) painted at 20 frames a second;
// the page-sized window (glow.html) keeps the cursor, the input guard, the pill and the toast and repaints only when one of them changes. Strips and overlay show, hide, move and close together.
//
//   createGlow({electron, locate, claimRunId, log, now, guard, settings}) -> {set, runState, cursor, pillRect, place, guarded, onAction, mode, dispose}
//   `settings` (the agent store's settings: get(key, fallback)) carries Settings > Acira > Behaviour (behaviour.cjs): `behaviour.glow` (off | subtle | full: the light around the page; the pill, the toast and the guard stay),
//   `behaviour.pointer` (Acira's cursor) and `behaviour.holdInput` (the input guard above; ON by default). Read live on every pass, so a flipped row shows within a quarter of a second. Without `settings` every row is its default.

const path=require('node:path');
const {accountLabel}=require('./overlay.cjs');
const behaviour=require('./behaviour.cjs');

const PAGE=path.join(__dirname,'glow','glow.html'),LIGHT=path.join(__dirname,'glow','light.html'),PRELOAD=path.join(__dirname,'glow','glow-preload.cjs');
const BAND={top:120,bottom:168},SIDES=['top','bottom']; // the strips' heights = the bands' (src/ui/agentGlow.ts GLOW_TOP.height, GLOW.height)
const HOLE_PAD=4; // DIP around the pill / takeover bar: the light's cut-out and the guard's mouse pass-through
const HOLE_SNAP=16; // DIP: a cut ending this close to the page's bottom edge runs to it (no bright sliver under the island)
const FADE_MS={done:700,stopped:700},POLL_MS=33,PLACE_POLL_MS=250,HELD_TOAST_MS=1200;
const NEEDS=new Set(['awaiting_approval','awaiting_rules','user_control']);
const LUMINANCE_WORLD=1196;
const LUMINANCE_SCRIPT=`(()=>{const read=e=>{if(!e)return null;const m=/rgba?\\(([^)]+)\\)/.exec(getComputedStyle(e).backgroundColor||'');if(!m)return null;const p=m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number);if(p.length>3&&!(p[3]>0))return null;return p;};const c=read(document.body)||read(document.documentElement);if(!c){const s=getComputedStyle(document.documentElement).colorScheme||'';return s.includes('dark')&&matchMedia('(prefers-color-scheme: dark)').matches?0.08:1;}return (0.2126*c[0]+0.7152*c[1]+0.0722*c[2])/255;})()`;

/** The light a tab shows, from its indicator (set by the run) and its run's state. */
function glowMode(indicator,runState){
 const mode=indicator&&indicator.mode;
 if(!mode||mode==='off'||mode==='recording')return 'off'; // teach-by-showing: the person acts, no light
 if(mode==='user_control')return 'control';
 if(runState==='stopping')return 'stopped';
 if(NEEDS.has(runState))return 'needs';
 return 'working';
}

/** Keys the guard holds: typing, editing and in-page navigation. A browser shortcut (a modifier chord that is not an edit, an F key) passes. */
const EDIT_CHORD=new Set(['v','x','z','y','backspace','delete','enter','insert']);
const MODIFIERS=new Set(['shift','control','alt','meta','capslock','numlock','scrolllock','os','fn','altgraph']);
function heldKey(input){
 if(!input||!['keyDown','keyUp','rawKeyDown','char'].includes(input.type))return false;
 const key=String(input.key||'').toLowerCase();
 if(!key||MODIFIERS.has(key)||/^f([1-9]|1[0-9]|2[0-4])$/.test(key))return false;
 if(input.control||input.meta||input.alt)return EDIT_CHORD.has(key);
 return true;
}

/** The page view's rectangle on screen (DIP) while it is visible in its window; null otherwise (another tab in front, an internal page,
 * the window hidden or minimised). */
/** EDGES (21 Dec): how much of a page view (DIP, from its right edge) the agent's side panel lies over: in a window too narrow for both the panel stands over the page, which keeps its width
 *  (panel.cjs trim, panelOverlays). What the agent draws for that page (its light, its pill, the takeover bar in the page) keeps to the part that is seen. 0 when nothing covers it. */
function coverOf(loc){
 try{
  const win=loc&&loc.adapter&&loc.adapter.window(),view=loc&&loc.entry&&loc.entry.view;if(!win||win.isDestroyed()||!view)return 0;
  const b=view.getBounds();let cover=0;
  const walk=v=>{for(const c of v.children||[]){try{const wc=c.webContents;if(wc&&!wc.isDestroyed()&&c.getVisible()&&/^acira-agent:/.test(wc.getURL())){const r=c.getBounds();if(r.x>b.x&&r.x<b.x+b.width&&r.y<b.y+b.height&&r.y+r.height>b.y)cover=Math.max(cover,b.x+b.width-r.x);}}catch{/* closing */}walk(c);}};
  walk(win.contentView);
  return Math.max(0,Math.min(b.width,Math.round(cover)));
 }catch{return 0;}
}
function screenRect(loc){return screenRectWhy(loc).rect;}
/** WORK2: the same, with the reason code of the first gate that said no (content-free: a code, never a site or a title). */
function screenRectWhy(loc){
 try{
  if(!loc)return{rect:null,why:'no_tab_location'};
  if(!loc.entry||!loc.tab)return{rect:null,why:'no_view_entry'};
  if(/^acira:/i.test(String(loc.tab.url||'')))return{rect:null,why:'internal_page'};
  const win=loc.adapter.window();
  if(!win||win.isDestroyed())return{rect:null,why:'no_window'};
  if(!win.isVisible())return{rect:null,why:'window_hidden'};
  if(win.isMinimized())return{rect:null,why:'window_minimized'};
  const view=loc.entry.view;
  if(!view||typeof view.getVisible!=='function')return{rect:null,why:'no_view'};
  if(!view.getVisible())return{rect:null,why:'tab_not_visible'};
  /* A page main has already been asked to hide (a tab switch: its hide waits for the interface's frames, or a swap waits under the page being left) is going; its glow goes with the ask, not with the view's last frame: an OS window above the page area would otherwise sit over the chat page that took its place (Windows, 14.11: the bar over the Chat page for a frame). */
  if(loc.entry.askedVisible===false||loc.entry.hideHeld===true)return{rect:null,why:'tab_leaving'};
  if(loc.entry.arrivalHeld===true)return{rect:null,why:'tab_arriving'}; /* shown but not drawn yet, the chat page held in front of it until it has (page-frames.cjs arrival) */
  const b=view.getBounds();if(!b)return{rect:null,why:'no_bounds'};
  if(b.width<40||b.height<40)return{rect:null,why:'bounds_small'};
  const c=win.getContentBounds();
  const seen=Math.round(b.width-coverOf(loc));if(seen<40)return{rect:null,why:'covered_by_panel'};
  return{rect:{x:Math.round(c.x+b.x),y:Math.round(c.y+b.y),width:seen,height:Math.round(b.height)},why:'ok'};
 }catch{return{rect:null,why:'rect_error'};}
}

const same=(a,b)=>Boolean(a)&&Boolean(b)&&a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const MARK_KINDS=new Set(['click','type','select','end']);
/** The page's zoom (its CSS px -> this window's DIP). */
const zoomOf=rec=>{try{return rec.wc&&!rec.wc.isDestroyed()?rec.wc.getZoomFactor()||1:1;}catch{return 1;}};
const inside=(p,r)=>Boolean(p&&r)&&p.x>=r.x&&p.y>=r.y&&p.x<r.x+r.width&&p.y<r.y+r.height;

/** Reduce motion for the light: Acira's own setting, or the system's unless the person has picked motion over it (src/runtime/motion.ts effectiveReducedMotion). */
const lightReduced=(settings,electron)=>{if(settings.reducedMotion)return true;if(settings.reducedMotionChosen)return false;try{return Boolean(electron.systemPreferences.getAnimationSettings().prefersReducedMotion);}catch{return false;}};
/** The browser window is the one the person is in. In any other the light stays and holds still (battery). */
const windowActive=win=>{try{return !win||typeof win.isFocused!=='function'||win.isFocused();}catch{return true;}};

function createGlow({electron,locate,claimRunId=()=>undefined,log=()=>{},now=Date.now,guard=true,settings=null}){
 const {BrowserWindow,ipcMain,screen,nativeTheme}=electron;
 /* Behaviour rows (never throws; the row's default when there is no store): the light's strength, the cursor, the input guard */
 const glowLevel=()=>behaviour.read(settings,'behaviour.glow'),pointerOn=()=>behaviour.enabled(settings,'behaviour.pointer'),holdOn=()=>behaviour.enabled(settings,'behaviour.holdInput'),barOn=()=>behaviour.enabled(settings,'behaviour.controlledBar');
 /* The guard's ONE switch point (update() below): the 'hold my clicks and typing' row (ON by default) is read here and nowhere else; it only ever turns the SURFACE hold off, the engine's own checks never read it. */
 const guardWanted=rec=>Boolean(guard)&&rec.mode==='working'&&holdOn();
 const recs=new Map();        // tabId -> {tabId, indicator, mode, win, parent, ready, rect, shown, guard, ignore, pill, light, sent, fade, wc, offKeys, heldAt}
 const pillRects=new Map();   // tabId -> the in-page pill's / takeover bar's last reported rectangle (CSS px), kept across light records
 const runStates=new Map();   // runId -> run state
 const parents=new Map();     // owner BaseWindow -> detach()
 const handlers=new Set();
 let poll=null,placePoll=null,placeQueued=false,disposed=false,covered=false;

 /* The pill's and the toast's words in the interface language (Settings > Languages), sent with every message but the cursor (that one repeats on every move and has nothing to say) so a switch shows at once. */
const glowTexts=()=>{try{const {tm}=require('../tm.cjs'),{words}=require('./host-ai.cjs');return {toast:words(tm,'glow.toast'),take:words(tm,'agent.presence.takeOver'),waiting:tm('glow.waiting'),checking:tm('glow.checking'),controlled:words(tm,'glow.controlled'),review:tm('acp.ack.action'),chat:tm('tabmenu.agentGoToChat'),stop:tm('transfer.stop.confirm'),doLook:tm('glow.doing.look'),doClick:tm('glow.doing.click'),doType:tm('glow.doing.type'),doChoose:tm('glow.doing.choose'),tipStop:tm('agent.tip.stop'),tipTake:tm('agent.tip.takeOver'),tipChat:tm('agent.tip.goToChat'),tipControlled:tm('agent.tip.controlled')};}catch{return undefined;}};
const QUIET=new Set(['cursor','cursor-hide','press','target']); // repeat with every action and have nothing to say: no words with them
const send=(rec,message)=>{try{if(rec.win&&!rec.win.isDestroyed()&&rec.ready)rec.win.webContents.send('acira-glow:message',message&&typeof message==='object'&&!QUIET.has(message.type)?{...message,texts:glowTexts()}:message);}catch{/* closing */}};
/** The pointer's and the marks' messages: sent at once, or, while the window's page is still loading (the first action of a run), kept (the last few) and sent when it is ready. */
const early=(rec,message)=>{if(rec.ready&&rec.win&&!rec.win.isDestroyed()){send(rec,message);return;}rec.early=(rec.early||[]).concat([message]).slice(-6);};
 const runOf=tabId=>{try{return claimRunId(tabId);}catch{return undefined;}};
 /* WORK2 diagnostic: one line per CHANGE of a tab's decision on its way to "glow shown / pill shown": a reason code, never a site, a title or the person's words. */
 const whyLast=new Map();
 function note(tabId,code){if(whyLast.get(tabId)===code)return;whyLast.set(tabId,code);try{log('glow-why',tabId,code);}catch{/* a log never blocks */}}

 function look(loc,rec){
  const st=loc&&loc.st||{},settings=st.settings||{},tab=loc&&loc.tab||{};
  const dark=settings.appearance==='dark'||(settings.appearance!=='light'&&Boolean(nativeTheme&&nativeTheme.shouldUseDarkColors));
  // Always dark darkens every site in the renderer (its computed colours stay light): a dark page then, whatever the measure says.
  const light=settings.websiteAppearance==='always-dark'?false:rec.light!==false;
  return{site:typeof tab.siteColor==='string'?tab.siteColor:null,accent:typeof settings.accentColor==='string'?settings.accentColor:null,theme:dark?'dark':'light',light,reduced:Boolean(settings.reducedMotion),lightReduced:lightReduced(settings,electron),hole:holeOf(rec),intensity:glowLevel()};
 }
 /** The pill's rectangle in this window (DIP): the light is cut out there, so the pill (in the page, below this window) is never washed by it. While the person has
  * the tab it is the takeover bar's (overlay.cjs reports whichever is shown): the floating island with Hand back / Stop stays clear of the bottom band. The cut is
  * the element's rectangle plus HOLE_PAD on every side (the margin the guard's mouse pass-through uses), at the page's zoom; none when nothing is shown. */
 function holeOf(rec){
  if(!rec.pill||rec.mode!=='control')return null; // WORK1: a cut exists only where the takeover bar really is; the working pill is drawn in the page-sized window above the strips and needs none (a stale rectangle left a pale box in the light)
  let zoom=1;try{zoom=rec.wc&&!rec.wc.isDestroyed()?rec.wc.getZoomFactor()||1:1;}catch{zoom=1;}
  const p=rec.pill;
  const h=[p.x*zoom-HOLE_PAD,p.y*zoom-HOLE_PAD,p.width*zoom+2*HOLE_PAD,p.height*zoom+2*HOLE_PAD];
  // DSN-FIX4 (founder frame): docked 8 px above the bottom, the gap under the island kept the band's brightest line touching its edge. Near the edge the cut runs to it.
  const H=rec.rect&&rec.rect.height;if(H&&H-(h[1]+h[3])<=HOLE_SNAP)h[3]=H-h[1];
  return h.map(v=>Math.round(v));
 }
 /** The "Controlled by Acira" pill, drawn in this window (never in the page, so never in a capture): fixed copy per state; the account's NAME (a short label, no disc, no colour),
  * and only when the tab is in an account other than the home profile (the run's profile ref says `home`). */
 function pillOf(rec){
  if(rec.mode!=='working'&&rec.mode!=='needs')return null;
  const ind=rec.indicator||{},kind=rec.mode==='needs'?'needs':ind.mode==='checking'?'checking':'working';
  if(!barOn()&&kind!=='needs')return null; // Behaviour > Show the 'Controlled by Acira' bar: off hides the working pill; "Waiting for you" (a question) stays
  const name=ind.account&&ind.account.home===true?'':accountLabel(ind.account&&ind.account.name);
  return{kind,...(name?{account:{name}}:{})};
 }
 function push(rec,loc=locate(rec.tabId)){
  const shownMode=rec.mode==='off'?(rec.lastLive==='stopped'?'stopped':'done'):rec.mode;
  const message={type:'state',mode:shownMode,guard:rec.guard,pill:pillOf(rec),...look(loc,rec)};
  const key=JSON.stringify(message);
  if(key!==rec.sent){rec.sent=key;send(rec,message);}
  pushLights(rec,shownMode,look(loc,rec));
 }
 /** What a strip needs of the state: the light's own fields (never the pill, the guard or anything of the run), and the in-page pill's hole in the strip's coordinates. */
 function pushLights(rec,shownMode,lk){
  for(const side of SIDES){
   const lt=rec.lights[side];if(!lt.win||!lt.ready)continue;
   let hole=null;
   if(lk.hole&&lt.rect&&rec.rect){const oy=side==='top'?0:rec.rect.height-lt.rect.height,y=lk.hole[1]-oy;if(y<lt.rect.height&&y+lk.hole[3]>0)hole=[lk.hole[0],y,lk.hole[2],lk.hole[3]];}
   const message={type:'state',mode:shownMode,intensity:lk.intensity,site:lk.site,accent:lk.accent,theme:lk.theme,light:lk.light,reduced:lk.lightReduced,still:!windowActive(rec.parent),hole};
   const key=JSON.stringify(message);
   if(key===lt.sent)continue;
   lt.sent=key;try{lt.win.webContents.send('acira-glow:message',message);}catch{/* closing */}
  }
 }

 // ---- the page's own light (a light page gets the light laid normally at .85, a dark one gets it added) ----
 function measure(rec){
  const wc=rec.wc;if(!wc||wc.isDestroyed()||typeof wc.executeJavaScriptInIsolatedWorld!=='function')return;
  wc.executeJavaScriptInIsolatedWorld(LUMINANCE_WORLD,[{code:LUMINANCE_SCRIPT}]).then(value=>{
   if(typeof value!=='number'||!Number.isFinite(value)||recs.get(rec.tabId)!==rec)return;
   const light=value>0.5;if(light!==rec.light){rec.light=light;push(rec);}
  }).catch(()=>{});
 }

 // ---- the page's keys under the guard ----
 function watchPage(rec,loc){
  const wc=loc&&loc.entry&&loc.entry.view&&loc.entry.view.webContents;
  if(!wc||wc===rec.wc||wc.isDestroyed())return;
  if(rec.offKeys)rec.offKeys();
  rec.wc=wc;
  const onKey=(event,input)=>{if(rec.guard&&heldKey(input)){event.preventDefault();held(rec);}};
  const onLoad=()=>measure(rec);
  // DSNB3 10 (RULED 14 Dec 2026, the team; the browser line's real-app pass): after "Add to cart" moved the page to the cart, the highlight box and the pointer stayed drawn over the blank new page. A new document in this tab
  // (the main frame starts or commits a navigation to another document; not an in-page change) ends the marks: 'cursor-hide' takes the pointer AND the box off (glowPage: hideCursor + clearMarks); the agent's next move draws them again.
  const onNavStart=(a,b,c,d)=>{const main=a&&typeof a==='object'&&'isMainFrame' in a?a.isMainFrame:d;const same=a&&typeof a==='object'&&'isSameDocument' in a?a.isSameDocument:c;if(main!==false&&same!==true)send(rec,{type:'cursor-hide'});};
  const onNavDone=()=>send(rec,{type:'cursor-hide'});
  wc.on('before-input-event',onKey);wc.on('did-finish-load',onLoad);wc.on('did-navigate-in-page',onLoad);wc.on('did-start-navigation',onNavStart);wc.on('did-navigate',onNavDone);
  rec.offKeys=()=>{try{wc.removeListener('before-input-event',onKey);wc.removeListener('did-finish-load',onLoad);wc.removeListener('did-navigate-in-page',onLoad);wc.removeListener('did-start-navigation',onNavStart);wc.removeListener('did-navigate',onNavDone);}catch{/* destroyed */}rec.offKeys=null;rec.wc=null;};
  measure(rec);
 }
 function held(rec){
  const t=now();if(t-(rec.heldAt||0)<HELD_TOAST_MS)return;
  rec.heldAt=t;send(rec,{type:'held'});
 }

 // ---- the window ----
 function watchParent(parent){
  if(parents.has(parent))return;
  const later=()=>schedulePlace();
  const events=['move','moved','resize','resized','minimize','restore','maximize','unmaximize','show','hide','enter-full-screen','leave-full-screen','focus','blur'];
  for(const e of events)parent.on(e,later);
  const closed=()=>{for(const rec of [...recs.values()])if(rec.parent===parent)drop(rec);parents.delete(parent);};
  parent.once('closed',closed);
  parents.set(parent,()=>{try{for(const e of events)parent.removeListener(e,later);parent.removeListener('closed',closed);}catch{/* gone */}});
 }
 function ensureWindow(rec,parent,rect){
  if(rec.win&&!rec.win.isDestroyed()&&rec.parent===parent)return rec.win;
  closeWindow(rec);
  const win=require('./helper-windows.cjs').register(new BrowserWindow({...rect,...require('./app-icon.cjs').windowIconOption(),parent,show:false,transparent:true,frame:false,focusable:false,skipTaskbar:true,hasShadow:false,resizable:false,movable:false,enableLargerThanScreen:true,minimizable:false,maximizable:false,fullscreenable:false,roundedCorners:false,thickFrame:false,backgroundColor:'#00000000',title:'Acira glow',
   webPreferences:{preload:PRELOAD,sandbox:true,contextIsolation:true,nodeIntegration:false,spellcheck:false,backgroundThrottling:true}}));
  win.setIgnoreMouseEvents(true);rec.ignore=true;
  win.webContents.on('will-navigate',event=>event.preventDefault());
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.once('closed',()=>{if(rec.win===win){rec.win=null;rec.ready=false;rec.shown=false;rec.rect=null;rec.sent='';}});
  rec.win=win;rec.parent=parent;rec.ready=false;rec.sent='';rec.rect=null;rec.shown=false;
  watchParent(parent);
  win.loadFile(PAGE).catch(error=>log('glow page failed',error&&error.message));
  return win;
 }
 /** One strip of the light: transparent, frameless, never focusable, ALWAYS click-through (the guard and the pill live in the page-sized window), the band's height at the page's top or bottom edge. */
 function mkLight(){return{win:null,parent:null,ready:false,rect:null,shown:false,sent:''};}
 function lightRect(side,rect){const h=Math.max(1,Math.min(BAND[side],Math.floor(rect.height/2)));return{x:rect.x,y:side==='top'?rect.y:rect.y+rect.height-h,width:rect.width,height:h};}
 function ensureLight(rec,side,parent,rect){
  const lt=rec.lights[side];
  if(lt.win&&!lt.win.isDestroyed()&&lt.parent===parent)return lt.win;
  closeLight(lt);
  const win=require('./helper-windows.cjs').register(new BrowserWindow({...lightRect(side,rect),...require('./app-icon.cjs').windowIconOption(),parent,show:false,transparent:true,frame:false,focusable:false,skipTaskbar:true,hasShadow:false,resizable:false,movable:false,enableLargerThanScreen:true,minimizable:false,maximizable:false,fullscreenable:false,roundedCorners:false,thickFrame:false,
   webPreferences:{preload:PRELOAD,sandbox:true,contextIsolation:true,nodeIntegration:false,spellcheck:false,backgroundThrottling:false}}));
  win.setIgnoreMouseEvents(true);
  win.webContents.on('will-navigate',event=>event.preventDefault());
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.once('closed',()=>{if(lt.win===win){lt.win=null;lt.ready=false;lt.shown=false;lt.rect=null;lt.sent='';}});
  Object.assign(lt,{win,parent,ready:false,rect:null,shown:false,sent:''});
  win.loadFile(LIGHT,{hash:side}).catch(error=>log('glow light failed',error&&error.message));
  return win;
 }
 function closeLight(lt){
  const win=lt.win;lt.win=null;lt.ready=false;lt.shown=false;lt.rect=null;lt.sent='';
  try{if(win&&!win.isDestroyed())win.destroy();}catch{/* gone */}
 }
 function closeWindow(rec){
  const win=rec.win;rec.win=null;rec.ready=false;rec.shown=false;rec.rect=null;rec.sent='';
  for(const side of SIDES)closeLight(rec.lights[side]);
  try{if(win&&!win.isDestroyed())win.destroy();}catch{/* gone */}
 }
 function drop(rec){
  clearTimeout(rec.fade);
  if(rec.offKeys)rec.offKeys();
  closeWindow(rec);
  recs.delete(rec.tabId);
  whyLast.delete(rec.tabId);
  syncPolls();
 }

 // ---- placement: the layout pass, window events and a slow safety poll ----
 function placeOne(rec){
  const loc=locate(rec.tabId);
  if(rec.mode!=='off'&&loc)watchPage(rec,loc);
  let rect=null,why='ok';
  if(!loc)why='no_tab_location';else if(covered)why='covered_by_popup';else if(rec.mode==='off'&&!rec.fade)why='state_off';else{const r=screenRectWhy(loc);rect=r.rect;why=r.why;} // a browser popup over the page area: the glow (an OS window above it) steps aside
  if(!rect){
   note(rec.tabId,'hidden:'+why+':'+rec.mode);
   if(rec.win&&!rec.win.isDestroyed()&&rec.shown){try{rec.win.hide();}catch{/* gone */}rec.shown=false;}
   for(const side of SIDES){const lt=rec.lights[side];if(lt.win&&!lt.win.isDestroyed()&&lt.shown){try{lt.win.webContents.send('acira-glow:message',{type:'pause'});}catch{/* closing */}try{lt.win.hide();}catch{/* gone */}lt.shown=false;}} // a hidden strip paints nothing (its document is hidden: no frame, no timer)
   return;
  }
  const parent=loc.adapter.window();
  const win=ensureWindow(rec,parent,rect);
  let raised=false;
  for(const side of SIDES){
   const lw=ensureLight(rec,side,parent,rect),lt=rec.lights[side],lr=lightRect(side,rect);
   if(!same(lt.rect,lr)){try{lw.setBounds(lr);}catch{/* gone */}lt.rect=lr;}
  }
  if(!same(rec.rect,rect)){try{win.setBounds(rect);}catch{/* gone */}rec.rect=rect;}
  for(const side of SIDES){const lt=rec.lights[side];if(!lt.shown&&lt.win){try{lt.win.webContents.send('acira-glow:message',{type:'reveal'});}catch{/* closing */}try{lt.win.showInactive();}catch{/* gone */}lt.shown=true;raised=true;}}
  if(!rec.shown){send(rec,{type:'reveal'});try{win.showInactive();}catch{/* gone */}rec.shown=true;}
  else if(raised){try{win.moveTop();}catch{/* gone */}} // the page-sized window (cursor, pill, toast, guard) stays above the strips
  push(rec,loc);
  mouse(rec);
  note(rec.tabId,'shown:'+rec.mode+(rec.ready?'':':page_loading')+(rec.lights.top.ready&&rec.lights.bottom.ready?'':':strips_loading')+(pillOf(rec)?':pill':':no_pill')+(rec.guard?':guard':''));
 }
 function place(opts){
  if(disposed)return;
  if(opts&&typeof opts.covered==='boolean')covered=opts.covered;
  placeQueued=false;
  for(const rec of [...recs.values()])placeOne(rec);
  syncPolls();
 }
 function schedulePlace(){if(placeQueued||disposed)return;placeQueued=true;setImmediate(place);}

 // ---- the guard's mouse: the window takes the page's clicks, except over the pill ----
 function pillScreen(rec){
  if(!rec.pill||!rec.rect)return null;
  let zoom=1;try{zoom=rec.wc&&!rec.wc.isDestroyed()?rec.wc.getZoomFactor()||1:1;}catch{zoom=1;}
  const pad=HOLE_PAD;
  return{x:rec.rect.x+rec.pill.x*zoom-pad,y:rec.rect.y+rec.pill.y*zoom-pad,width:rec.pill.width*zoom+2*pad,height:rec.pill.height*zoom+2*pad};
 }
 /** The window's own pill on screen (DIP), from the glow page's report. */
 function glowPillScreen(rec){
  const r=rec.glowPill;if(!r||!rec.rect)return null;
  return{x:rec.rect.x+r[0],y:rec.rect.y+r[1],width:r[2],height:r[3]};
 }
 function mouse(rec,point){
  if(!rec.win||rec.win.isDestroyed())return;
  let p=point;const need=()=>{if(!p){try{p=screen.getCursorScreenPoint();}catch{p=null;}}return p;};
  let through=!(rec.guard&&rec.shown);
  if(!through&&rec.pill&&inside(need(),pillScreen(rec)))through=true; // an in-page pill (fallback build) stays reachable under the guard
  if(through&&rec.shown&&rec.glowPill&&inside(need(),glowPillScreen(rec)))through=false; // the pill in this window takes its own clicks
  if(through===rec.ignore)return;
  rec.ignore=through;
  try{rec.win.setIgnoreMouseEvents(through);}catch{/* gone */}
 }
 function syncPolls(){
  const guarding=[...recs.values()].some(rec=>rec.shown&&(rec.guard||rec.glowPill));
  if(guarding&&!poll){poll=setInterval(()=>{let p=null;try{p=screen.getCursorScreenPoint();}catch{return;}for(const rec of recs.values())if(rec.shown)mouse(rec,p);},POLL_MS);if(poll.unref)poll.unref();}
  if(!guarding&&poll){clearInterval(poll);poll=null;}
  const any=recs.size>0;
  if(any&&!placePoll){placePoll=setInterval(place,PLACE_POLL_MS);if(placePoll.unref)placePoll.unref();}
  if(!any&&placePoll){clearInterval(placePoll);placePoll=null;}
 }

 function update(rec){
  const mode=glowMode(rec.indicator,rec.stopped?'stopping':runStates.get(runOf(rec.tabId)));
  if(mode!=='off')rec.lastLive=mode;
  const changed=mode!==rec.mode;
  if(changed)note(rec.tabId,'state:'+mode+':'+String(runStates.get(runOf(rec.tabId))||'no_run_state')+':'+(runOf(rec.tabId)?'claimed':'no_claim'));
  rec.mode=mode;
  if(changed&&mode!=='control'){pillRects.delete(rec.tabId);rec.pill=null;} // WORK1: a state change drops the bar's old rectangle at once; the overlay reports the new one with its next state
  rec.guard=guardWanted(rec);
  if(mode==='off'){
   if(changed||!rec.fade){
    if(rec.offKeys)rec.offKeys();
    clearTimeout(rec.fade);
    const ms=rec.lastLive==='stopped'?FADE_MS.stopped:FADE_MS.done;
    if(!rec.win){drop(rec);return;}
    rec.fade=setTimeout(()=>{if(recs.get(rec.tabId)===rec&&rec.mode==='off')drop(rec);},ms);
    if(rec.fade.unref)rec.fade.unref();
   }
  }else if(rec.fade){clearTimeout(rec.fade);rec.fade=null;}
  if(rec.mode==='control'||rec.mode==='off')send(rec,{type:'cursor-hide'});
  push(rec);
  mouse(rec);
  placeOne(rec);
  syncPolls();
 }

 // ---- IPC from the glow pages: 'ready' and the toast's Take over ----
 const strip=(r,sender)=>SIDES.find(s=>{const w=r.lights[s].win;return w&&!w.isDestroyed()&&w.webContents===sender;});
 const onIpc=(event,action)=>{
  const rec=[...recs.values()].find(r=>(r.win&&!r.win.isDestroyed()&&r.win.webContents===event.sender)||strip(r,event.sender));
  if(!rec)return;
  const side=strip(rec,event.sender);
  if(side){if(action==='ready'){const lt=rec.lights[side];lt.ready=true;lt.sent='';push(rec);if(!lt.shown)try{lt.win.webContents.send('acira-glow:message',{type:'pause'});}catch{/* closing */}}return;} // a strip has one door: ready
  if(action==='ready'){rec.ready=true;rec.sent='';push(rec);const kept=rec.early||[];rec.early=null;for(const m of kept)send(rec,m);return;}
  // The pill's and the toast's buttons (a trusted click in this browser-owned window): the overlay's route, by the run that holds the tab.
  const live=rec.mode==='working'||rec.mode==='needs';
  if((action==='takeover'&&rec.mode==='working')||(action==='chat'&&live)||(action==='stop'&&(live||rec.mode==='control'))){
   const runId=runOf(rec.tabId);
   for(const handler of [...handlers]){try{handler({tabId:rec.tabId,runId,mode:'working',action});}catch(error){log('glow action handler failed',error&&error.message);}}
  }
 };
 const onPill=(event,rect)=>{
  const rec=[...recs.values()].find(r=>r.win&&!r.win.isDestroyed()&&r.win.webContents===event.sender);
  if(!rec)return;
  rec.glowPill=Array.isArray(rect)&&rect.length===4&&rect.every(Number.isFinite)&&rect[2]>0&&rect[3]>0&&rect[2]<4000&&rect[3]<400?rect.slice():null;
  mouse(rec);syncPolls();
 };
 try{ipcMain.on('acira-glow:action',onIpc);ipcMain.on('acira-glow:pill',onPill);}catch(error){log('glow ipc unavailable',error&&error.message);}

 return{
  /** The run's indicator for a tab (host.setWorkingIndicator): {mode:'off'|'working'|'checking'|'user_control'|'recording'}. */
  set(tabId,indicator){
   if(disposed||typeof tabId!=='string')return;
   let rec=recs.get(tabId);
   const mode=indicator&&indicator.mode;
   if(!rec){if(!mode||mode==='off')return;rec={tabId,lights:{top:mkLight(),bottom:mkLight()},indicator:null,mode:'off',win:null,parent:null,ready:false,rect:null,shown:false,guard:false,ignore:true,pill:pillRects.get(tabId)||null,light:undefined,sent:'',fade:null,wc:null,offKeys:null,heldAt:0,lastLive:null,glowPill:null};recs.set(tabId,rec);}
   if(rec.mode==='off')rec.stopped=false;
   rec.indicator=indicator?{mode,...(indicator.account?{account:{name:indicator.account.name,home:indicator.account.home===true}}:{})}:null;
   update(rec);
  },
  /** A run's state (agent-main's run.state events): awaiting_* = Acira needs you (no guard), stopping = Stop. */
  runState(runId,state){
   if(typeof runId!=='string')return;
   const over=!state||['done','stopped','error','interrupted','idle'].includes(state);
   if(over)runStates.delete(runId);else runStates.set(runId,state);
   // A stopped run stays stopped until its tab is let go or it runs again: forgetting the state alone made the light and the pill come back for the moment in between.
   for(const rec of [...recs.values()])if(runOf(rec.tabId)===runId){rec.stopped=over&&(state==='stopped'||rec.mode==='stopped');update(rec);}
  },
  /** Every CDP call of the agent on a tab (cdp-transport onAgentInput): mouse events move the cursor (CSS px of the page -> DIP). */
  cursor(tabId,method,params,sessionId){
   const rec=recs.get(tabId);
   if(!rec||sessionId||method!=='Input.dispatchMouseEvent'||!params||!pointerOn())return;
   const x=Number(params.x),y=Number(params.y);if(!Number.isFinite(x)||!Number.isFinite(y))return;
   // TRUE TARGET (founder, 10 Dec): the window is placed again at every pointer message, so it is over the page view where it is NOW (a sidebar or panel glide moves the view between layout passes)
   placeOne(rec);
   const zoom=zoomOf(rec);
   early(rec,{type:'cursor',x:x*zoom,y:y*zoom});
   // CLICKMARK: the press itself, drawn where the pointer lands (a drag's press too); never the release or a wheel
   if(params.type==='mousePressed')early(rec,{type:'press',x:x*zoom,y:y*zoom});
  },
  /** CLICKMARK (founder, 10 Dec): what the agent is about to click, type into or select ({kind, box} in page CSS px, from core's own measure) -> the overlay outlines it. Same row as the pointer. */
  target(tabId,mark){
   const rec=recs.get(tabId);
   if(!rec||!mark||!pointerOn()||!MARK_KINDS.has(mark.kind))return;
   if(mark.kind==='end'){early(rec,{type:'target',kind:'end'});return;}
   const b=mark.box;if(!b)return;
   const box=[b.x,b.y,b.width,b.height].map(Number);
   if(!box.every(Number.isFinite)||box[2]<1||box[3]<1||box[2]>20000||box[3]>20000)return;
   placeOne(rec);
   const zoom=zoomOf(rec);
   early(rec,{type:'target',kind:mark.kind,box:box.map(v=>Math.round(v*zoom*10)/10)});
  },
  /** The in-page pill's rectangle (CSS px of the page, from overlay.cjs): the guard lets the mouse through there. */
  pillRect(tabId,rect){
   if(typeof tabId!=='string')return;
   const ok=rect&&['x','y','width','height'].every(k=>Number.isFinite(rect[k]))&&rect.width>0&&rect.height>0&&rect.width<4000&&rect.height<400;
   // DSN-FIX2: kept per tab, outside the light's record: the page reports only on a change, so a light that ends and starts again (or starts after the report) still cuts it out
   if(ok)pillRects.set(tabId,{x:rect.x,y:rect.y,width:rect.width,height:rect.height});else pillRects.delete(tabId);
   const rec=recs.get(tabId);if(!rec)return;
   rec.pill=pillRects.get(tabId)||null;
   push(rec);
   mouse(rec);
  },
  place,
  /** True while the guard holds this tab (the host's user-input watch then does not treat a held key as the person taking over). */
  guarded:tabId=>{const rec=recs.get(tabId);return Boolean(rec&&rec.guard);},
  mode:tabId=>{const rec=recs.get(tabId);return rec?rec.mode:'off';},
  onAction(handler){handlers.add(handler);return()=>handlers.delete(handler);},
  /** Test hooks: the glow window of a tab and what it was last told. */
  _window:tabId=>{const rec=recs.get(tabId);return rec&&rec.win&&!rec.win.isDestroyed()?rec.win:null;},
  /** Test hook: the light's strip windows of a tab ({top, bottom}, each a BrowserWindow or null). */
  _lights:tabId=>{const rec=recs.get(tabId);const w=s=>{const x=rec&&rec.lights[s].win;return x&&!x.isDestroyed()?x:null;};return{top:w('top'),bottom:w('bottom')};},
  _state:tabId=>{const rec=recs.get(tabId);return rec?{mode:rec.mode,guard:rec.guard,shown:rec.shown,ignore:rec.ignore,rect:rec.rect,lights:{top:{shown:rec.lights.top.shown,rect:rec.lights.top.rect,ready:rec.lights.top.ready},bottom:{shown:rec.lights.bottom.shown,rect:rec.lights.bottom.rect,ready:rec.lights.bottom.ready}},pill:rec.pill,light:rec.light,sent:rec.sent?JSON.parse(rec.sent):null}:null;},
  dispose(){
   disposed=true;
   try{ipcMain.removeListener('acira-glow:action',onIpc);ipcMain.removeListener('acira-glow:pill',onPill);}catch{/* gone */}
   for(const rec of [...recs.values()])drop(rec);
   for(const detach of parents.values())detach();
   parents.clear();handlers.clear();pillRects.clear();
   if(poll){clearInterval(poll);poll=null;}
   if(placePoll){clearInterval(placePoll);placePoll=null;}
  },
 };
}

module.exports={createGlow,glowMode,heldKey,screenRect,screenRectWhy,coverOf};
