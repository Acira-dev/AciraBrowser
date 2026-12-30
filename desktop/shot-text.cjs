'use strict';
// 15.1: the text in a screenshot, for the editor's Copy text. Read on this computer only, by what the system brings:
//  - macOS: Apple's Vision (desktop/native/mac-text.mm) in a process of its own
//  - Windows: the system's own reader through Chromium's TextDetector, inside the editor's page (shot-editor.js; `where()` says 'page')
//  - Linux: tesseract, when the person has it (/usr/bin/tesseract); nothing is brought along
// Where none of them is there, `where()` is '' and the editor has no such button.
// The first time on a Mac the system prepares the exact reader for about a minute. That begins when the editor opens (`warm`, with a tiny picture of a word), once while Acira runs; a reading that is asked for
// meanwhile gives its quick lines at once and waits with the exact ones until the reader is ready, instead of having it prepared twice.
const path=require('node:path'),fs=require('node:fs');
const WORKER=path.join(__dirname,'shot-text-worker.cjs'),ADDON=path.join(__dirname,'native','build','mac-material.node'),TESSERACT='/usr/bin/tesseract';
const LIMIT_MS=180_000,QUICK_MS=900,MAX_LINES=5000,MAX_TEXT=2000;
const WORD='iVBORw0KGgoAAAANSUhEUgAAAMgAAAA8BAMAAADRdeiiAAAAGFBMVEX////39/fe3t60tLRpaWk6OjoTExMAAABKXFISAAACL0lEQVR42u2WMW/bMBCFacvOrLhpujpAWq124VSr2gxclbSQVtetwTmSqPv7vTvSlmMqAZmpQPgGwaBofjy+u6OEiIqKior6f1W3L76ST/RMgLUMWHMGnTekfivkAvrUEzKFJ7OtYEgOsPKc+tlA5n2wBVJD6TVxsVEWokMZE9hB45cQeEQMuQiGJFDU1vnbqr+3ntRNUm2F2FT9r6UD+dSFQuawkmZnicJVHg4QCVvxkfz94xiftaGQTIvMJIqkJbWFdICQmrNodQ7JgyGyw2AKPje9XkhckiHQrXGku1ncnaSFhcjmTu2/h/iuGsz7LZ/bAz1KCymoHgoz4RyiMb5+FeJ7if9tuV6WtMzWQDQXHR1j7UDMKbZBvpMDvD9hljSeDJnrQBTcX96GVHwGKQWRnqzLkPZYgeBAYMeBlyG+Y+JTOKp1IJNNhefiQGxfbbwhyjS7chTyjQxW45CJvym2a9Oujjs7Qujlfl2PQ167EZzLxKgbi+QL/F2PGR8KuTb1LPsxSN6Pp7A9aG9Ibi6sHFmcAkI1A4RHJi94MvU33ubtNdY285JDMR4hiZNdXFq2TfjosJ0Z/GYQPwaITinDziEz6j8cvK/vpU2ylj4obj7UWMeDJ/ATa1G1l88hU+i/YsXr1Nv3wrqobUvqToyf84AcQjk0SE7Inf9HhG1AEn9c0V+LE8iUsEXmQPh200vxJm3U/sezgasKBxL1eD4R72mqoKioqKioqKj3p39x7drlQOTqSwAAAABJRU5ErkJggg==';

const number=value=>Number.isFinite(value)?Math.max(0,Math.min(1,value)):0;
/** Lines as the page may have them: a text and a box in parts of the picture. */
function clean(lines){
 if(!Array.isArray(lines))return null;
 return lines.slice(0,MAX_LINES).map(line=>({text:String(line?.text??'').slice(0,MAX_TEXT).trim(),x:number(line?.x),y:number(line?.y),width:number(line?.width),height:number(line?.height)})).filter(line=>line.text&&line.width>0&&line.height>0);
}
/** tesseract's table (one word a row: level page block par line word left top width height conf text) as lines. */
function linesOf(table,width,height){
 const rows=new Map();
 for(const row of String(table).split('\n').slice(1)){
  const cells=row.split('\t');if(cells.length<12||cells[0]!=='5')continue;const text=cells.slice(11).join('\t').trim();if(!text||Number(cells[10])<30)continue;
  const key=cells.slice(1,5).join('.'),[x,y,w,h]=cells.slice(6,10).map(Number),line=rows.get(key);
  if(!line)rows.set(key,{text,x,y,r:x+w,b:y+h});else{line.text+=' '+text;line.x=Math.min(line.x,x);line.y=Math.min(line.y,y);line.r=Math.max(line.r,x+w);line.b=Math.max(line.b,y+h);}
 }
 return [...rows.values()].map(line=>({text:line.text,x:line.x/width,y:line.y/height,width:(line.r-line.x)/width,height:(line.b-line.y)/height}));
}

