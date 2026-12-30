'use strict';
// 15.1: the screenshot editor's view, over the page area of the tab it was opened on (desktop/shot-editor.html draws it, shot-editor.js runs it).
//  - it exists only while it is open: a transparent view of its own, above the page and under the popups, whose web contents is closed with it (every pixel of the picture goes with it)
//  - it grows out of the notice's small picture and goes back into it: where that is comes from the interface as it stands, and so do the colors, the material, the corner and the speed
//  - it follows the page's box, steps aside while another tab is shown, and goes with its tab. What it hands back (Done, Save, copied text) goes to desktop/shot-after.cjs
//  - nothing drawn is lost without a word: closing it copies the edited picture; a tab, a window or Acira closed over it asks first (`drawn`, main's own question about unsaved work)
const path=require('node:path');
const PAGE=path.join(__dirname,'shot-editor.html'),PRELOAD=path.join(__dirname,'shot-editor-preload.cjs'),STATE='acira:shot-editor-state';
const TOKENS=['--text','--overlay','--accent','--on-accent','--ink','--menu-hover','--menu-r','--elevation-rim','--float-shadow','--menu-plate','--menu-shine','--menu-top-edge','--focus-ring-color',/* its color picker's */'--raised','--shadow','--rim','--toggle-on'];
const WORDS=['editor','crop','resize','pen','marker','arrow','box','text','blur','pick','words','undo','redo','save','saveTip','done','doneTip','color','red','orange','yellow','green','blue','black','white','ownColor','width3','thin','medium','thick','blurHint','pickHint','hexCopied','shape','free','original','apply','width','height','percent','link','reading','noText','quickRead','quickLate','exactRead','wordsHint','copyAll','copyPart','textCopied','discard','keep','drop','working','failed','savedTo','fit'];
/* words other places have already: said there and here with one message */
const SHARED=['screenshot.saveFailed','app.close',...['fieldLabel','hueLabel','hex','cancel','colourWords',...['red','orange','amber','yellow','lime','green','teal','cyan','blue','indigo','violet','purple','magenta','pink','grey'].map(name=>'hue.'+name)].map(id=>'owncolours.'+id)];
/* where the small picture lies in the notice, without the notice's own leaving motion (its stack does not move; what is inside it is counted by layout, which a transform does not change) */
const THUMB=`(()=>{const thumb=document.querySelector('.t-slot[data-front] .t-thumb')||document.querySelector('.t-thumb'),stack=thumb&&thumb.closest('.t-stack');if(!stack)return null;let x=0,y=0,node=thumb;while(node&&node!==stack){x+=node.offsetLeft;y+=node.offsetTop;node=node.offsetParent;}if(node!==stack)return null;const box=stack.getBoundingClientRect();return {x:box.x+x,y:box.y+y,width:thumb.offsetWidth,height:thumb.offsetHeight};})()`;
const LOOK=`(()=>{const app=document.querySelector('.app');if(!app)return null;const style=getComputedStyle(app),vars={};for(const name of ${JSON.stringify(TOKENS)}){const value=style.getPropertyValue(name).trim();if(value)vars[name]=value;}return {vars,theme:app.dataset.theme||'',material:app.dataset.menuMaterial||'glass',dir:document.documentElement.dir||style.direction,lang:document.documentElement.lang};})()`;
const PNG=[137,80,78,71],WAIT_MS=20_000,ASKED_MS=120_000;

