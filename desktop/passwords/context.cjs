'use strict';
// Trusted chrome request context only. Neither active-window fallback nor a
// renderer-supplied profile can retarget a request across an authentication wait.
const generations=new WeakMap();
function generationOf(contents){
 let state=generations.get(contents);if(state)return state;
 state={value:0};generations.set(contents,state);
 const retire=()=>state.value++;
 contents.on('did-start-loading',retire);contents.on('render-process-gone',retire);contents.on('destroyed',retire);
 return state;
}
function createPasswordContext(event,selected,readCurrent){
 const sender=event.sender,frame=event.senderFrame,tracker=generationOf(sender),generation=tracker.value;
 return {...selected,current(){
  try{const current=readCurrent();return tracker.value===generation&&!sender.isDestroyed()&&!selected.window.isDestroyed()
   &&current.trusted===true&&current.active===true&&current.sender===sender&&current.window===selected.window
   &&current.profileId===selected.profileId&&current.privateMode===selected.privateMode&&event.senderFrame===frame&&sender.mainFrame===frame;}
  catch{return false;}
 }};
}
module.exports={createPasswordContext};
