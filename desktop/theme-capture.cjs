'use strict';
// The Themes shop's Save picture (8 Dec, the shop audit: "after a Try, the details hold a real capture of your own window"). One request on the feedback channel
// ('feedback.theme-capture', main.cjs) that carries nothing but its type: main takes a picture of the interface's own contents (the window's frame, its sidebar and the
// shop page itself; never a website's view, never another window), one at a time and at most once a second, made no wider than MAX_WIDTH, and answers with the PNG's
// bytes. Nothing is written anywhere here: the interface frames the picture on the theme's plate and, only when the person presses Save picture, saves it through the
// Founding card's own path (feedback.card-share, action picture: main reads what the bytes are again and saves through the download engine).
// Parts that need no Electron, so it can be tested alone.
const MAX_WIDTH=2400,MIN_GAP_MS=1000,TIMEOUT_MS=3000,LIMIT=24*1024*1024;

function createThemeCapture({now=()=>Date.now(),timeoutMs=TIMEOUT_MS}={}){
 let busy=false,last=-Infinity;
 const refuse=reason=>({feedback:{ok:false,reason}});
 /** `contents`: the interface's own webContents (the trusted sender of the request), or null. */
 async function handle(request,contents){
  if(!request||typeof request!=='object'||Array.isArray(request)||request.type!=='feedback.theme-capture')throw new Error('Invalid capture request.');
  for(const key of Object.keys(request))if(key!=='type')throw new Error('Unexpected capture request field.');
  if(!contents||typeof contents.capturePage!=='function'||(typeof contents.isDestroyed==='function'&&contents.isDestroyed()))return refuse('unavailable');
  if(busy||now()-last<MIN_GAP_MS)return refuse('busy');
  busy=true;last=now();let timer;
  try{
   const image=await Promise.race([Promise.resolve().then(()=>contents.capturePage()),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('capture timed out')),timeoutMs);})]);
   if(!image||typeof image.isEmpty!=='function'||image.isEmpty())return refuse('failed');
   const {width}=image.getSize(),fitted=width>MAX_WIDTH?image.resize({width:MAX_WIDTH,quality:'good'}):image,png=fitted.toPNG();
   if(!png||!png.length)return refuse('failed');
   if(png.length>LIMIT)return refuse('too-large');
   return {feedback:{ok:true,data:new Uint8Array(png.buffer,png.byteOffset,png.byteLength)}};
  }catch{return refuse('failed');}
  finally{clearTimeout(timer);busy=false;}
 }
 return {handle};
}
module.exports={createThemeCapture,MAX_WIDTH,MIN_GAP_MS,LIMIT};