function createShotEditor({WebContentsView,getWindow,getSession,layoutNow,/* the page's own share of the page area: the chat or a side panel may stand beside it */beside=bounds=>bounds,/* the corners the page has there */radius=()=>layoutNow()?.pageRadius??12,activeTab,hasTab,uiScale,interfaceView,popups,speed,tr,nativeImage,focus,track,refocus,shortcut,pageOf,reader=null,ownColor=()=>'',keepColor=()=>{},mac=process.platform==='darwin',debug=()=>{},page=PAGE,preload=PRELOAD}){
 const editors=new Map();let spare=null;   // one for each tab that has it open (it belongs to its page), and one made ready while the pointer is on the notice
 const here=()=>{const editor=editors.get(activeTab());return editor&&!editor.closed?editor:null;};
 const within=(promise,ms)=>Promise.race([Promise.resolve(promise).catch(error=>{debug('ask',error);return null;}),new Promise(resolve=>setTimeout(resolve,ms,null))]);
 const live=editor=>!editor.closed&&!editor.wc.isDestroyed();
 const send=(editor,state)=>{if(live(editor))try{editor.wc.send(STATE,state);}catch(error){debug('send',error);}};
 const round=box=>({x:Math.round(box.x),y:Math.round(box.y),width:Math.round(box.width),height:Math.round(box.height)});
 function boundsNow(){const found=layoutNow();const page=found?.pageBounds&&beside(found.pageBounds);return found?.visible===false||!(page?.width>40&&page.height>40)?null:round(page);}

 /** The small picture's box in the window, wherever the notice is drawn (over a website it is in the popup layer, on an Acira page in the interface). */
 async function thumbBox(){
  const scale=uiScale(),{host,view}=popups()||{},base=interfaceView();
  if(host&&view&&!view.webContents.isDestroyed()&&host.getVisible()){const at=await within(view.webContents.executeJavaScript(THUMB),250);if(at){const a=host.getBounds(),b=view.getBounds();return {x:a.x+b.x+at.x*scale,y:a.y+b.y+at.y*scale,width:at.width*scale,height:at.height*scale};}}
  const at=base&&await within(base.webContents.executeJavaScript(THUMB),250);if(!at)return null;const b=base.getBounds();return {x:b.x+at.x*scale,y:b.y+at.y*scale,width:at.width*scale,height:at.height*scale};
 }
 /** A small still of what lies under the editor, for the Glass plate (blurred there, as the menus blur theirs). */
 async function under(bounds){
  const own=pageOf(),wc=own||interfaceView()?.webContents;if(!wc||wc.isDestroyed())return '';
  const image=await within(own?wc.capturePage():wc.capturePage({x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height}),500);if(!image||image.isEmpty())return '';
  const size=image.getSize();return image.resize({width:Math.min(size.width,Math.max(80,Math.round(bounds.width/3))),quality:'good'}).toDataURL();
 }

 function insert(view){const root=getWindow().contentView,at=popups()?.host?root.children.indexOf(popups().host):-1;if(at>=0)root.addChildView(view,at);else root.addChildView(view);}
 function remove(editor){
  if(editor.closed)return;editor.closed=true;if(editors.get(editor.tabId)===editor)editors.delete(editor.tabId);if(spare===editor)spare=null;clearTimeout(editor.timer);const had=!editor.wc.isDestroyed()&&editor.wc.isFocused();
  try{const window=getWindow();if(window&&!window.isDestroyed())window.contentView.removeChildView(editor.view);}catch{}
  try{if(!editor.wc.isDestroyed())editor.wc.close();}catch{}
  if(editor.on)try{reader?.stop(editor);}catch{}
  editor.shot=null;if(had||editor.on)try{refocus();}catch{}
 }
 const pictureOf=(value,scale=1)=>{
  if(!value)return null;const {png,width,height,dense,preview}=value;
  if(!(png instanceof Uint8Array)||PNG.some((byte,i)=>png[i]!==byte)||!(width>=1&&height>=1&&width*height<=2e8))throw new Error('The edited picture is not a PNG.');
  let image=null;try{image=/^data:image\/png;base64,/.test(preview)?nativeImage.createFromDataURL(preview):null;}catch{}
  return {png:Buffer.from(png.buffer,png.byteOffset,png.byteLength),width:Math.round(width),height:Math.round(height),dense:dense>0?dense/scale:1,preview:image&&!image.isEmpty()?image:nativeImage.createFromBuffer(Buffer.from(png))};
 };

 async function heard(editor,message){
  if(message.type!=='ready'&&!editor.on)return;
  const {on,shot}=editor;
  switch(message.type){
   case 'ready':if(!editor.ready){editor.ready=true;send(editor,{type:'prepare',png:shot.png,width:shot.width,height:shot.height,dense:shot.dense*editor.scale});editor.whenReady();}return;
   case 'shown':clearTimeout(editor.timer);editor.shown=true;try{reader?.warm?.();}catch(error){debug('warm',error);}return;   // a Mac prepares its exact text reader for about a minute, once: it starts now, so Copy text finds it further along
   case 'done':{let edited;try{edited=pictureOf(message.picture,editor.scale);}catch(error){debug('done',error);send(editor,{type:'landed',failed:true});return;}await on.done(edited);send(editor,{type:'landed'});return;}
   case 'stay':editor.next=null;return;   // Keep editing: a newer screenshot that wanted this place does not get it
   case 'changed':editor.drawn=message.on===true;return;
   case 'own-color':if(/^#[\dA-F]{6}$/i.test(message.color))keepColor(message.color.toUpperCase());return;
   case 'back':if(!editor.next)on.back();send(editor,{type:'landed'});return;
   case 'save':{let folder=null,failed=false;try{folder=await on.save(pictureOf(message.picture,editor.scale));}catch(error){debug('save',error);failed=true;}send(editor,{type:'saved',folder,failed});if(live(editor))focus(editor.wc);return;}
   case 'copy-text':if(message.text)await on.copyText(String(message.text));return;
   case 'words':{const n=editor.asks=(editor.asks||0)+1;let lines=null;try{reader?.stop(editor);const picture=pictureOf(message.picture,editor.scale);if(reader)lines=await reader.read({png:picture?.png||shot.png,width:shot.width,height:shot.height,dense:shot.dense,owner:editor},quick=>{if(editor.asks===n)send(editor,{type:'words',n,lines:quick,quick:true});});}catch(error){if(!error?.stopped)debug('words',error);/* closed, or asked again, while it was read: nothing went wrong */}if(editor.asks===n)send(editor,{type:'words',n,lines});return;}
   case 'closed':{const {next}=editor;remove(editor);if(next&&activeTab()===editor.tabId)await open(next.shot,next.on);}
  }
 }

 /** The view with its page and the picture in it, not on screen yet. */
 function make(shot,bounds){
  const scale=uiScale();
  const view=new WebContentsView({webPreferences:{preload,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,spellcheck:false,backgroundThrottling:false,/* Windows: the system's own text reader, given to this page only (Copy text) */...(reader?.where()==='page'?{enableBlinkFeatures:'ShapeDetection'}:{}),zoomFactor:scale,session:getSession()}});
  view.setBackgroundColor('#00000000');const corners=radius();view.setBorderRadius(corners);
  const wc=view.webContents,editor={view,wc,shot,on:null,scale,tabId:activeTab(),bounds,corners,closed:false,ready:false,shown:false,under:under(bounds),at:Date.now()};editor.loaded=new Promise(resolve=>{editor.whenReady=resolve;});
  try{wc.setZoomMode('isolated');wc.setZoomFactor(scale);}catch{}
  wc.setWindowOpenHandler(()=>({action:'deny'}));wc.on('will-navigate',event=>event.preventDefault());
  wc.ipc.on('acira:shot-editor',(event,message)=>{if(!live(editor)||event.sender!==wc||!message||typeof message.type!=='string')return;void heard(editor,message).catch(error=>debug(message.type,error));});
  wc.on('before-input-event',(event,input)=>{
   if(input.type!=='keyDown')return;const mod=mac?input.meta:input.control,key=String(input.key).toLowerCase();
   if(mod&&!input.alt){if('zyscaxv+-=_0'.includes(key)&&key.length===1)return;if(key==='w'&&!input.shift){event.preventDefault();send(editor,{type:'leave'});return;}}
   if(key==='escape'||!input.meta&&!input.control&&!input.alt&&key.length===1)return;shortcut(wc,event,input);
  });
  /* the page is gone (a crash): the notice comes back, the picture is still copied */
  const lost=()=>{if(editor.closed)return;const {on,drawn}=editor;remove(editor);try{on?.back(drawn?{lost:true}:undefined);}catch{}};editor.lost=lost;wc.on('render-process-gone',lost);wc.once('destroyed',lost);track?.(wc);view.setBounds(bounds);void wc.loadFile(page).catch(error=>{debug('load',error);lost();});
  return editor;
 }
 /** The pointer is on the notice: Edit may follow, so the view is made now and grows out of the small picture at once when it does. It goes again when nothing follows. */
 function prepare(shot){const bounds=boundsNow();if(!bounds||here()||spare?.shot===shot)return;if(spare)remove(spare);const editor=spare=make(shot,bounds);editor.timer=setTimeout(()=>remove(editor),WAIT_MS);}

 /** `shot`: {id, png, width, height, dense}. `on`: {done, save, back, copyText} (shot-after.cjs). */
 async function open(shot,on){
  const window=getWindow(),bounds=boundsNow();if(!window||window.isDestroyed()||!bounds)return false;
  const old=here();if(old){old.next={shot,on};send(old,{type:'leave',next:true});focus(old.wc);return true;}   // the newer picture takes its place; with something drawn it asks first
  const kept=spare&&!spare.closed&&spare.shot===shot&&spare.scale===uiScale()?spare:null;if(spare&&!kept)remove(spare);spare=null;
  const editor=kept||make(shot,bounds),{view,wc,scale}=editor;clearTimeout(editor.timer);Object.assign(editor,{on,tabId:activeTab(),bounds,corners:radius()});editors.set(editor.tabId,editor);view.setBounds(bounds);view.setBorderRadius(editor.corners);insert(view);
  editor.timer=setTimeout(()=>{if(!editor.shown)editor.lost();},15_000);
  if(Date.now()-editor.at>10_000)editor.under=under(bounds);
  void (async()=>{
   const [thumb,look,still]=await Promise.all([thumbBox(),within(interfaceView()?.webContents.executeJavaScript(LOOK),400),editor.under,editor.loaded]),words={};for(const id of [...WORDS.map(id=>'shots.'+id),...SHARED])words[id]=tr(id);
   send(editor,{type:'open',thumb:thumb&&{x:(thumb.x-bounds.x)/scale,y:(thumb.y-bounds.y)/scale,width:thumb.width/scale,height:thumb.height/scale},corner:parseFloat(look?.vars?.['--menu-r'])||24,
    vars:look?.vars||{},theme:(look?.theme||(layoutNow().appearance==='light'?'light':'dark'))==='light'?'light':'dark',material:['matte','glossy'].includes(look?.material)?look.material:'glass',dir:look?.dir==='rtl'?'rtl':'ltr',lang:look?.lang||'en',speed:speed(),under:still,words,own:String(ownColor()||''),mac,text:reader?.where()||''});
  })().catch(error=>debug('open',error));
  try{focus(wc);}catch{}
  return true;
 }
 /** Every layout: the page's box, and whether this tab is the one shown. */
 function layout(){for(const editor of [...editors.values()])place(editor);}
 function place(editor){
  if(editor.closed||editor.finishing)return;if(!hasTab(editor.tabId)){if(editor.drawn&&!(Date.now()-editor.asked<ASKED_MS))finish(editor);else remove(editor);return;}
  const bounds=boundsNow(),shown=!!bounds&&activeTab()===editor.tabId;
  if(bounds&&(bounds.x!==editor.bounds.x||bounds.y!==editor.bounds.y||bounds.width!==editor.bounds.width||bounds.height!==editor.bounds.height)){editor.bounds=bounds;editor.view.setBounds(bounds);}
  if(bounds&&radius()!==editor.corners){editor.corners=radius();editor.view.setBorderRadius(editor.corners);}
  if(editor.view.getVisible()!==shown){editor.view.setVisible(shown);if(shown)focus(editor.wc);}
 }
 /** Its place is gone, or pictures of pages have to go: what was drawn on it is copied (the notice says so), out of sight, and then it is closed. */
 function finish(editor){if(editor.finishing||editor.closed)return;editor.finishing=true;try{editor.view.setVisible(false);}catch{}send(editor,{type:'finish'});clearTimeout(editor.timer);editor.timer=setTimeout(()=>remove(editor),WAIT_MS);}
 /** Is something drawn in this tab's editor that nobody has yet? Asked before a tab, a window or Acira closes (main's unsavedTabs), whose question then speaks for the drawing. */
 function drawn(tabId){const editor=editors.get(tabId);if(!editor||editor.closed||!editor.drawn)return false;editor.asked=Date.now();return true;}
 /** Every picture of a page held here goes: one made ready, and every open editor (a drawing on it is copied first, never thrown away). */
 function forgetPictures(){for(const editor of [...editors.values(),spare])if(editor)editor.on&&editor.drawn?finish(editor):remove(editor);}
 return {open,layout,prepare,drawn,forgetPictures,close:()=>{for(const editor of [...editors.values(),spare])if(editor)remove(editor);},isOpen:()=>!!here(),contents:()=>{const editor=here();return editor&&!editor.wc.isDestroyed()?editor.wc:null;}};
}
module.exports={createShotEditor,WORDS,SHARED};
