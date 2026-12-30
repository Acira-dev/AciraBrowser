'use strict';
// 15.1: what happens to a page screenshot once it is taken (desktop/page-capture.cjs takes it). No question any more:
//  - it is copied, always and before anything else; what follows can fail without the copy failing
//  - a Save dialog that is still open never holds up the next screenshot: that one is copied at once, and its own dialog comes when the first is answered
//  - Settings > Downloads > After a screenshot: only that, or also saved to the chosen folder, or a Save dialog each time
//  - the notice shows its small picture, "Copied", and Edit and Save; once it is saved too, "Copied and saved", the folder, and Edit and Show in folder. Edit opens the editor over the page (desktop/shot-editor.cjs)
// The newest picture is kept in memory for the notice's two buttons (its PNG, never its pixels) and dropped after a few minutes. In a private or Tor page nothing goes to disk unless the person presses Save.
const path=require('node:path');
const {writeImageToClipboard,writePngToClipboard}=require('./clipboard-image.cjs');

const DECODE_MAX_PIXELS=60_000_000;   // a picture larger than this goes to the clipboard as the PNG it already is (unpacking it first would hold hundreds of MB)
const KEEP_MS=4*60_000,NOTICE_MS=12_000,GROUP='screenshot';

function createShotAfter({debug=()=>{},downloads,ownerFor,clipboard,ClipboardItem,nativeImage,tr,toast,thumbnailOf,screenshotName,now=()=>Date.now(),after=()=>null,isPrivate=()=>false,editor=()=>null}){
 let kept=null,timer=null,count=0,line=Promise.resolve(),said=null,drops=0;   // drops: how often every kept picture was let go (forgetPictures)
 const newId=()=>'shot-'+(++count).toString(36)+'-'+(now()%1e9).toString(36);
 /** The newest shot only: {id, png, preview, width, height, dense, tab, wc, saved}. */
 function keep(shot){clearTimeout(timer);kept=shot;if(shot){timer=setTimeout(()=>{kept=null;},KEEP_MS);timer.unref?.();}return shot;}
 async function copy(png,image,pixels){
  try{
   if(pixels<=DECODE_MAX_PIXELS)await writeImageToClipboard(clipboard,image||nativeImage.createFromBuffer(png),ClipboardItem);
   else await writePngToClipboard(clipboard,png,ClipboardItem);
   return true;
  }catch(error){debug('copy',error);return false;}
 }
 const choice=()=>{try{const found=after()||{};return {after:['folder','ask'].includes(found.after)?found.after:'copy',folder:String(found.folder||''),missing:found.missing===true};}catch{return {after:'copy',folder:'',missing:false};}};
 /** One Save dialog at a time, in the order the pictures were taken. */
 const inTurn=ask=>{const turn=line.then(ask);line=turn.catch(()=>{});return turn;};
 /** Into the folder (a name no file has), else the Save dialog. Null: the person pressed Cancel. */
 const write=(shot,folder)=>folder?put(shot,folder):inTurn(()=>put(shot,''));
 async function put(shot,folder){const saved=await downloads.saveFile(ownerFor(shot.tab,shot.wc),screenshotName(new Date(now())),shot.png,folder?{into:folder}:{askWhere:'always'});if(saved)shot.saved={id:saved.id,path:saved.path,owner:saved.owner};return saved;}
 const folderName=file=>path.basename(path.dirname(file))||path.dirname(file);

 /** `by` 'save': the person pressed Save, so the notice says that. */
 function say(shot,{by='',trouble='',notes=[]}={}){
  const saved=shot.saved,copied=shot.copied,title=saved?(copied&&by!=='save'?'shots.copiedSaved':'shots.saved'):copied?'shots.copied':'shots.notCopied';
  const line=trouble?tr(trouble):saved?folderName(saved.path):tr(copied?(shot.edited?'shots.editedReady':'shots.ready'):'shots.saveInstead');
  const options={group:GROUP,/* said outright: main would look the id up by the English word, which others share */i18n:{id:title},detail:[...notes,notes.length&&copied&&!trouble?'':line].filter(Boolean).join(' ').slice(0,200),
   action:{label:tr('shots.edit'),command:{type:'shot.act',id:shot.id,command:'edit'}},
   action2:saved?{label:tr('dl.showInFolder'),command:{type:'download.act',id:saved.id,command:'show'}}:{label:tr('shots.save'),command:{type:'shot.act',id:shot.id,command:'save'}}};
  const picture=thumbnailOf(shot.preview);if(picture)options.image=picture;
  const speak=saved?.owner&&typeof saved.owner.toast==='function'?saved.owner.toast:toast;
  said={title,speak,at:now()};try{speak(tr(title),options);}catch(error){debug('toast',error);}
 }

 /** A screenshot was taken. `image` holds the whole picture when `whole`, else its top part (enough for the small picture). */
 async function take({tab,wc,notes=[],png,image,whole,width,height,dense=1,copied:onCopied=()=>{}}){
  const copied=await copy(png,whole?image:null,width*height);onCopied();   // the next screenshot may start: what follows can wait for a person
  const shot=keep({id:newId(),png,preview:image,width,height,dense,tab,wc,copied,saved:null}),{after:then,folder,missing}=choice();
  let trouble='';
  if(then==='ask'||(then==='folder'&&folder&&!isPrivate(tab))){
   try{await write(shot,then==='folder'?folder:'');}catch(error){debug('save',error);trouble='screenshot.saveFailed';}
  }else if(then==='folder'&&missing&&!isPrivate(tab))trouble='shots.folderGone';
  keep(shot);say(shot,{trouble,notes});   // (another picture may have been taken while the dialog was open: the notice's buttons mean the one it shows)
  return {ok:true,id:shot.saved?.id||shot.id,...(shot.saved?{path:shot.saved.path}:{}),width,height,copied,notes};
 }

 /** The notice's buttons. */
 async function act(id,command){
  const shot=kept&&kept.id===id?kept:null;if(!shot)return false;
  if(command==='near'){try{editor()?.prepare(shot);}catch(error){debug('prepare',error);}return true;}   // the pointer or the keyboard is on the notice
  if(command==='edit'){keep(shot);return edit(shot);}
  if(command==='save'){await saveShot(shot);return true;}
  return false;
 }
 async function saveShot(shot){
  if(shot.saving)return null;shot.saving=true;let saved=null;   // a second press while its dialog is open
  try{const {after:then,folder}=choice();saved=await write(shot,then==='ask'?'':folder);}
  catch(error){debug('save',error);keep(shot);say(shot,{trouble:'screenshot.saveFailed'});return null;}finally{shot.saving=false;}
  keep(shot);say(shot,{by:saved?'save':''});return saved;   // Cancel: the notice comes back as it was
 }

 // ---- the editor ----
 async function edit(shot){
  const opener=editor(),round=drops;if(!opener)return false;let written=null;   // the edited picture the person saved from the editor last
  return opener.open(shot,{
   /** Done: the picture as it is now goes to the clipboard; the notice shows it. */
   done:async(edited)=>{const next=edited?{...shot,...edited,edited:true,id:newId(),saved:null}:shot;next.copied=await copy(next.png,null,next.width*next.height);if(round!==drops&&next.copied)plain('shots.editedReady');/* the pictures were dropped while it was open: copied, and not kept */else{keep(next);say(next);}return next.copied;},
   /** Save: written where Save goes; the editor stays. */
   save:async(edited)=>{const next=edited?{...shot,...edited,edited:true,copied:false,id:newId(),saved:null}:shot;const {after:then,folder}=choice();const saved=await write(next,then==='ask'?'':folder);if(saved)written=next;return saved?folderName(saved.path):null;},
   copyText:async text=>{await clipboard.writeText(String(text));},
   /** Closed with nothing left to keep: the notice comes back, for the picture to go into (the one saved from the editor, when there is one). `lost`: the editor's page went, with something drawn. */
   back:({lost=false}={})=>{if(round!==drops)return;const last=lost?shot:written||shot;keep(last);say(last,{trouble:lost?'shots.editsLost':''});},
  });
 }
 /** The picture kept for the notice goes (what is copied or saved stays). A notice that is still on screen loses its small picture and the buttons that need it. */
 function forgetPictures(){
  drops++;const had=kept;keep(null);if(!had||!said||now()-said.at>NOTICE_MS)return;
  plain(said.title);
 }
 /** A notice without a picture (it draws one line then), and without the buttons that need one. */
 function plain(title){try{(said?.speak||toast)(tr(title),{group:GROUP,i18n:{id:title}});}catch(error){debug('toast',error);}}
 return {take,act,forgetPictures,kept:()=>kept};
}
module.exports={createShotAfter,DECODE_MAX_PIXELS,KEEP_MS,GROUP};
