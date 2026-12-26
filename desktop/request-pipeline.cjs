'use strict';
const NETWORK_STATE=Symbol.for('acira.native.request-network-state-v1');
// Observers (P5, ext-api/web-request.cjs: chrome.webRequest for extensions). Electron gives a session ONE listener per webRequest event and
// this pipeline owns it, so an extension's chrome.webRequest listener can only hear requests through here. An observer is registered on the
// session (observeRequests below, any time, before or after the pipeline exists) with the phases it wants; the pipeline calls it with each
// event's Electron details (and, for the three events Acira decides, Acira's own result so far). While no observer wants a phase nothing
// extra runs: the always-hooked phases test one boolean, and onSendHeaders / onResponseStarted / onBeforeRedirect (and onCompleted /
// onErrorOccurred without lifetime tracking) get an Electron listener only while an observer wants them. Observers never change requests.
const OBSERVERS=Symbol.for('acira.request-observers-v1');
const PHASES=['before','sendHeaders','sent','headers','responseStarted','redirect','completed','error'];
const DOCUMENT_TYPES=Object.freeze(['mainFrame','subFrame']);
const LAZY={sent:'onSendHeaders',responseStarted:'onResponseStarted',redirect:'onBeforeRedirect',completed:'onCompleted',error:'onErrorOccurred'};
// 13.8 exit-cleanup diagnostics. The lifetime count is a Set of ids added at onBeforeRequest and removed at onCompleted / onErrorOccurred. When the packaged exit-cleanup check
// read {"contents":[],"requests":[true],"workers":0}, nothing said WHICH request was still counted. Each counted request now has a record (host only, type, method, the web
// contents it belongs to or none, age, last phase), so a failed cleanup, its shutdown record and the check's poll can name it. Electron's proxying factory
// (shell/browser/net/proxying_url_loader_factory.cc) reports an end for every request it removes, so nothing is dropped from the count: a request that is open is open.
const ownerAliveDefault=id=>{try{const found=require('electron').webContents?.fromId(id);return found?!found.isDestroyed():false;}catch{return true;}};
const hostOf=require('./request-memo.cjs').hostnameOf;   // 14.5 battery: the request's host without parsing its whole address again (request-memo.cjs)
const observerRegistry=session=>{if(!session[OBSERVERS])Object.defineProperty(session,OBSERVERS,{value:{list:[],pipelines:new Set()},configurable:true});return session[OBSERVERS];};
/** observer: {phases: iterable of PHASES, notify(phase, details, result)}. Returns {update(phases), dispose()}. */
function observeRequests(session,observer){
 const registry=observerRegistry(session),entry={phases:new Set(observer.phases||[]),notify:observer.notify};registry.list.push(entry);
 const sync=()=>{for(const pipeline of registry.pipelines)pipeline.rewatch();};sync();
 return {update(phases){entry.phases=new Set(phases||[]);sync();},dispose(){const at=registry.list.indexOf(entry);if(at>=0)registry.list.splice(at,1);sync();}};
}
/** What each participant of one request is handed: the details plus the headers the earlier ones set. Electron's `details.frame` is a getter
 * that, read once the frame has navigated or gone, answers null and logs "Frame property was accessed after it navigated or was destroyed".
 * Spreading the details for every participant read it every time, also after an asynchronous one (CNAME uncloaking), when the frame was often
 * gone. Now it is read only when a participant asks for it, and at most once per request. */
