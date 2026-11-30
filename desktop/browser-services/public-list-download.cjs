'use strict';
/**
 * Native transport in the caller's persistent proxy context; never sends site credentials or cookies.
 * With `etag` / `lastModified` from an earlier download of the same address it asks the server only for a newer copy: status 304 means nothing changed and nothing was sent.
 * Resolves {status, text, etag, lastModified}; text is '' for 304.
 *
 * 14.7: A DOWNLOAD UNDER WAY IS GIVEN UP ON, NOT CANCELLED. Acira turns on Chromium's PartitionConnectionsByNetworkIsolationKey (engine-features.cjs: a Tor
 * window's per-site circuits need it). With it, request.abort() on a request of the main process can crash Chromium's network service a moment later
 * (measured 29 Nov, also in plain Electron 45.2.1 with that one switch: 5 of 5 runs when eight list downloads were cancelled together, 1 of 5 for a single
 * one, 0 of 5 with none cancelled). On a slow line the filter lists passed the old 30 s limit together and were all cancelled about 50 s after every start,
 * in 14.6 too. So: the limit is now `timeoutMs` WITHOUT ANY DATA (a slow download that is still coming is left to finish, so it is not fetched twice at
 * once), at most `totalMs` in all; and giving up (that, an answer that is not 200, or the quit) only stops waiting: what still comes is read and thrown
 * away. Do not add a request.abort() here for a download under way. The two kept are guards against a hostile answer: too large, or a redirect elsewhere.
 */
const givenUp=new Set();   // requests no longer waited for, held until they end
function downloadListIfChanged(url,session,{etag,lastModified,maxBytes=12*1024*1024,timeoutMs=30000,totalMs=10*60*1000,work=require('./background-work.cjs').shared(),net=require('electron').net}={}){
 const start=new URL(url);if(start.protocol!=='https:'||start.username||start.password)throw new Error('Filter delivery requires an ordinary HTTPS endpoint.');
 /* 13.8 (background-work.cjs): Acira's own scheduled download starts nothing once the quit has begun, and the one under way is no longer waited for (it goes out on the background session of its own, background-network.cjs, which no profile's exit cleanup waits on). */
 if(!work.allowed())return Promise.reject(require('./background-work.cjs').closing());
 return new Promise((resolve,reject)=>{const request=net.request({url:start.href,session,redirect:'manual',credentials:'omit',useSessionCookies:false}),chunks=[],signal=work.signal();let size=0,hops=0,settled=false,quiet=null;
  const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(quiet);clearTimeout(whole);signal.removeEventListener('abort',stop);if(error){chunks.length=0;reject(error);}else resolve(value);};
  const giveUp=error=>{if(settled)return;givenUp.add(request);finish(error);};
  const over=()=>givenUp.delete(request);
  const stop=()=>giveUp(require('./background-work.cjs').closing());
  const late=()=>giveUp(new Error('Filter delivery timed out.'));
  /* a download's limits never keep the process alive */
  const heard=()=>{clearTimeout(quiet);quiet=setTimeout(late,timeoutMs);quiet.unref?.();};
  const whole=setTimeout(late,Math.max(timeoutMs,totalMs));whole.unref?.();heard();signal.addEventListener('abort',stop,{once:true});
  if(typeof etag==='string'&&etag)request.setHeader('If-None-Match',etag);
  if(typeof lastModified==='string'&&lastModified)request.setHeader('If-Modified-Since',lastModified);
  request.on('redirect',(_status,_method,value)=>{try{const target=new URL(value);if(++hops>3||target.origin!==start.origin||target.username||target.password)throw new Error('Unexpected filter delivery redirect.');request.followRedirect();}catch(error){over();finish(error);request.abort();}});
  request.on('response',response=>{const header=name=>{const value=response.headers[name];const text=Array.isArray(value)?value[0]:value;return typeof text==='string'&&text.length<=256?text:undefined;};
   response.on('error',error=>{over();finish(error);});response.on('end',over);
   if(settled){response.on('data',()=>{});return;}   // an answer that came after giving up
   heard();
   if(response.statusCode===304){finish(null,{status:304,text:'',etag:header('etag')||etag,lastModified:header('last-modified')||lastModified});response.on('data',()=>{});return;}
   if(response.statusCode!==200){giveUp(new Error('Filter source returned HTTP'+response.statusCode+'.'));response.on('data',()=>{});return;}
   const declared=Number(response.headers['content-length']?.[0]||0);if(declared>maxBytes){finish(new Error('Filter source exceeds the size limit.'));request.abort();return;}
   response.on('data',chunk=>{if(settled)return;heard();size+=chunk.length;if(size>maxBytes){finish(new Error('Filter source exceeds the size limit.'));request.abort();return;}chunks.push(chunk);});
   response.on('end',()=>finish(null,{status:200,text:Buffer.concat(chunks).toString('utf8'),etag:header('etag'),lastModified:header('last-modified')}));});
  request.on('error',error=>{over();finish(error);});request.end();
 });
}
/** The text of an address, whatever it says (used by the release scripts' counterpart and older callers). */
function downloadList(url,session,options){return downloadListIfChanged(url,session,{...options,etag:undefined,lastModified:undefined}).then(result=>result.text);}
module.exports={downloadList,downloadListIfChanged,givenUpCount:()=>givenUp.size};
