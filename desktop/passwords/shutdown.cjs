'use strict';
// The original verifier/native-use drain is separate from the website-store
// flush timeout. A timeout is not proof that an owned helper or use has closed.
//
// This is the first step of the will-quit chain (vault -> private clean-up -> profile clean-up -> website-session flush), and it was the one wait in it without a limit:
// a close or a drain that never came back (or one that failed) held the quit for good. With the agent on, before-quit and will-quit fired and quit never did; Acira
// stayed running with no window and a second start opened nothing (17 Dec). Every other step of the chain is bounded (5 s); this one is now too, on the same terms.
// When the wait runs out, or the close or the drain fails, the vault is locked (the saved items stay shut, whatever the unfinished job was) and the quit goes on the normal
// way, so the clean-on-exit, the private clean-up and an update install that come after this step still run. Never a forced exit.
function createVaultShutdown({closeAdmission,drain,sweep=()=>{},lock,shutdown,quit,onError=()=>{},onState=()=>{},active=()=>true,timeoutMs=5000,setTimer=setTimeout,clearTimer=clearTimeout}){
 if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('Use a bounded vault-shutdown wait.');
 if(typeof lock!=='function')throw Error('The vault step needs its lock: a wait that ends must leave the vault shut.');
 let pending=false,drained=false;
 const notify=state=>{try{onState(state);}catch{}};
 return event=>{
  if(drained||!active())return shutdown(event);// agent never on: quit goes the way it always did
  event.preventDefault();if(pending)return;pending=true;notify({phase:'waiting',completed:false});
  void(async()=>{
   let timer,outcome='complete',step='close',closeSettled=false,drainSettled=false,failedStep=null;
   // The close and the drain are asked together, the close first: its own first moves run before it returns (the vault is shut before the drain is asked), so the drain
   // still sees a closed vault. A close that never comes back, or throws, must not keep the drain from being asked, and one that fails must not cut the wait for the drain
   // short (an item use under way is what the drain waits for): both are waited for, under the one limit below.
   // The clipboard sweep (a copied password taken off the clipboard) is asked with them, whatever the close does: it used to run only inside the close, so a close that
   // failed before it, or hung in it, left the password on the clipboard after the quit. It is waited for under the same limit; its failure is not a failed verification.
   const ask=job=>{try{return Promise.resolve(job());}catch(error){return Promise.reject(error);}};
   const work=Promise.allSettled([
    ask(closeAdmission).then(()=>{closeSettled=true;},error=>{closeSettled=true;failedStep??='close';throw error;}),
    ask(drain).then(()=>{drainSettled=true;},error=>{drainSettled=true;failedStep??='drain';throw error;}),
    ask(sweep).then(()=>{},()=>{}),
   ]).then(results=>{if(results.some(item=>item.status==='rejected'))throw Error('failed');});
   work.catch(()=>{});// a failure that comes after the wait has run out is not an unhandled rejection
   try{
    const result=await Promise.race([work.then(()=>'done'),new Promise(resolve=>{timer=setTimer(()=>resolve('timeout'),timeoutMs);})]);
    if(result==='timeout'){outcome='timeout';step=!closeSettled?'close':!drainSettled?'drain':'clipboard';}
   }catch{outcome='failed';step=failedStep||'close';}
   finally{clearTimer(timer);}
   if(outcome!=='complete'){
    // Shut first, then go on: a lock that fails or never returns must not hold the quit either, so it is started and not waited for.
    try{void Promise.resolve(lock()).catch(()=>{});}catch{}
    try{onError('Saved-item verification did not finish; Acira is locking the vault and closing.');}catch{}// fixed text: never an error's own message
   }
   notify({phase:outcome,completed:outcome==='complete',...(outcome==='complete'?{}:{step})});
   drained=true;pending=false;quit();
  })();
 };
}
/**
 * The session-flush step of the same chain locks the vault and drains it once more before the website stores are flushed (main.cjs, beforeFlush). What it started was
 * ahead of the rest of that step (downloads kept for the restart, the update's quit check, the cookie flush): a lock or a drain that threw skipped all of them.
 * Nothing here throws. A drain the vault step already gave up on is not waited for a second time.
 */
function shutVaultForFlush({lock,drain,skipDrain=()=>false}){
 if(typeof lock!=='function')throw Error('The flush step needs the vault lock.');
 if(typeof drain!=='function')throw Error('The flush step needs the vault drain.');
 return(async()=>{
  try{await lock();}catch{}
  let skip=false;try{skip=skipDrain()===true;}catch{}
  if(skip)return;
  try{await drain();}catch{}
 })();
}
module.exports={createVaultShutdown,shutVaultForFlush};
