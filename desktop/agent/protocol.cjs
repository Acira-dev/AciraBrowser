'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// acira-agent:// protocol for the agent panel's own session.
//   acira-agent://panel/<path>                     -> desktop/agent/panel/** (the built React panel; a small fallback page when it is not built)
//   acira-agent://frames/<runId>/<seq>.jpg         -> <userData>/acira-agent/frames/<runId>/<seq>.jpg (flight-recorder frames, read only)
// Everything that is not exactly one of those shapes answers 404. No path is ever joined from untrusted text without the checks below.
const fs=require('node:fs'),path=require('node:path');

const SCHEME='acira-agent';
// img-src blob: the panel's ground is a picture the panel makes itself in memory (agent-panel ui/ground, 10 Dec); only the page can make one
const CSP="default-src 'self'; img-src 'self' data: blob: acira-agent:; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.txt':'text/plain; charset=utf-8','.map':'application/json; charset=utf-8'};
const SEGMENT=/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/; // no leading dot, no separators, no colon (drive letters, streams)
const RUN_ID=/^[A-Za-z0-9_-]{1,80}$/;
const FRAME_FILE=/^\d{1,9}\.jpg$/;

/** Parse an acira-agent:// URL into {kind:'panel'|'frames', segments:[...]} or null. Pure: no file system. */
function parse(rawUrl){
 const text=String(rawUrl);
 // The URL parser silently collapses dot segments (also encoded ones); refuse them outright instead of serving what they collapse to.
 if(/%(?:2f|5c|00|2e)/i.test(text)||/(?:^|[/\\])\.\.(?:[/\\?#]|$)/.test(text.replace(/^[a-z][a-z0-9+.-]*:\/\//i,'')))return null;
 let url;try{url=new URL(text);}catch{return null;}
 if(url.protocol!==SCHEME+':'||url.username||url.password||url.port||url.search&&url.search.length>256)return null;
 const host=url.hostname;if(host!=='panel'&&host!=='frames')return null;
 const raw=url.pathname;
 // The URL parser already collapses "." and ".." segments; refuse anything that still hides one (encoded separators, backslashes, NUL, double slashes).
 if(/%(?:2f|5c|00|2e)/i.test(raw)||/[\\\u0000]/.test(raw)||raw.includes('//'))return null;
 let decoded;try{decoded=decodeURIComponent(raw);}catch{return null;}
 if(/[\\\u0000-\u001f]/.test(decoded))return null;
 const segments=decoded.split('/').filter(Boolean);
 if(host==='panel'){
  if(!segments.length)return{kind:'panel',segments:['index.html']};
  if(segments.length>8||!segments.every(s=>SEGMENT.test(s)&&s!=='..'))return null;
  return{kind:'panel',segments};
 }
 if(segments.length!==2||!RUN_ID.test(segments[0])||!FRAME_FILE.test(segments[1]))return null;
 return{kind:'frames',segments};
}

/** Resolve a parsed request to an absolute file inside the right root, or null. Also refuses symlink escapes. */
function resolveFile(parsed,roots){
 if(!parsed)return null;
 let base;
 if(parsed.kind==='frames')base=roots.framesRoot;
 else{
  base=roots.panelRoot&&fs.existsSync(path.join(roots.panelRoot,'index.html'))?roots.panelRoot:roots.fallbackRoot;
 }
 if(!base)return null;
 const root=path.resolve(base),file=path.resolve(root,...parsed.segments);
 if(file!==root&&!file.startsWith(root+path.sep))return null;
 let real;try{real=fs.realpathSync(file);}catch{return null;}
 let realRoot;try{realRoot=fs.realpathSync(root);}catch{return null;}
 if(real!==realRoot&&!real.startsWith(realRoot+path.sep))return null;
 try{if(!fs.statSync(real).isFile())return null;}catch{return null;}
 return real;
}

function headersFor(file,kind){
 const type=TYPES[path.extname(file).toLowerCase()]||'application/octet-stream';
 const headers={'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':kind==='frames'?'private, max-age=300':'no-store','Content-Security-Policy':CSP,'Referrer-Policy':'no-referrer','Cross-Origin-Opener-Policy':'same-origin','Access-Control-Allow-Origin':'acira-agent://panel'};
 return headers;
}

/** protocol.handle handler. roots: {panelRoot, fallbackRoot, framesRoot} (framesRoot may be a function for a late-bound userData). */
function createHandler(options){
 const roots=()=>({panelRoot:options.panelRoot,fallbackRoot:options.fallbackRoot,framesRoot:typeof options.framesRoot==='function'?options.framesRoot():options.framesRoot});
 const notFound=()=>new Response('Not found',{status:404,headers:{'Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff','Content-Security-Policy':CSP}});
 return async function handle(request){
  try{
   if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method refused',{status:405,headers:{Allow:'GET, HEAD'}});
   const parsed=parse(request.url),file=resolveFile(parsed,roots());
   if(!file)return notFound();
   let bytes=await fs.promises.readFile(file);
   // RP-2: replay frames are encrypted at rest (frame-crypto.cjs); the picture is decrypted here, in memory, for the panel only. A PROTECTED frame
   // ("ACP1", replay/protected.ts) is answered only while it is the picture of an approval waiting for the person, and never cached.
   const sealed=parsed.kind==='frames'&&bytes.length>=4&&bytes.subarray(0,4).toString('latin1')==='ACP1';
   if(parsed.kind==='frames'){
    if(typeof options.decryptFrame==='function')bytes=options.decryptFrame(bytes,{runId:parsed.segments[0],seq:Number.parseInt(parsed.segments[1],10)});
    else if(sealed)return notFound();
   }
   const headers=headersFor(file,parsed.kind);
   if(sealed)headers['Cache-Control']='no-store';
   return new Response(request.method==='HEAD'?null:bytes,{status:200,headers});
  }catch{return notFound();}
 };
}

/** Register the handler on one session. Idempotent per session. */
function register(session,options){
 if(session.protocol.isProtocolHandled?.(SCHEME))return false;
 session.protocol.handle(SCHEME,createHandler(options));
 return true;
}

module.exports={SCHEME,CSP,parse,resolveFile,createHandler,register,headersFor};