function requestView(details){
 const headers=result=>({...(result.responseHeaders?{responseHeaders:result.responseHeaders}:{}),...(result.requestHeaders?{requestHeaders:result.requestHeaders}:{})});
 // 14.5 (battery, content blocking's per-request churn): every participant of a request used to be handed a NEW copy of the details (about 15 keys, plus a getter for the
 // frame): eight copies per request, all identical until a participant adds headers. The view is now built again only when the headers it carries changed (by reference), so
 // the participants of one request share one; none of them writes to it (they return patches), and what each one sees is unchanged.
 let lastRequestHeaders,lastResponseHeaders,last=null;
 const cached=(result,build)=>{if(last&&result.requestHeaders===lastRequestHeaders&&result.responseHeaders===lastResponseHeaders)return last;lastRequestHeaders=result.requestHeaders;lastResponseHeaders=result.responseHeaders;return last=build(result);};
 if(!details||typeof details!=='object'||!('frame' in details))return result=>cached(result,r=>({...details,...headers(r)}));
 const rest={};for(const key of Object.keys(details))if(key!=='frame')rest[key]=details[key];
 let read=false,frame=null;const get=()=>{if(!read){read=true;frame=details.frame;}return frame;};
 return result=>cached(result,r=>Object.defineProperty({...rest,...headers(r)},'frame',{get,enumerable:true,configurable:true}));
}
const EMPTY=Object.freeze({});
/** True when the patch has an own enumerable key (no array is made to find out). */
const hasKeys=patch=>{for(const key in patch)if(Object.prototype.hasOwnProperty.call(patch,key))return true;return false;};
/** One owner for each Electron webRequest event; participants return patches, never replace listeners. */
class RequestPipeline{
 constructor(session,{ownerAlive=ownerAliveDefault,now=Date.now}={}){
  const supportsLifetime=typeof session.webRequest.onCompleted==='function'&&typeof session.webRequest.onErrorOccurred==='function';this.session=session;if(!session[NETWORK_STATE])Object.defineProperty(session,NETWORK_STATE,{value:{version:1,holds:new Set(),retired:false,reason:null,active:new Set(),tracking:supportsLifetime}});this.networkState=session[NETWORK_STATE];if(this.networkState.version!==1||typeof this.networkState.holds?.add!=='function'||typeof this.networkState.retired!=='boolean')throw new Error('Native request seal state is invalid.');if(!this.networkState.active){this.networkState.active=new Set();this.networkState.tracking=false;}if(!(this.networkState.requests instanceof Map))this.networkState.requests=new Map();if(!supportsLifetime)this.networkState.tracking=false;this.requests=this.networkState.requests;this.ownerAlive=ownerAlive;this.now=now;
  this.before=[];this.headers=[];this.sending=[];this.active=this.networkState.active;Object.defineProperty(this,'tracking',{get:()=>this.networkState.tracking,set:value=>{this.networkState.tracking=value;}});
  this.observers=observerRegistry(session);this.watching=Object.fromEntries(PHASES.map(phase=>[phase,false]));this.hooked=new Set();
  session.webRequest.onBeforeRequest({urls:['<all_urls>']},(details,callback)=>{this.syncHeaders();if(this.tracking&&/^(?:https?|wss?):/i.test(details.url)){if(!Number.isSafeInteger(details.id)||this.active.size>=100000){this.tracking=false;this.active.clear();this.requests.clear();}else{this.active.add(details.id);this.track(details);}}this.run(this.before,details,this.watching.before?this.tap('before',details,callback):callback);});
  // Beta 14 speed pass 2: the response-headers hop is asked only for the requests a participant can change (syncHeaders below).
  this.headerScopes=new Map();this.headersMode=null;this.headersListener=(details,callback)=>{this.phase(details.id,'headers');this.run(this.headers,details,this.watching.headers?this.tap('headers',details,callback):callback);};this.syncHeaders();
  if(typeof session.webRequest.onBeforeSendHeaders==='function')session.webRequest.onBeforeSendHeaders({urls:['<all_urls>']},(details,callback)=>{this.phase(details.id,'sendHeaders');this.run(this.sending,details,this.watching.sendHeaders?this.tap('sendHeaders',details,callback):callback);});
  if(this.tracking){this.hook('completed');this.hook('error');}
  this.observers.pipelines.add(this);this.rewatch();
 }
 /** Which phases observers want now; Electron listeners for lazily hooked phases follow (lifetime tracking keeps onCompleted / onErrorOccurred). */
 rewatch(){for(const phase of PHASES)this.watching[phase]=this.observers.list.some(entry=>entry.phases.has(phase));if(this.headerScopes)this.syncHeaders();for(const phase of Object.keys(LAZY)){const keep=this.watching[phase]||(this.tracking&&(phase==='completed'||phase==='error'));if(keep)this.hook(phase);else this.unhook(phase);}}
 hook(phase){const name=LAZY[phase];if(this.hooked.has(phase)||typeof this.session.webRequest[name]!=='function')return;this.hooked.add(phase);const watching=this.watching,active=this.active,requests=this.requests;
  // Lifetime hooks stay as cheap as before P5 while nobody watches: one Set delete and one boolean.
  const listener=phase==='completed'?details=>{active.delete(details.id);requests.delete(details.id);if(watching.completed)this.notify('completed',details);}:phase==='error'?details=>{active.delete(details.id);requests.delete(details.id);if(watching.error)this.notify('error',details);}:details=>{if(watching[phase])this.notify(phase,details);};
  this.session.webRequest[name]({urls:['<all_urls>']},listener);}
 unhook(phase){if(!this.hooked.has(phase))return;this.hooked.delete(phase);try{this.session.webRequest[LAZY[phase]](null);}catch{}}
 notify(phase,details,result){for(const entry of this.observers.list)if(entry.phases.has(phase))try{entry.notify(phase,details,result);}catch(error){console.error('Request observer failed',error?.message);}}
 /** The callback Acira's chain finishes with, telling observers its result first (observers only watch; the request is never held). */
 tap(phase,details,callback){return result=>{this.notify(phase,details,result||{});callback(result);};}
 useBefore(handler){this.before.push(handler);return()=>{this.before=this.before.filter(h=>h!==handler);};}
 /** Response headers: handlers may return {cancel:true} or {responseHeaders}. `scope` says which requests the handler can change: 'all' (the default),
  * 'documents' (main frames and frames only), or a function answering 'all' / 'documents' / 'none' at that moment (checked before every request). */
 useHeaders(handler,{scope='all'}={}){this.headers.push(handler);this.headerScopes.set(handler,scope);this.syncHeaders();return()=>{this.headers=this.headers.filter(h=>h!==handler);this.headerScopes.delete(handler);this.syncHeaders();};}
 /** Beta 14 speed pass 2: Electron's onHeadersReceived listener is registered for documents only (WebRequestFilter types) while every participant
  * that would act on a request's response headers acts on documents only: the engine's CSP filters, script rules, the colour-scheme hint, the
  * passkey policy. Then a picture, script or style no longer waits a third time on the main thread. Every request goes back to the hop the moment
  * anything could act on it: a participant without a scope (the default), an extension's rules (the DNR participant's scope), an observer that
  * watches response headers (an extension's chrome.webRequest), or a held or sealed network (whose requests are cancelled at every hop). */
 headersNeedAll(){if(this.watching.headers||this.networkStatus().blocked)return true;for(const handler of this.headers){let scope=this.headerScopes.get(handler)??'all';if(typeof scope==='function'){try{scope=scope();}catch{scope='all';}}if(scope!=='documents'&&scope!=='none')return true;}return false;}
 syncHeaders(){const mode=this.headersNeedAll()?'all':'documents';if(mode===this.headersMode)return;this.headersMode=mode;this.session.webRequest.onHeadersReceived(mode==='all'?{urls:['<all_urls>']}:{urls:['<all_urls>'],types:[...DOCUMENT_TYPES]},this.headersListener);}
 /** Outgoing request headers: handlers may return {cancel:true} or {requestHeaders}. */
 useSendHeaders(handler){this.sending.push(handler);return()=>{this.sending=this.sending.filter(h=>h!==handler);};}
 /** Native lifetime events, including page-less requests. Unknown never means idle. */
 hasActiveRequests(){return this.tracking?this.active.size>0:null;}
 /** One record for a request that has been counted (host only, never a path or query). */
 track(details){const at=this.now(),known=this.requests.get(details.id);if(known){known.phase='before';known.at=at;return;}const owner=Number.isSafeInteger(details.webContentsId)&&details.webContentsId>0?details.webContentsId:null;this.requests.set(details.id,{host:hostOf(details.url),resourceType:String(details.resourceType||'').slice(0,24),method:String(details.method||'').slice(0,12),webContentsId:owner,startedAt:at,phase:'before',at});}
 phase(id,name){const record=this.requests.get(id);if(record){record.phase=name;record.at=this.now();}}
 describe(record,now,alive){return {host:record.host,resourceType:record.resourceType,method:record.method,webContentsId:record.webContentsId===null?'none':record.webContentsId,webContentsExists:record.webContentsId===null?null:alive,ageMs:now-record.startedAt,phase:record.phase,phaseAgeMs:now-record.at};}
 /** For a failed cleanup or check: every request still counted, as the person-free facts above, and whether its web contents still exists (the cleanup's record and the rig's poll print this). */
 trackedRequests(){const now=this.now(),out=[];for(const record of this.requests.values()){let alive=true;if(record.webContentsId!==null)try{alive=this.ownerAlive(record.webContentsId)!==false;}catch{alive=true;}out.push(this.describe(record,now,alive));}return out;}
 holdNetwork(reason='native transition'){if(typeof reason!=='string'||reason.length>120||/[\u0000-\u001f]/.test(reason))throw new Error('Use a bounded native network-hold reason.');const token={reason};this.networkState.holds.add(token);this.syncHeaders();let released=false;return()=>{if(!released){released=true;this.networkState.holds.delete(token);this.syncHeaders();}};}
 sealNetwork(reason='retired native context'){if(typeof reason!=='string'||reason.length>120||/[\u0000-\u001f]/.test(reason))throw new Error('Use a bounded native retirement reason.');this.networkState.retired=true;this.networkState.reason=reason;this.syncHeaders();return this.networkStatus();}
 networkStatus(){return {blocked:this.networkState.retired||this.networkState.holds.size>0,retired:this.networkState.retired,temporaryHolds:this.networkState.holds.size};}
 /** A handler may return a promise (CNAME uncloaking waits for one DNS answer); the chain continues when it settles and a rejected promise cancels like a thrown error. Handlers that return plain patches never leave the synchronous path. */
 run(handlers,details,callback){let settled=false;const finish=result=>{if(!settled){settled=true;callback(result);}},fail=error=>{console.error('Request policy failed',error.message);finish({cancel:true});};try{if(this.networkStatus().blocked&&/^(?:https?|wss?):/i.test(details.url)){finish({cancel:true});return;}const view=requestView(details),step=(index,result)=>{for(let i=index;i<handlers.length;i++){const patch=handlers[i](view(result))||EMPTY;if(typeof patch.then==='function'){const waited=waitRecorder?{handler:handlers[i],began:Date.now()}:null;patch.then(value=>{if(waited)try{waitRecorder({label:waited.handler.label||waited.handler.name||'handler '+i,resourceType:details.resourceType,ms:Date.now()-waited.began});}catch{}const merged={...result,...(value||{})};if(merged.cancel||merged.redirectURL)finish(merged);else step(i+1,merged);}).catch(fail);return;}if(hasKeys(patch))result={...result,...patch};if(result.cancel||result.redirectURL)break;}finish(result);};step(0,{});}catch(error){fail(error);}}
}
/** The one RequestPipeline that owns this session's webRequest listeners (undefined before content-blocking attached it). The quarantine trial (agent/quarantine-trial.cjs) appends its participant here; nothing may call session.webRequest.on* itself. */
/** Start-up timing only (ACIRA_STARTUP_TRACE, desktop/startup-trace.cjs held()): how long each request waited on a participant that answers later. Off unless set. */
let waitRecorder=null;
function recordWaits(fn){waitRecorder=typeof fn==='function'?fn:null;}
function pipelineOf(session){const registry=session&&session[OBSERVERS];if(!registry)return undefined;for(const pipeline of registry.pipelines)return pipeline;return undefined;}
module.exports={RequestPipeline,observeRequests,pipelineOf,recordWaits,REQUEST_PHASES:PHASES};
