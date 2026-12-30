'use strict';
// Peek: a link opens in a floating preview over the current page, without becoming a tab. Behaviour follows Zen's
// Glance (zen-browser/desktop@2ad19452 src/zen/glance, MPL-2.0; behaviour studied, no code copied): one-modifier
// click (Alt like Zen, or Shift like Arc), a drag is not a click, Esc or a click outside closes, it closes with its tab,
// and it can be expanded into a tab or a split. A peek belongs to the tab it was opened from (14.6): leaving that tab hides it without closing it
// (it never covers another tab), coming back shows it as it was; it closes on Esc, its close button, a click outside it, or with its tab. One shown at a time: a native WebContentsView in the source tab's own
// profile session (so blocking, cookies and private ephemerality are the tab's), over a transparent frame view that
// dims the page, draws the card and its header (back, reload, title and address, Open in split view, Open as tab,
// Close), and grows the card from the link. Popups and downloads never escape a peek; permission prompts are refused
// (the page is not a tab yet), so "Open as tab" is the way to grant them.
const path=require('node:path');
const FRAME=path.join(__dirname,'peek-frame.html'),FRAME_PRELOAD=path.join(__dirname,'peek-frame-preload.cjs');
const {cardSize,dragSize,shareOf,limits,EDGES}=require('./peek-size.cjs');
const HEADER=36,RADIUS=12;
// The look (14.5): a small chip over the card's top-left corner (back, reload, the address) and a column of four icon buttons beside its right edge, the page filling the card.
// Both are drawn by the frame outside the card's box and ride the card's own opening (peek-frame.html). Where there is no room for them (the page area is too narrow beside the card or
// too short above it) the card keeps its size and a slim HEADER-high bar over the page carries the same buttons as icons.
const RAIL_PLATE=38,RAIL_GAP=8,RAIL_NEED=RAIL_GAP+RAIL_PLATE+8,CHIP_ROOM=40;
// The frame grows the card on a spring (popover.grow, bible §4 Morph) and tells main when it is formed; the page view
// appears on the formed card. These bound how long the native views wait for the frame if it is slow or gone.
const REVEAL_MS=700,EXIT_MS=460;
// The page view also waits for the page's first document (dom-ready), so the card shows its dot-matrix loader instead of a blank
// white page; a slow page shows itself after LOAD_CAP_MS anyway. COPIED_MS is how long "Link copied" stays.
const LOAD_CAP_MS=1600,COPIED_MS=1600;
// A parked preview's picture for its way back is encoded this long after the tab switch, off the switch's own path.
const STILL_ENCODE_MS=250,STILL_QUALITY=90;
// The most a preview's icon may weigh as a data URL on the state event (a tab's icons are cut down to a few KB by tab-icons).
const MAX_ICON=65536;
const darkChrome=()=>{try{return Boolean(require('electron').nativeTheme?.shouldUseDarkColors);}catch{return true;}};

/** Everything the frame says in words comes from the catalogs (en.json `peek.*`), in the language of the app. */
const FALLBACK={'peek.frameLabel':'Link preview','peek.openAsTab':'Open as tab','peek.openInSplit':'Open in split view','peek.downloadNotice':'Downloads start from a tab. Open as tab to download.','app.close':'Close','app.back':'Back','error.reload':'Reload','app.stopLoading':'Stop loading','addressfield.notSecure':'Not secure','bookmarkmenu.copyLink':'Copy link','browsermenu.linkCopied':'Link copied','error.tryAgain':'Try again','peek.download':'Download','peek.downloadTitle':'This link downloads a file','nf.siteCap':'This site','nf.unreachableTitle':'This site can’t be reached','nf.notWorking':'This page isn’t working','nf.certTitle':'Your connection is not private','nf.offlineTitle':'No internet','nf.offlineMsg':'Acira can’t reach the network.','nf.dnsMsg':'{host}’s server IP address could not be found.','nf.refused':'{host} refused to connect.','nf.timedOut':'{host} took too long to respond.','nf.reset':'The connection was reset.','nf.closed':'{host} unexpectedly closed the connection.','nf.addrUnreachable':'{host} is unreachable.','nf.blockedTitle':'{host} is blocked','nf.blockedExt':'This page was blocked by an extension or content blocker.','nf.fallbackMsg':'{host} couldn’t be opened.'};
function say(id,params){try{return require('../tm.cjs').tm(id,params)||fill(FALLBACK[id],params);}catch{return fill(FALLBACK[id]||id,params);}}
const fill=(text,params)=>String(text??'').replace(/\{(\w+)\}/g,(all,key)=>params&&key in params?String(params[key]):all);
const labels=()=>({frameLabel:say('peek.frameLabel'),openAsTab:say('peek.openAsTab'),openInSplit:say('peek.openInSplit'),close:say('app.close'),back:say('app.back'),reload:say('error.reload'),stop:say('app.stopLoading'),notSecure:say('addressfield.notSecure'),copy:say('bookmarkmenu.copyLink'),copied:say('browsermenu.linkCopied'),tryAgain:say('error.tryAgain'),download:say('peek.download'),downloadTitle:say('peek.downloadTitle')});
/** A link that failed to load, in the words of the tab's error page (ui/navigationFailure.ts): a title and the reason, with Chromium's code. Pure. */
function peekFailure(code,url){
 let host='';try{host=new URL(url).host;}catch{}const site=host||say('nf.siteCap'),name=String(code||'').match(/ERR_[A-Z0-9_]+/)?.[0]||'ERR_FAILED';
 const [title,message]=/NAME_NOT_RESOLVED|DNS_|NAME_RESOLUTION_FAILED/.test(name)?['nf.unreachableTitle',say('nf.dnsMsg',{host:site})]:/INTERNET_DISCONNECTED/.test(name)?['nf.offlineTitle',say('nf.offlineMsg')]:/CONNECTION_REFUSED/.test(name)?['nf.unreachableTitle',say('nf.refused',{host:site})]:/TIMED_OUT/.test(name)?['nf.unreachableTitle',say('nf.timedOut',{host:site})]:/ADDRESS_UNREACHABLE|ADDRESS_INVALID/.test(name)?['nf.unreachableTitle',say('nf.addrUnreachable',{host:site})]:/CONNECTION_RESET/.test(name)?['nf.unreachableTitle',say('nf.reset')]:/CONNECTION_CLOSED|CONNECTION_ABORTED|EMPTY_RESPONSE/.test(name)?['nf.unreachableTitle',say('nf.closed',{host:site})]:/CERT_|SSL_/.test(name)?['nf.certTitle',say('nf.fallbackMsg',{host:site})]:/BLOCKED_BY_CLIENT/.test(name)?['nf.blockedTitle',say('nf.blockedExt')]:['nf.notWorking',say('nf.fallbackMsg',{host:site})];
 return {title:say(title,{host:site}),message,code:name,url};
}
const keys=()=>{const mod=process.platform==='darwin'?'Cmd':'Ctrl';return {close:'Esc',tab:`${mod}+Enter`,split:`${mod}+Shift+Enter`,back:'Alt+Left',reload:`${mod}+R`};};

