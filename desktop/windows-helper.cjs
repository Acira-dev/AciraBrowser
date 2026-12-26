'use strict';
// acira-verify.exe (packaging/installer/AciraVerify.cs): Acira's own small Windows program for what Electron has no API for: the Windows
// Hello and account password check, an executable's icon, a file's Authenticode signature (VPN apps, Acira's own updates). It is built and
// signed with the app and ships in its resources folder, so Acira never starts a script host on Windows (antivirus behaviour engines remove
// a browser that runs hidden scripts and then shows a Windows credential prompt). One job per run: the input goes on standard input, never
// on the command line or in the environment, and only plain lines come back. The window to put a prompt in front of travels as a number.
const {execFile}=require('node:child_process');
const path=require('node:path');
const HELPER='acira-verify.exe';

const electron=()=>{try{const value=require('electron');return value&&typeof value==='object'?value:null;}catch{return null;}};

/** Where the helper is: the packaged app's resources folder, or the build output in a development checkout. Never looked up on PATH. */
function helperPath({packaged,resourcesPath=process.resourcesPath,appPath}={}){
 const app=electron()?.app;
 if(packaged===undefined)packaged=app?.isPackaged===true;
 if(packaged)return resourcesPath?path.join(resourcesPath,HELPER):null;
 const root=appPath||(()=>{try{return app?.getAppPath?.();}catch{return null;}})();
 const inRoot=root?path.join(root,'packaging','installer',HELPER):null;
 // `electron desktop/main.cjs` (the e2e harness, a development run) has getAppPath() = desktop/, where the build output is not: it is next to it, in the checkout's packaging/installer.
 // Only for an app path Electron gave (never one a caller named) and never in a packaged app, which returned above: nothing is looked up outside the checkout this file is part of.
 if(!appPath&&inRoot){
  const beside=path.join(__dirname,'..','packaging','installer',HELPER);
  try{if(!require('node:fs').existsSync(inRoot)&&require('node:fs').existsSync(beside))return beside;}catch{}
 }
 return inRoot;
}

/** The Acira window a prompt belongs in front of when the caller has none: the focused one, else a visible one, else none. Acira's own
 * windows are BaseWindows (the browser window, its dialogs, the share card), which BrowserWindow's lists leave out; BaseWindow's include both. */
function activeWindow(){
 try{
  const windows=electron()?.BaseWindow;
  const focused=windows?.getFocusedWindow?.();
  if(focused&&!focused.isDestroyed())return focused;
  return windows?.getAllWindows?.().find(win=>!win.isDestroyed()&&win.isVisible())||null;
 }catch{return null;}
}
/** A window's HWND as a decimal number ("0" for none; the helper then uses the foreground window). Window handles carry 32 bits on every Windows. */
function windowHandle(win){
 try{
  if(!win||win.isDestroyed?.())return '0';
  const handle=win.getNativeWindowHandle();
  return handle.length>=4?String(handle.readUInt32LE(0)):'0';
 }catch{return '0';}
}

/** The helper's environment: Acira's own, without its ACIRA_ variables (the helper reads none; test and timing switches stay in Acira). */
const helperEnv=(env=process.env)=>Object.fromEntries(Object.entries(env).filter(([name])=>!/^ACIRA_/i.test(name)));
/**
 * Runs one helper job. Resolves {stdout} (trimmed), or {code:'timeout'} when it ran too long or wrote too much (it is stopped), or
 * {code:'failed'} when it could not start (missing, or blocked by an antivirus: the error comes from spawn itself). Never rejects.
 */
