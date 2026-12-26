'use strict';
// Cold-start timing. cpu[name] is the main process's own CPU time (ms, user+system) at each mark: unlike the wall-clock marks it hardly changes when the machine is busy. Marks are milliseconds since the process started (Node's performance.now() counts from there), so
// "window-show" is the time from launch to the first window being shown. Cheap enough to leave on; nothing is written unless asked:
//   ACIRA_STARTUP_TRACE=<file>    write the marks as JSON when the window has been shown
//   ACIRA_STARTUP_PROFILE=<file>  also write a main-thread CPU profile of everything up to that point (open it in DevTools)
const {performance}=require('node:perf_hooks');
const marks={},cpu={};
// shown: settles when the first window is on screen (done() below). The update check waits for it (browser-services/app-updater.cjs): it starts the moment the person sees Acira, never during the start-up before that.
let shownResolve=null;const shown=new Promise(resolve=>{shownResolve=resolve;});
let session=null;
if(process.env.ACIRA_STARTUP_PROFILE){
  try{const inspector=require('node:inspector');session=new inspector.Session();session.connect();session.post('Profiler.enable');session.post('Profiler.setSamplingInterval',{interval:250});session.post('Profiler.start');}catch{session=null;}
}
// ACIRA_STARTUP_REQUIRES=<file>: time every require() (inclusive, with nesting) so slow modules show up by name.
const requireTimes=[];
if(process.env.ACIRA_STARTUP_REQUIRES){
  try{const Module=require('node:module'),original=Module._load,basename=require('node:path').basename;let depth=0;Module._load=function(request,parent,isMain){const begin=performance.now();depth++;try{return original.apply(this,arguments);}finally{depth--;requireTimes.push({request,depth,ms:Math.round((performance.now()-begin)*10)/10,from:parent&&parent.filename?basename(parent.filename):''});}};}catch{}
}
// 14.9 (a tester: "after every launch have to wait few seconds for Acira to load pages"): what comes after the window is shown (the sessions, the extensions,
// the first page's load, commit and finish) was never written, and a hidden run (ACIRA_BROWSER_TEST_HIDDEN) never shows the window at all. With the trace
// asked for, every mark after the window is shown, and every mark of a hidden run, writes the file again.
let shownCalled=false;
// What held web requests in the first minute (desktop/request-pipeline.cjs recordWaits): per participant, how many requests waited, for how long in all and at most.
const waits={};
function write(){const file=process.env.ACIRA_STARTUP_TRACE;if(file){try{require('node:fs').writeFileSync(file,JSON.stringify({timeOrigin:performance.timeOrigin,epoch:Date.now(),marks,cpu,waits},null,1));}catch{}}}
let waitsWritten=0;
function held({label,resourceType,ms}){if(performance.now()>60000||!Number.isFinite(ms))return;const key=String(label).slice(0,40)||'?',entry=waits[key]||(waits[key]={count:0,totalMs:0,maxMs:0,over500:0,types:{}});entry.count++;entry.totalMs+=ms;entry.maxMs=Math.max(entry.maxMs,ms);if(ms>=500)entry.over500++;entry.types[resourceType]=(entry.types[resourceType]||0)+1;const now=Date.now();if(now-waitsWritten>500&&(shownCalled||process.env.ACIRA_BROWSER_TEST_HIDDEN==='1')){waitsWritten=now;write();}}
function mark(name){
  if(name in marks)return;
  marks[name]=Math.round(performance.now()*10)/10;
  const used=process.cpuUsage();cpu[name]=Math.round((used.user+used.system)/100)/10;
  if(process.env.ACIRA_STARTUP_TRACE&&(shownCalled||process.env.ACIRA_BROWSER_TEST_HIDDEN==='1'))write();
}
/** Call once the first window is on screen. */
function done(){
  shownResolve?.();shownCalled=true;
  write();
  if(process.env.ACIRA_STARTUP_REQUIRES){try{require('node:fs').writeFileSync(process.env.ACIRA_STARTUP_REQUIRES,JSON.stringify(requireTimes));}catch{}}
  if(session){const profileFile=process.env.ACIRA_STARTUP_PROFILE,active=session;session=null;active.post('Profiler.stop',(error,result)=>{try{if(!error&&profileFile)require('node:fs').writeFileSync(profileFile,JSON.stringify(result.profile));}catch{}try{active.disconnect();}catch{}});}
}
module.exports={mark,done,held,marks,cpu,waits,shown};