/** The card centred in the page area, and the page view exactly on it (no ring: the card is a curve, rounded like the page card, with a soft shadow; the frame's surface sits 2px inside the view so no fringe shows on the curve). `layout` is 'rail' when the chip and the column fit around the card
 * (the page then fills the card), else 'bar': a HEADER-high bar (drawn by the frame) over the page view. The card is the same size either way. `size` is the chosen size (peek-size.cjs), `card` a width and height in
 * pixels instead (an edge that is being dragged). Pure; coordinates are the window's. */
function peekGeometry(page,{rtl=false,size='medium',card=null}={}){
 if(!page||!(page.width>0)||!(page.height>0))return null;
 const {width,height}=card||cardSize(page,size);
 const x=Math.round(page.x+(page.width-width)/2),y=Math.round(page.y+(page.height-height)/2);
 const layout=(page.width-width)/2>=RAIL_NEED&&(page.height-height)/2>=CHIP_ROOM?'rail':'bar',header=layout==='rail'?0:HEADER;
 const view=layout==='rail'?{x,y,width,height}:{x,y:y+header,width,height:height-header};
 return {frame:{x:page.x,y:page.y,width:page.width,height:page.height},card:{x:x-page.x,y:y-page.y,width,height},header,layout,rtl:Boolean(rtl),view};
}
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
/** Where on the card a window point is (the preview grows from the clicked link), clamped to the card. Pure. */
function cardOrigin(geometry,origin){
 if(!geometry||!origin||!Number.isFinite(origin.x)||!Number.isFinite(origin.y))return null;
 const card=geometry.card,x=origin.x-geometry.frame.x-card.x,y=origin.y-geometry.frame.y-card.y;
 return {x:Math.round(clamp(x,0,card.width)),y:Math.round(clamp(y,0,card.height))};
}
/** The link's box on the card: the rectangle the card grows from and shrinks back to. A link beside the card grows it from
 * the nearest edge, so the preview never starts from where there is no card. Without a link box it is the clicked point. Pure. */
function cardLink(geometry,origin){
 if(!geometry||!origin||!Number.isFinite(origin.x)||!Number.isFinite(origin.y))return null;
 const card=geometry.card,r=origin.rect,box=r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0?r:{x:origin.x,y:origin.y,width:1,height:1};
 const left=box.x-geometry.frame.x-card.x,top=box.y-geometry.frame.y-card.y;
 const x0=clamp(left,0,card.width-1),y0=clamp(top,0,card.height-1),x1=clamp(left+box.width,x0+1,card.width),y1=clamp(top+box.height,y0+1,card.height);
 return {x:Math.round(x0),y:Math.round(y0),width:Math.max(1,Math.round(x1-x0)),height:Math.max(1,Math.round(y1-y0))};
}
const webURL=value=>{if(typeof value!=='string'||value.length>4096)return null;try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}};

/** What a key means while a peek is open, from either of its views. Esc closes, Ctrl+Enter keeps it as a tab (Ctrl+Shift+Enter
 * beside this page), Ctrl+W closes, Alt+Left goes back, F5 and Ctrl+R reload. Pure. */
function peekKey(input,platform=process.platform){
 if(!input||input.type!=='keyDown'||input.isAutoRepeat)return null;
 const mod=platform==='darwin'?input.meta:input.control,plain=!input.control&&!input.alt&&!input.meta&&!input.shift,key=String(input.key||'');
 if(key==='Escape'&&plain)return 'close';
 if(key==='Enter'&&mod&&!input.alt)return input.shift?'split':'tab';
 if((key==='w'||key==='W')&&mod&&!input.alt&&!input.shift)return 'close';
 if(key==='ArrowLeft'&&input.alt&&!mod&&!input.shift)return 'back';
 if(key==='F5'&&!input.alt&&!input.control&&!input.meta)return 'reload';
 if((key==='r'||key==='R')&&mod&&!input.alt&&!input.shift)return 'reload';
 return null;
}