function runHelper(args,input,{exec=execFile,helper=helperPath(),timeoutMs=10000,maxBuffer=64*1024,env=helperEnv(),signal}={}){
 return new Promise(resolve=>{
  if(!helper)return resolve({code:'failed',stdout:''});
  // the DPAPI job opens data another browser sealed: whoever asks (dpapiUnprotect below or the import hub's own wrapper), it only runs while an Import the person pressed is live (authorizeImport)
  if(Array.isArray(args)&&args[0]==='dpapi'&&!anyLiveGrant())return resolve({code:'not_granted',stdout:''});
  if(signal?.aborted)return resolve({code:'cancelled',stdout:''});
  let child,result=null,closed=false,tracked=false;
  // An abort callback can precede ChildProcess.close. Retain this exact helper
  // until its pipes/process close; cancellation alone is not physical drain.
  const finish=()=>{if(result&&(!signal||!tracked||closed))resolve(result);};
  try{
   child=exec(helper,args,{windowsHide:true,timeout:timeoutMs,maxBuffer,env,encoding:'utf8',...(signal?{signal}:{})},(error,stdout)=>{
    if(signal?.aborted||error?.name==='AbortError')result={code:'cancelled',stdout:''};
    else if(error?.killed)result={code:'timeout',stdout:''};
    else if(error&&String(error.syscall||'').startsWith('spawn'))result={code:'failed',stdout:''};
    else if(error&&typeof error.code==='string')result={code:'timeout',stdout:''};
    else result={stdout:String(stdout||'').trim()};
    queueMicrotask(finish);
   });
  }catch{return resolve({code:signal?.aborted?'cancelled':'failed',stdout:''});}
  if(signal&&typeof child?.once==='function'){tracked=true;child.once('close',()=>{closed=true;finish();});}
  try{child?.stdin?.on?.('error',()=>{});child?.stdin?.end?.(String(input??''),'utf8');}catch{}
  finish();
 });
}

/**
 * electron-updater's check that a downloaded Windows update is signed by Acira (NsisUpdater.verifyUpdateCodeSignature; it is asked only once the
 * app is signed and its app-update.yml names a publisher). Its own check starts a command prompt and a script host; this one asks the helper, with the same
 * rule: a valid Authenticode signature whose signer is one of the publisher names (a plain name is the certificate's CN; a distinguished name
 * must match in every part it gives). null means signed by Acira; anything else is the reason, and the update is not installed.
 * A helper that cannot start (missing, or quarantined by an antivirus) skips the check, as electron-updater's own does when its script host
 * cannot run: the file is still the one the feed's SHA-512 names, and a copy without its helper must still be able to update to the build that
 * brings it back. A helper that runs and says invalid, or names someone else, or does not answer in time, is a "no".
 * `strict` (R101 S1, audit 113 S10: the Acira Agentic build, which has carried acira-verify.exe since its first release, so no older copy needs the bootstrap above): a helper that cannot start is a "no" too,
 * because this check is only asked once the build names a publisher, that is, a signature is expected and could not be looked at.
 */
function updateSignatureCheck({helper,exec,packaged,log=(...args)=>console.warn(...args),strict=false}={}){
 return async(publisherNames,file)=>{
  const {parseDn}=require('builder-util-runtime');
  const names=(Array.isArray(publisherNames)?publisherNames:[publisherNames]).map(String);
  const result=await runHelper(['signature'],file,{helper:helper??helperPath({packaged}),exec,timeoutMs:20000});
  if(result.code==='failed'){
   if(strict){try{log('[updates] Acira\'s signature helper could not start; this build expects a signed update, so the update is refused.');}catch{}return `publisherNames: ${names.join(' | ')}, signature: unchecked (the signature helper could not start)`;}
   try{log('[updates] Acira\'s signature helper could not start; the update is checked by its SHA-512 only.');}catch{}return null;
  }
  const [status='',,dn='']=String(result.stdout||'').split(/\r?\n/),subject=parseDn(dn);
  const matches=name=>{const wanted=parseDn(name);return wanted.size?[...wanted.keys()].every(key=>wanted.get(key)===subject.get(key)):Boolean(name)&&name===subject.get('CN');};
  if(!result.code&&status==='valid'&&names.some(matches))return null;
  return `publisherNames: ${names.join(' | ')}, signature: ${result.code||status||'none'}${subject.get('CN')?', signed by '+subject.get('CN'):''}`;
 };
}