const WARM=Symbol('warm');
function createShotText({platform=process.platform,utilityProcess,execFile=(...args)=>require('node:child_process').execFile(...args),exists=file=>{try{fs.accessSync(file,fs.constants.R_OK);return true;}catch{return false;}},limit=LIMIT_MS}={}){
 let place=null,warming=null;const running=new Map();   // what a closed editor no longer waits for
 const where=()=>place??=platform==='darwin'?(exists(ADDON)?'main':''):platform==='win32'?'page':platform==='linux'&&exists(TESSERACT)?'main':'';
 /** Has the exact reader made ready; resolves when it is (or could not be), never throws. Nothing to do anywhere but on a Mac. */
 const warm=()=>warming||=platform==='darwin'&&where()?onMac(Buffer.from(WORD,'base64'),null,WARM).then(()=>{},()=>{warming=null;}):Promise.resolve();
 const onMac=(png,early,owner)=>new Promise((resolve,reject)=>{
  let child=null,done=false,soon=0;const stop=()=>finish(Object.assign(new Error('Not needed any more.'),{stopped:true}));running.set(stop,owner);
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(soon);running.delete(stop);try{child?.kill();}catch{}error?reject(error):resolve(value);};
  const timer=setTimeout(()=>finish(new Error('Reading the text took too long.')),limit);
  try{child=(utilityProcess||require('electron').utilityProcess).fork(WORKER,[],{serviceName:'Acira text reader',stdio:'ignore'});}catch(error){finish(error);return;}
  child.once('spawn',()=>{try{child.postMessage({addon:ADDON,png,wait:owner!==WARM});}catch(error){finish(error);}});
  child.on('message',message=>{if(message?.quick&&owner!==WARM)(warming||Promise.resolve()).then(()=>{if(!done)try{child.postMessage({go:true});}catch{}});if(!message?.quick)finish(null,message?.lines??null);else if(message.lines&&!done)soon=setTimeout(()=>early?.(clean(message.lines)),QUICK_MS);});child.once('exit',code=>finish(new Error('The text reader stopped ('+code+').')));
 });
 const onLinux=(png,width,height,owner)=>new Promise((resolve,reject)=>{
  const child=execFile(TESSERACT,['stdin','stdout','tsv'],{timeout:limit,maxBuffer:32*1024*1024,encoding:'utf8',windowsHide:true},(error,out)=>{running.delete(stop);if(error)reject(error);else resolve(linesOf(out,width,height));}),stop=()=>{running.delete(stop);reject(Object.assign(new Error('Not needed any more.'),{stopped:true}));try{child.kill();}catch{}};running.set(stop,owner);
  child.stdin.on('error',()=>{});child.stdin.end(png);
 });
 /** The lines in the picture, top to bottom as the system gives them; null when it could not be read. `early` gets a first, less exact set when the exact one takes its time (a Mac's first read). */
 async function read({png,width,height,owner},early){return clean(platform==='darwin'?await onMac(png,early,owner):platform==='linux'?await onLinux(png,width,height,owner):null);}
 return {where,warm,read,stop:owner=>{for(const [stop,of] of [...running])if(!owner||of===owner)stop();}};
}
let shared=null;
/** One for all of Acira's windows: the Mac's reader is made ready once, not once for each window. */
const sharedShotText=()=>shared||=createShotText();
module.exports={createShotText,sharedShotText,linesOf,clean,WORKER,ADDON,TESSERACT};