function createPeek({WebContentsView,getWindow,getState,dispatch,emit=()=>{},download=()=>{},pageBounds,configure=()=>{},pagePreload,partitionOf,reducedMotion=()=>false,motionSpeed=()=>'premium',accent=()=>undefined,tabsWebPreferences={},focusSource=()=>{},resolveIcon=()=>{},storedIcon=()=>'',contextMenu=()=>{},dismissMenu=()=>{},pageCreated=()=>{},attachMedia=()=>{},copyText=text=>require('electron').clipboard.writeText(text),/* whether the layout in force shows a tab's page */shows=()=>true,/* the keyboard to a preview's page, through main's focus gate */focusPage=wc=>wc.focus(),mediaSeen=()=>{},/* 15.1: the size Settings says (peek-size.cjs sizeOf), and the size an edge was dragged to, to be remembered (null: forget it) */size=()=>'medium',saveSize=()=>{},/* 15.1: the name as Privacy mode lets it be shown (privacy-mode.cjs maskText) */nameOf=name=>name}){
 let current=null;const adopted=new Map();const mediaIdOf=p=>'peek:'+p.sourceTabId;
 /** The previews of tabs that are not on screen, by their tab: alive and hidden, or (tab sleep) only remembered: {asleep:true, url, origin, scroll}. */
 const parked=new Map();
 const alive=p=>current===p||parked.get(p.sourceTabId)===p;
 const everyPreview=()=>[...(current?[current]:[]),...parked.values()];
 /** The page menu the preview opened goes away (main closes it only when it is the preview's own menu); never throws, the menu is an extra. */
 const menuGone=()=>{try{dismissMenu();}catch{/* the preview goes on */}};
 /** The icon this computer already keeps for the link's site (the favicon store), so a site seen before shows its icon at once; '' when there is none. */
 const stored=(profileId,url)=>{try{const icon=storedIcon(profileId,url);return typeof icon==='string'&&icon.length<=MAX_ICON?icon:'';}catch{return '';}};
 const accentOf=()=>{const value=accent();return typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value)?value:'#3b6eea';};
 const frameState=p=>({geometry:p.geometry,title:p.wc.isDestroyed()?'':nameOf(p.wc.getTitle()),url:p.wc.isDestroyed()?p.url:p.wc.getURL(),loading:!p.wc.isDestroyed()&&p.wc.isLoading(),canGoBack:!p.wc.isDestroyed()&&p.wc.navigationHistory.canGoBack(),notice:p.notice||'',link:cardLink(p.geometry,p.origin),speed:reducedMotion()?'off':motionSpeed(),reducedMotion:reducedMotion(),revealed:Boolean(p.revealed),failure:p.failure||null,download:p.download?{name:p.download.name,url:p.download.url}:null,copied:Boolean(p.copiedAt&&Date.now()-p.copiedAt<COPIED_MS),dark:darkChrome(),accent:accentOf(),labels:labels(),keys:keys(),layout:p.geometry?.layout||'bar',header:p.geometry?.header??HEADER,dir:p.geometry?.rtl?'rtl':'ltr',limits:p.geometry?limits(p.geometry.frame):null,room:{rail:RAIL_NEED,chip:CHIP_ROOM,header:HEADER}});
 /** What the preview's page plays, for the sidebar's now-playing card (a preview is not a tab: its row is told with the preview's own state). */
 const mediaOf=p=>p.media&&(p.media.state==='playing'||p.media.state==='paused')&&!p.wc.isDestroyed()?{mediaId:mediaIdOf(p),media:p.media.state,mediaAt:p.media.at||0,muted:p.wc.isAudioMuted()}:{};
 const describe=p=>({sourceTabId:p.sourceTabId,url:p.wc.isDestroyed()?p.url:p.wc.getURL()||p.url,title:p.wc.isDestroyed()?'':nameOf(p.wc.getTitle()),loading:!p.wc.isDestroyed()&&p.wc.isLoading(),canGoBack:!p.wc.isDestroyed()&&p.wc.navigationHistory.canGoBack(),favicon:p.favicon||'',bounds:p.geometry?.view||null,...mediaOf(p)});
 /** A hidden preview only matters to the interface while it plays or has paused a sound: its now-playing card stays (its video goes on). */
 const hiddenSounds=()=>[...parked.values()].filter(p=>!p.asleep&&mediaOf(p).media).map(p=>({...describe(p),bounds:null}));
 const publish=()=>{const p=current;emit({type:'peek-state',peek:p?describe(p):null,parked:hiddenSounds()});if(p&&!p.frame.webContents.isDestroyed()){const message=frameState(p);if(p.returnSeq){message.returnSeq=p.returnSeq;/* the picture is sent once: the frame keeps it until the page is back */if(p.stillOnce!==undefined){message.still=p.stillOnce;p.stillOnce=undefined;}}p.frame.webContents.send('acira:peek-frame-state',message);}};
 /** The page view shows once the frame's card has formed (or the frame took too long). */
 function reveal(p){clearTimeout(p.revealTimer);clearTimeout(p.capTimer);if(current!==p||p.wc.isDestroyed()||p.revealed)return;p.revealed=true;p.shownOnce=true;p.view.setVisible?.(!p.failure&&!p.download);
  /* a page whose picture was taken as it left gives no new frame when it comes back until its size changes (measured on Electron 45: capture around a hide leaves the view's drawing stuck): one pixel, then its own size, as it is shown */
  if(p.wake){p.wake=false;if(p.geometry){const box=p.geometry.view;p.view.setBounds({...box,height:box.height-1});p.view.setBounds(box);}}
  publish();
  /* back on its tab: the keyboard returns to the preview's page, as it was */if(p.returnFocus){p.returnFocus=false;if(!p.failure&&!p.download)try{focusPage(p.wc);}catch{/* the page keeps its place */}}
  if(p.unheard){p.unheard=false;try{Promise.resolve(mediaSeen(mediaIdOf(p))).catch(()=>{});}catch{/* it starts when it is pressed */}}}
 /** Formed (the card is open, or the frame is slow) and painted (the page has a document, or it is slow): then the page shows. */
 function maybeReveal(p){if(current!==p||!p.formed)return;if(p.painted){reveal(p);return;}if(!p.capTimer)p.capTimer=setTimeout(()=>reveal(p),LOAD_CAP_MS);}
 function place(){
  const p=current,win=getWindow();if(!p||!win||win.isDestroyed())return;
  const geometry=geometryNow(p);if(!geometry){close();return;}
  p.geometry=geometry;p.frame.setBounds(geometry.frame);p.view.setBounds(geometry.view);publish();
 }
 /** Where the preview stands in the page area as it is now: at the chosen size, or at the size its edge is being dragged to. */
 function geometryNow(p){
  const page=pageBounds();if(!p?.sizing?.card||!page||!(page.width>0)||!(page.height>0))return peekGeometry(page,{size:size()});
  return peekGeometry(page,{card:dragSize(page,p.sizing.card,'se',0,0)});
 }
 /** An edge or a corner of the card is dragged (15.1). The frame draws the card at each new size and says it here; the page view follows in the same turn. The size is remembered once, at the end.
  * `reset` (a double click on an edge) goes back to the size chosen in Settings: the frame glides there the same way and ends with `up`. */
 function resize(p,message){
  if(current!==p||!p.formed||!message||typeof message!=='object')return;
  if(message.type==='down'){if(EDGES.includes(message.edge)&&p.geometry)p.sizing={edge:message.edge,card:{width:p.geometry.card.width,height:p.geometry.card.height},moved:false};return;}
  if(message.type==='reset'){p.sizing=null;const page=pageBounds();saveSize(null);const target=page&&cardSize(page,size());if(!target||!p.geometry)return;const card={width:p.geometry.card.width,height:p.geometry.card.height};
   if(card.width===target.width&&card.height===target.height)return;p.sizing={edge:'se',card,moved:true,back:true};p.frame.webContents.send('acira:peek-frame-state',{glideTo:target});return;}
  if(!p.sizing)return;
  if(message.type==='size'&&message.width>0&&message.height>0){
   const page=pageBounds();if(!page)return;p.sizing.card=dragSize(page,{width:message.width,height:message.height},'se',0,0);p.sizing.moved=true;
   const geometry=geometryNow(p);if(geometry){p.geometry=geometry;p.view.setBounds(geometry.view);}return;
  }
  if(message.type==='up'){const {card,moved,back}=p.sizing,page=pageBounds();p.sizing=null;if(moved&&!back&&page)saveSize(shareOf(page,card));place();}
 }
 /** Keep both views above the page views (layout re-adds those) and follow the page area. */
 function relayout(){if(!current)return;const win=getWindow();if(!win||win.isDestroyed())return;const visible=pageBounds()&&getState().tabs.some(t=>t.id===current.sourceTabId);if(!visible){close();return;}raise();place();}
 /** Main calls this once a layout's pages are in place: the active tab's hidden preview comes back over its page, in the same step, and only when the layout shows that tab. */
 function restore(){if(current||!parked.size)return false;const p=parked.get(getState().activeTabId),win=getWindow();if(!p||!win||win.isDestroyed()||!pageBounds()||!shows(p.sourceTabId))return false;unpark(p);return true;}
 /** Leaving the tab: both views leave the window at once (nothing covers the other tab); the page lives on, hidden, with its place, its scroll and its sound. */
 function park(p){
  if(current!==p)return;current=null;clearTimeout(p.revealTimer);clearTimeout(p.capTimer);clearTimeout(p.copiedTimer);p.capTimer=null;p.notice='';p.copiedAt=0;p.returnFocus=false;p.stillOnce=undefined;p.still='';p.sizing=null;
  menuGone();
  // A picture of the page as it is now, for the way back: asked for before the view goes, encoded after the switch.
  const take=(p.revealed&&!p.failure&&!p.download&&!p.wc.isDestroyed()&&typeof p.wc.capturePage==='function')?p.wc.capturePage():null;
  const turn=p.parkTurn=(p.parkTurn||0)+1;p.encode=null;
  if(take)p.wake=true;
  if(take)Promise.resolve(take).then(image=>{if(p.parkTurn!==turn||parked.get(p.sourceTabId)!==p||!image||image.isEmpty?.())return;p.encode=()=>{p.encode=null;try{p.still='data:image/jpeg;base64,'+image.toJPEG(STILL_QUALITY).toString('base64');}catch{p.still='';}};const timer=setTimeout(()=>p.encode?.(),STILL_ENCODE_MS);timer.unref?.();}).catch(()=>{});
  if(!p.frame.webContents.isDestroyed())p.frame.webContents.send('acira:peek-frame-state',{park:true});
  const win=getWindow();try{win?.contentView.removeChildView(p.view);}catch{}try{win?.contentView.removeChildView(p.frame);}catch{}p.view.setVisible?.(false);
  if(!p.shownOnce)p.unheard=true;p.revealed=false;p.formed=false;
  parked.set(p.sourceTabId,p);publish();
 }
 /** Back on its tab: the same page, where it was, on the preview's own opening (round the picture it was left with, so no loader and no blank card). A preview tab sleep let go reopens its address, as a slept tab reloads. */
 function unpark(p){
  const win=getWindow();parked.delete(p.sourceTabId);
  if(p.asleep){if(open({url:p.url,sourceTabId:p.sourceTabId,origin:p.origin}).ok&&current&&p.scroll)restoreScroll(current,p.scroll,p.url);return;}
  thaw(p);if(p.wc.isDestroyed()){dispose(p);return;}
  const geometry=peekGeometry(pageBounds(),{size:size()});if(!geometry){parked.set(p.sourceTabId,p);return;}
  current=p;p.geometry=geometry;p.formed=false;p.revealed=false;p.returnFocus=true;p.parkTurn=(p.parkTurn||0)+1;p.encode?.();
  p.returnSeq=(p.returnSeq||0)+1;p.stillOnce=p.still||'';p.still='';
  p.frame.setBounds(geometry.frame);p.view.setBounds(geometry.view);p.view.setVisible?.(false);win.contentView.addChildView(p.frame);win.contentView.addChildView(p.view);
  // The page is already there when it had a document before (a page still loading when it was left waits for it, as on opening).
  p.revealTimer=setTimeout(()=>{p.formed=true;maybeReveal(p);},reducedMotion()?0:REVEAL_MS);
  publish();
 }
 const restoreScroll=(p,scroll,url)=>{const wc=p.wc,go=()=>{if(!alive(p)||wc.isDestroyed()||wc.getURL()!==url)return;Promise.resolve(wc.executeJavaScript?.(`scrollTo(${Number(scroll.x)||0},${Number(scroll.y)||0})`)).catch(()=>{});};wc.once?.('did-finish-load',go);};
 /** A hidden preview goes for good (its tab closed or became another kind of tab, the window is closing): no motion, nothing of it is on screen. */
 function dispose(p){
  parked.delete(p.sourceTabId);if(p.asleep)return;clearTimeout(p.revealTimer);clearTimeout(p.capTimer);clearTimeout(p.copiedTimer);p.parkTurn=(p.parkTurn||0)+1;p.encode=null;p.still='';
  const lease=p.sleepRecord?.freezeLease;if(lease){p.sleepRecord.freezeLease=null;try{lease.release();}catch{}}
  detach(p);try{getWindow()?.contentView.removeChildView(p.view);}catch{}if(!p.wc.isDestroyed())p.wc.close();publish();
 }
 /** Everything: the shown one and every hidden one (the window closes, Tor starts). */
 function closeAll(){const closed=close();for(const p of [...parked.values()])dispose(p);return closed;}
 // ---- tab sleep (desktop/tab-sleep.cjs, main's adapter): a hidden preview is frozen and let go by the same rules as a hidden tab.
 const hiddenById=id=>[...parked.values()].find(p=>mediaIdOf(p)===id)||null;
 /** The hidden previews with a live page, as the sweep lists tabs. */
 function sleepTabs(){return [...parked.values()].filter(p=>!p.asleep&&!p.wc.isDestroyed()).map(p=>({id:mediaIdOf(p),url:p.wc.getURL()||p.url,title:p.wc.getTitle(),contentKind:'web',browserProfileId:p.profileId,loading:p.wc.isLoading(),audible:Boolean(p.wc.isCurrentlyAudible?.())}));}
 /** What main's page checks read about one (the shape of a tab page's record); null for anything else. */
 function sleepEntry(id){const p=hiddenById(id);if(!p||p.asleep||p.wc.isDestroyed())return null;return p.sleepRecord||(p.sleepRecord={view:p.view,privateTab:false,capture:[],discarding:false,closing:false,frozen:false,freezeLease:null});}
 function thaw(p){const record=p.sleepRecord;if(!record?.frozen)return;record.frozen=false;const lease=record.freezeLease;record.freezeLease=null;if(lease)Promise.resolve(lease.sendCommand('Page.setWebLifecycleState',{state:'active'})).catch(()=>{}).finally(()=>{try{lease.release();}catch{}});}
 /** The sweep's "sleep": the page and its frame are closed; the address and the scroll are kept, and it reloads when its tab is shown. */
 async function discard(id){
  const p=hiddenById(id);if(!p||p.asleep||p.wc.isDestroyed())return {slept:false,reason:'gone'};
  const url=webURL(p.wc.getURL())||p.url;let scroll=null;
  try{const found=await Promise.race([Promise.resolve(p.wc.executeJavaScript?.('[Math.round(scrollX),Math.round(scrollY)]')),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('slow')),1500);timer.unref?.();})]);if(Array.isArray(found))scroll={x:found[0],y:found[1]};}catch{/* it reopens at the top */}
  if(parked.get(p.sourceTabId)!==p)return {slept:false,reason:'visible'};
  const record={asleep:true,sourceTabId:p.sourceTabId,profileId:p.profileId,url,origin:p.origin,scroll};
  dispose(p);parked.set(record.sourceTabId,record);return {slept:true};
 }
 function raise(){const p=current,win=getWindow();if(!p||!win)return;const children=win.contentView.children;if(children.at(-1)===p.view&&children.at(-2)===p.frame)return;win.contentView.addChildView(p.frame);win.contentView.addChildView(p.view);}
 /** One meaning for a key or a header button, whichever view it came from. */
 function act(p,action){
  if(current!==p||p.wc.isDestroyed())return;
  if(action==='close')close();else if(action==='tab'&&p.download){/* a file link has no page to keep: the tab opens the link itself */const {url}=p.download;close();dispatch({type:'tab.new',url,browserProfileId:p.profileId,afterId:p.sourceTabId});}
  else if(action==='tab')promote('tab');else if(action==='split')promote('split');
  else if(action==='back'){if(p.wc.navigationHistory.canGoBack())p.wc.navigationHistory.goBack();}
  else if(action==='reload')p.wc.reload();else if(action==='stop')p.wc.stop();
  else if(action==='retry'){if(p.failure)p.wc.loadURL(p.failure.url||p.url).catch(()=>{});}
  else if(action==='download'){if(p.download){const {url}=p.download,source=p.sourceTabId;close();download(source,url);}}
  else if(action==='copy'){try{copyText(webURL(p.wc.getURL())||p.url);}catch{return;}p.copiedAt=Date.now();const copied=say('browsermenu.linkCopied');p.notice=copied;publish();clearTimeout(p.copiedTimer);p.copiedTimer=setTimeout(()=>{if(current===p&&p.notice===copied){p.notice='';publish();}},COPIED_MS);}
 }
 function open({url,sourceTabId,origin=null}){
  const target=webURL(url),state=getState(),source=state.tabs.find(t=>t.id===sourceTabId);const win=getWindow();
  if(source?.privacy)return {ok:false,code:'private'};
  if(!target||!source||!win||win.isDestroyed())return {ok:false,code:'invalid'};
  if(current&&current.sourceTabId===sourceTabId){current.wc.loadURL(target).catch(()=>{});return {ok:true,replaced:true};}
  const partition=partitionOf(source.browserProfileId);if(!partition)return {ok:false,code:'invalid'};
  /* another tab's preview stays that tab's: it is hidden, not closed; this tab's own earlier one gives way to the new link */if(current)park(current);const earlier=parked.get(sourceTabId);if(earlier)dispose(earlier);
  const frame=new WebContentsView({webPreferences:{preload:FRAME_PRELOAD,contextIsolation:true,nodeIntegration:false,sandbox:true,partition:'acira-peek-frame'}});
  frame.setBackgroundColor('#00000000');
  const view=new WebContentsView({webPreferences:{...(typeof tabsWebPreferences==='function'?tabsWebPreferences():tabsWebPreferences),partition,contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,preload:pagePreload,disableHtmlFullscreenWindowResize:true}});
  view.setBorderRadius?.(RADIUS);
  require('../page-drag.cjs').keepWindowFromPage(view.webContents);/* 14.9: the previewed site's own drag area never moves the window */
  const wc=view.webContents,p={frame,view,wc,url:target,sourceTabId,profileId:source.browserProfileId,geometry:null,notice:'',origin,favicon:stored(source.browserProfileId,target),listeners:[]};current=p;
  const on=(emitter,name,fn)=>{emitter.on(name,fn);p.listeners.push(()=>emitter.removeListener(name,fn));};
  configure(wc.session,source.browserProfileId);
  try{pageCreated(wc,source);}catch{/* a preview opens even when its appearance could not be set */}
  // Its sound reaches the now-playing card like a tab's, by the preview's own id (desktop/media-controls.cjs follows the page's events); the same page keeps its state when it becomes a tab (attach hands it over).
  p.media={state:null,at:0};
  try{attachMedia(mediaIdOf(p),wc,patch=>{if(!patch)return;if(Object.hasOwn(patch,'media'))p.media.state=patch.media||null;if(typeof patch.mediaAt==='number')p.media.at=patch.mediaAt;if(alive(p))publish();},{muted:()=>!wc.isDestroyed()&&wc.isAudioMuted(),/* a preview left before it was ever shown does not start playing unseen, as a background tab does not */unseen:()=>current!==p&&!p.shownOnce});}catch{/* a preview plays without a card */}
  wc.setWebRTCIPHandlingPolicy?.('default_public_interface_only');
  // A link that asks for a new tab stays in the peek; real popups are refused (nothing escapes).
  // Thin scrollbars have no end buttons, so nothing is cut at the rounded corner (QA M33). Kept for removal on promotion.
  const thin=()=>{if(wc.isDestroyed())return;wc.insertCSS('html{scrollbar-width:thin}',{cssOrigin:'user'}).then(key=>{if(alive(p)&&!wc.isDestroyed())p.thinKey=key;else if(!wc.isDestroyed())wc.removeInsertedCSS(key).catch(()=>{});},()=>{});};
  on(wc,'dom-ready',thin);
  for(const name of ['dom-ready','did-fail-load'])on(wc,name,()=>{p.painted=true;maybeReveal(p);});
  // A link that fails shows the card's own error state (the address, the reason, Try again) instead of a blank page, and a link that
  // downloads says so (Download from the source tab, or Open as tab): the page view stays hidden while either shows.
  on(wc,'did-fail-load',(_event,code,description,url,isMainFrame)=>{if(isMainFrame!==true||code===-3||!alive(p))return;p.failure=peekFailure(description,webURL(url)||p.url);p.view.setVisible?.(false);publish();});
  // Try again or a link that works: the card shows its loader until the next document, as on opening.
  on(wc,'did-start-navigation',(event,_url,inPlace,isMainFrame)=>{const main=event?.isMainFrame??isMainFrame,same=event?.isSameDocument??inPlace;if(!main||same||!alive(p)||!p.failure&&!p.download)return;p.failure=null;p.download=null;p.revealed=false;p.painted=false;clearTimeout(p.capTimer);p.capTimer=null;publish();});
  wc.setWindowOpenHandler(details=>{const next=webURL(details.url);if(next&&['foreground-tab','background-tab','default'].includes(details.disposition)&&details.disposition!=='new-window')setImmediate(()=>{if(alive(p)&&!wc.isDestroyed())wc.loadURL(next).catch(()=>{});});return {action:'deny'};});
  on(wc.session,'will-download',(event,item,source)=>{if(source!==wc)return;let name='',url='';try{name=item.getFilename();url=item.getURL();}catch{/* a bare item */}item.cancel();if(!alive(p))return;p.download={name:String(name||'').slice(0,255),url:webURL(url)||p.url};p.view.setVisible?.(false);publish();});
  // Keys work from the page and from the frame: Esc closes, Ctrl+Enter keeps it as a tab, Ctrl+Shift+Enter beside this page.
  const keyed=(event,input)=>{const action=peekKey(input);if(!action)return;event.preventDefault();act(p,action);};
  on(wc,'before-input-event',keyed);
  // Right-click inside the preview: the same page menu a tab has (links, images, text, back/reload, Inspect), for the preview's profile and the tab it came from.
  on(wc,'context-menu',(_event,params)=>{if(current!==p||wc.isDestroyed()||p.failure||p.download)return;try{contextMenu({wc,params,sourceTabId:p.sourceTabId,bounds:p.view.getBounds()});}catch{/* the menu is an extra: the preview goes on */}});
  // A press in the preview (its page, or the card and backdrop of its frame) closes that menu, as a press in a tab's page closes the tab's (main.cjs ensurePage): a right-click while a menu is up closes it first, so the new menu opens at the new place.
  const pressed=(_event,input)=>{if(current===p&&input?.type==='mouseDown')menuGone();};
  on(wc,'before-mouse-event',pressed);
  // The preview's page loads another document, or crashes: a menu opened over it has nothing left to act on (a tab's page does the same, main.cjs closePageMenuOf).
  on(wc,'did-start-navigation',(event,_url,inPlace,isMainFrame)=>{const main=event?.isMainFrame??isMainFrame,same=event?.isSameDocument??inPlace;if(main&&!same&&current===p)menuGone();});
  on(wc,'render-process-gone',()=>{if(current===p)menuGone();/* a hidden preview that crashed has nothing to come back to */else if(parked.get(p.sourceTabId)===p)dispose(p);});
  // The preview's own site icon, for the marker card beside the source's icon in the sidebar (a favorite's tile, a tab's row). It is picked the way a tab's
  // is (tab-icons: the page's own icon set, the one sharp enough for the card) and cleared when the preview goes to another document.
  on(wc,'did-navigate',()=>{p.iconSequence=(p.iconSequence||0)+1;p.favicon=stored(p.profileId,wc.getURL());});
  on(wc,'page-favicon-updated',(_event,favicons)=>{
   const announced=(Array.isArray(favicons)?favicons:[]).filter(f=>typeof f==='string'&&/^https?:/.test(f)),sequence=p.iconSequence=(p.iconSequence||0)+1;
   try{resolveIcon(wc,{announced,pageUrl:wc.getURL(),current:()=>alive(p)&&!wc.isDestroyed()&&p.iconSequence===sequence,deliver:found=>{if(!alive(p)||p.iconSequence!==sequence)return;p.favicon=found&&typeof found.data==='string'&&found.data.length<=MAX_ICON?found.data:'';publish();}});}catch{/* the card keeps the globe */}
  });
  for(const name of ['did-navigate','did-navigate-in-page','page-title-updated','did-start-loading','did-stop-loading'])on(wc,name,()=>{if(alive(p))publish();});
  frame.webContents.ipc.on('acira:peek-frame',(_event,command)=>{if(command==='gone'){p.gone?.();return;}if(current!==p)return;if(command==='ready')publish();else if(command==='entered'){p.formed=true;maybeReveal(p);}else act(p,command);});
  frame.webContents.ipc.on('acira:peek-frame-size',(_event,message)=>resize(p,message));
  frame.webContents.on('before-input-event',keyed);frame.webContents.on('before-mouse-event',pressed);
  win.contentView.addChildView(frame);win.contentView.addChildView(view);
  view.setVisible?.(false);p.revealTimer=setTimeout(()=>{p.formed=true;maybeReveal(p);},reducedMotion()?0:REVEAL_MS);
  frame.webContents.loadFile(FRAME).catch(()=>{});
  place();wc.loadURL(target).catch(()=>{});wc.focus();
  return {ok:true};
 }
 function detach(p){for(const off of p.listeners.splice(0))try{off();}catch{}const win=getWindow();try{win?.contentView.removeChildView(p.frame);}catch{}if(!p.frame.webContents.isDestroyed())p.frame.webContents.close();}
 function close(){const p=current;if(!p)return false;current=null;clearTimeout(p.revealTimer);clearTimeout(p.capTimer);clearTimeout(p.copiedTimer);
  // Its page menu goes with it (a menu left over the page would act for a preview that is gone).
  menuGone();
  // Keyboard focus goes back to the page the peek came from (it was inside the views being removed).
  const hadFocus=[p.wc,p.frame.webContents].some(wc=>wc&&!wc.isDestroyed?.()&&wc.isFocused?.());
  // The page goes at once; the frame shrinks its card back into the link (exit ~⅔ of enter) and is removed when it says so.
  const frame=p.frame,leaving=!reducedMotion()&&!frame.webContents.isDestroyed();
  if(leaving){for(const off of p.listeners.splice(0))try{off();}catch{}let done=false;p.gone=()=>{if(done)return;done=true;clearTimeout(timer);detach(p);};const timer=setTimeout(p.gone,EXIT_MS);frame.webContents.send('acira:peek-frame-state',{...frameState(p),leaving:true,reducedMotion:false});}
  else detach(p);
  try{getWindow()?.contentView.removeChildView(p.view);}catch{}if(!p.wc.isDestroyed())p.wc.close();if(hadFocus)focusSource(p.sourceTabId);publish();return true;}
 /** "Open as tab" keeps the same WebContents (history, scroll, form state intact); "Open in split" puts it beside the source. */
 function promote(mode){
  const p=current;if(!p||p.wc.isDestroyed())return {ok:false,code:'closed'};
  const url=webURL(p.wc.getURL())||p.url,title=p.wc.getTitle();
  p.muted=p.wc.isAudioMuted();
  current=null;clearTimeout(p.revealTimer);clearTimeout(p.capTimer);clearTimeout(p.copiedTimer);menuGone();detach(p);if(p.thinKey)p.wc.removeInsertedCSS(p.thinKey).catch(()=>{});p.view.setVisible?.(true);p.wc.setWindowOpenHandler(()=>({action:'deny'}));p.view.setBorderRadius?.(0);
  const before=new Set(getState().tabs.map(t=>t.id));
  // ensurePage takes this view instead of creating one; the reducer only learns the address.
  const claim={view:p.view,url};adopted.set('next',claim);
  dispatch({type:'tab.new',url,background:mode==='split',browserProfileId:p.profileId,afterId:p.sourceTabId});
  const fresh=getState().tabs.find(t=>!before.has(t.id));
  if(!fresh){adopted.delete('next');try{getWindow()?.contentView.removeChildView(p.view);}catch{}p.wc.close();publish();return {ok:false,code:'failed'};}
  if(adopted.get('next')===claim){adopted.delete('next');adopted.set(fresh.id,claim);}
  if(title)dispatch({type:'tab.update',id:fresh.id,patch:{title}});
  // A preview the person had muted stays muted as a tab (the tab's own state decides, and it would unmute the page).
  if(p.muted)dispatch({type:'tab.mute',id:fresh.id,muted:true});
  if(mode==='split'){const split=getState().windowUi?.split;if(split?.tabIds.includes(p.sourceTabId)&&split.tabIds.length<4)dispatch({type:'split.add',tabId:fresh.id});else dispatch({type:'split.open',tabIds:[p.sourceTabId,fresh.id]});
   // The peeked page is the one being read: it becomes the current pane, so the toolbar, Ctrl+W and Close tab all mean it (founder bug 27 Oct:
   // it stayed in the background and closing "it" closed the page it came from).
   if(getState().windowUi?.split?.tabIds.includes(fresh.id))dispatch({type:'tab.select',id:fresh.id});}
  publish();
  // The keyboard stays with the page (the header button that promoted it is gone with the frame).
  if(!p.wc.isDestroyed())p.wc.focus();
  // A claim nobody took (e.g. the page area is hidden) must not leak the view.
  setTimeout(()=>{const left=adopted.get(fresh.id);if(left===claim){adopted.delete(fresh.id);try{getWindow()?.contentView.removeChildView(p.view);}catch{}if(!p.wc.isDestroyed())p.wc.close();}},10000);
  return {ok:true,tabId:fresh.id};
 }
 /** Called by ensurePage: the peek's own view when this tab was just promoted from it. */
 function adopt(tabId){const claim=adopted.get(tabId)||adopted.get('next');if(!claim)return null;adopted.delete(tabId);if(adopted.get('next')===claim)adopted.delete('next');return claim.view.webContents.isDestroyed()?null:claim.view;}
 /** After every committed action: a peek belongs to its tab. It is hidden while that tab is not the active one (a tab or workspace switch), and closes with it (closed, moved to another profile, made private). */
 function onState(state){
  const owner=p=>state.tabs.find(t=>t.id===p.sourceTabId),keeps=(p,tab)=>Boolean(tab)&&!tab.privacy&&tab.browserProfileId===p.profileId;
  for(const p of [...parked.values()])if(!keeps(p,owner(p)))dispose(p);
  if(!current)return;
  if(!keeps(current,owner(current)))close();else if(state.activeTabId!==current.sourceTabId)park(current);
 }
 /** Alt+click, Shift+click or a hold inside a peek replaces it; from a tab it opens one. */
 function fromPage(sender,url,ownerTabId,origin=null){if(current&&sender===current.wc){const target=webURL(url);if(target)current.wc.loadURL(target).catch(()=>{});return true;}if(everyPreview().some(p=>p.wc===sender))return true;if(ownerTabId)return open({url,sourceTabId:ownerTabId,origin}).ok;return false;}
 function handle(request){
  if(!request||typeof request!=='object'||typeof request.type!=='string')throw new Error('Invalid peek request.');
  const allowed={'peek.open':['url','tabId'],'peek.close':[],'peek.promote':[],'peek.split':[],'peek.state':[],'peek.mute':['muted','sourceTabId']}[request.type];
  if(!allowed)throw new Error('Unknown peek request.');for(const key of Object.keys(request))if(key!=='type'&&!allowed.includes(key))throw new Error('Unexpected peek request field.');
  if(request.type==='peek.open'){const state=getState();return open({url:request.url,sourceTabId:typeof request.tabId==='string'?request.tabId:state.activeTabId});}
  if(request.type==='peek.close')return {ok:close()};
  if(request.type==='peek.promote')return promote('tab');
  if(request.type==='peek.split')return promote('split');
  if(request.type==='peek.mute'){const p=request.sourceTabId===undefined?current:everyPreview().find(item=>item.sourceTabId===request.sourceTabId&&!item.asleep);if(!p||p.wc.isDestroyed()||typeof request.muted!=='boolean')return {ok:false};p.wc.setAudioMuted(request.muted);publish();return {ok:true};}
  return {ok:true,peek:current?describe(current):null,parked:hiddenSounds()};
 }
 /** The tab a preview page came from, when `wc` is the open preview's own page; null for any other contents (the context menu and the downloads act for that tab). */
 function sourceOf(wc){const p=everyPreview().find(item=>!item.asleep&&item.wc===wc);return p&&!wc.isDestroyed()?p.sourceTabId:null;}
 /** The preview's own page while it holds the screen (shown, no error or download card): where the keyboard goes back to when a menu or popup over it closes. */
 function focusTarget(){const p=current;return p&&p.revealed&&!p.failure&&!p.download&&!p.wc.isDestroyed()?p.wc:null;}
 /** The previews' sounds, shown and hidden, as the card's main-sound rule reads a tab's (Alt+P): {id, media, mediaAt} each. */
 function mediaTabs(){return everyPreview().filter(p=>!p.asleep&&!p.wc.isDestroyed()).map(mediaOf).filter(m=>m.media).map(m=>({id:m.mediaId,media:m.media,mediaAt:m.mediaAt}));}
 /** The ids the previews' pages are followed by (the card's commands name them). */
 function mediaIds(){return everyPreview().filter(p=>!p.asleep).map(mediaIdOf);}
 return {open,close,closeAll,promote,adopt,relayout,restore,onState,fromPage,handle,sourceOf,focusTarget,mediaTabs,mediaIds,sleepTabs,sleepEntry,discard,/* the active tab has a hidden preview that is about to come back */holds:tabId=>parked.has(tabId),get active(){return Boolean(current);},get webContents(){return current?.wc||null;}};
}
module.exports={createPeek,peekGeometry,cardOrigin,cardLink,peekKey,peekFailure,HEADER};