// ---- DPAPI, for the browser-data import (desktop/import-hub/os-crypt.cjs) ----------------------------------------------------------------------------------------------------------
// Chrome-family browsers seal their stored sign-ins and cookies under a key that Windows DPAPI protects for THIS Windows user. Opening that key needs Windows' own call. It used to be done by a hidden
// script host with its safety checks switched off (the pattern antivirus engines delete browsers for); it is a job of Acira's own helper now. Narrow on purpose:
//   - UNPROTECT only, current-user scope only, base64 blobs on standard input, base64 plaintext (or "!") per line on standard output, nothing else (AciraVerify.cs).
//   - Only after the person pressed Import: authorizeImport() hands out a grant that the import handler asks for AFTER its click check; dpapiUnprotect refuses ('not_granted') without a live
//     grant, and the grant ends with the import (revoke) or after 20 minutes.
//   - The plaintext goes back to the caller and nowhere else: this module never logs, and an error never carries a blob or a value.
const GRANT_LIFETIME_MS=20*60*1000,MAX_BLOBS=60000,MAX_BLOB_BYTES=4*1024*1024,MAX_TOTAL_BYTES=48*1024*1024;
let currentGrant=null;
/** Call when the person has pressed Import (after the click check), before any browser data is read. Returns {id, revoke()}. A new grant replaces the old one (one import at a time). */
function authorizeImport({now=Date.now}={}){
 const id=require('node:crypto').randomUUID();
 currentGrant={id,until:now()+GRANT_LIFETIME_MS,now};
 return {id,revoke(){if(currentGrant&&currentGrant.id===id)currentGrant=null;}};
}
const anyLiveGrant=()=>Boolean(currentGrant&&currentGrant.now()<currentGrant.until);
const liveGrant=handle=>Boolean(handle&&anyLiveGrant()&&currentGrant.id===handle.id);
const dpapiError=(code,message)=>Object.assign(new Error(message),{code});
/**
 * DPAPI Unprotect (current user) of `blobs` (Buffer[]). Resolves (Buffer|null)[] in the same order and length: null where Windows refused the blob (not this user's, damaged, not DPAPI) or it was empty.
 * Rejects with .code 'not_granted' | 'too_many' | 'too_large' | 'timeout' | 'failed' | 'cancelled'; the message never contains a blob or a value. `options` are runHelper's (helper, exec, signal ...) for tests.
 */
async function dpapiUnprotect(blobs,{grant,...options}={}){
 if(!liveGrant(grant))throw dpapiError('not_granted','Opening the data of another browser needs the person to have pressed Import.');
 if(!Array.isArray(blobs))throw dpapiError('failed','A list of blobs is needed.');
 if(blobs.length>MAX_BLOBS)throw dpapiError('too_many','Too many values to open at once.');
 const lines=[],slots=[];let total=0;
 blobs.forEach((blob,index)=>{
  if(!Buffer.isBuffer(blob)||blob.length===0||blob.length>MAX_BLOB_BYTES)return; // stays null
  total+=blob.length;slots.push(index);
 });
 if(total>MAX_TOTAL_BYTES)throw dpapiError('too_large','Too much data to open at once.');
 const out=blobs.map(()=>null);
 if(!slots.length)return out;
 for(const index of slots)lines.push(blobs[index].toString('base64'));
 const input=lines.join('\n');
 const result=await runHelper(['dpapi'],input,{timeoutMs:120000,maxBuffer:input.length+(1<<20),...options});
 if(result.code)throw dpapiError(result.code==='cancelled'?'cancelled':result.code==='timeout'?'timeout':'failed','Windows could not open that data.');
 const answers=String(result.stdout||'').split(/\r?\n/);
 if(answers.length!==slots.length)throw dpapiError('failed','Windows could not open that data.');
 slots.forEach((index,order)=>{
  const line=(answers[order]||'').trim();
  if(!line||line==='!')return;
  try{const plain=Buffer.from(line,'base64');out[index]=plain.length?plain:null;}catch{/* stays null */}
 });
 return out;
}

module.exports={HELPER,helperPath,activeWindow,windowHandle,helperEnv,runHelper,updateSignatureCheck,authorizeImport,dpapiUnprotect};
