'use strict';
// The OS gate in front of reveal, copy, export and delete-all, secured workspaces and saved Tor items. Windows Hello (UserConsentVerifier:
// fingerprint, face, PIN), held in front of the Acira window; when Hello isn't set up, the Windows account password prompt (CredUI)
// instead. Both run in acira-verify.exe (desktop/windows-helper.cjs), Acira's own signed helper: the message goes on its standard input,
// the window as a plain number, and a one-word answer comes back. Acira never sees the account password and starts no script host. A
// successful check unlocks the actions for a short window. If neither can run the answer is "no", never "allow".
// Closed at the quit (with the vault's admission, passwords/index.cjs closeSharedPasswords): no verification starts after that, one that is up is cancelled where the OS can take
// it down (the Windows helper and Linux's pkcheck end on the gate's signal; a macOS prompt cannot be taken down) and its answer is refused either way.
const {tr}=require('./text.cjs');
const {helperPath,activeWindow,windowHandle,helperEnv,runHelper}=require('../windows-helper.cjs');

const MESSAGES={
 tor:'Open your saved Tor items in Acira',
 secured:'Unlock your secured workspace in Acira',
 reveal:'Show a saved password in Acira',
 copy:'Copy a saved password from Acira',
 export:'Export your Acira passwords',
 delete:'Delete all your Acira passwords',
 edit:'Change a saved password in Acira',
 generic:'Open your Acira passwords',
 unlock:'Unlock your saved passwords and cards in Acira',
 'card-reveal':'Show a saved payment card in Acira',
 'card-edit':'Change your saved payment cards in Acira',
 'card-delete':'Delete a saved payment card in Acira',
 'vault-use':'Allow Acira to use one saved login or card',
 'vault-totp':'Allow Acira to type one 2FA code from a saved login',
 replay:'Show protected screenshots of an Acira task (sites such as your bank)',
 'replay-export':'Include protected screenshots in an Acira evidence file',
};
/** Hello answers that mean "Hello can't be used here": the account password prompt is offered instead. "error" too (Hello itself failed), and
 * no answer at all from a helper that did run (it ended without writing one, as a crash inside Windows' own code does). */
const HELLO_FALLBACK=new Set(['result:DeviceNotPresent','result:NotConfiguredForUser','result:DisabledByPolicy','error','']);

/**
 * One check in the helper (`hello` or `password`). A prompt is modal to the Acira window it is parented to; if the helper is stopped
 * while its prompt is up (a timeout), Windows could leave that window disabled, so it is enabled again when it was enabled before.
 */
async function runCheck(command,message,{win,exec,helper,timeoutMs,env,signal}){
 let enabled=false;try{enabled=Boolean(win&&!win.isDestroyed()&&win.isEnabled());}catch{}
 try{return await runHelper([command,windowHandle(win)],message,{exec,helper,timeoutMs,env,signal});}
 finally{try{if(enabled&&!win.isDestroyed()&&!win.isEnabled())win.setEnabled(true);}catch{}}
}

const NOT={
 // D150 (14.3): the helper could not start (acira-verify.exe is gone or blocked: an antivirus quarantined it on a member's PC); "Couldn't verify it's you" sent him round in circles
 get helperMissing(){return {ok:false,code:'failed',reason:'helper-missing',message:tr('pw.gate.helperMissing','Acira can’t verify you because an antivirus may have removed or blocked a part of Acira. Restoring it or reinstalling Acira fixes this.')};},
 get cancelled(){return {ok:false,code:'cancelled',message:tr('pw.gate.cancelled','Canceled.')};},
 get failed(){return {ok:false,code:'failed',message:tr('pw.gate.failed','Couldn’t verify it’s you. Try again.')};},
 get unavailable(){return {ok:false,code:'unavailable',message:tr('pw.gate.unavailable','Acira can’t verify you on this PC. Set up Windows Hello or a Windows password and try again.')};},
 get timeout(){return {ok:false,code:'timeout',message:tr('pw.gate.timeout','That took too long. Try again.')};},
 get busy(){return {ok:false,code:'busy',message:tr('pw.gate.busy','Another verification is in progress. Try again after it closes.')};},
 get closed(){return {ok:false,code:'closed',message:tr('pw.vault.closing','The vault is closing.')};},
};

/**
 * The test switches (ACIRA_PASSWORDS_TEST_GATE, ACIRA_PASSWORDS_TEST_FILES) exist only for development runs inside an isolated test
 * profile. They are off unless the caller says `packaged: false` (main passes `app.isPackaged`) AND ACIRA_BROWSER_TEST_DATA is set, so
 * an installed app ignores them whatever the environment says, and a caller that forgets the flag fails closed.
 */
function testSwitchesAllowed({env=process.env,packaged}={}){return packaged===false&&Boolean(env.ACIRA_BROWSER_TEST_DATA);}

/**
 * Real verifier. Test switch ACIRA_PASSWORDS_TEST_GATE=allow|deny only works in an unpackaged run inside an isolated test profile.
 * The prompt goes in front of the window that asked (`window`), else the focused Acira window.
 */
function windowsVerifier({exec,env=process.env,platform=process.platform,timeoutMs=90000,packaged,helper,window:parentWindow=activeWindow}={}){
 return async function verify(reason='generic',{window:asked,signal,detail}={}){
  if(signal?.aborted)return NOT.cancelled;
  const testing=env.ACIRA_PASSWORDS_TEST_GATE&&testSwitchesAllowed({env,packaged});
  if(testing)return env.ACIRA_PASSWORDS_TEST_GATE==='allow'?{ok:true,method:'test'}:NOT.cancelled;
  if(platform!=='win32')return NOT.unavailable;
  // The box says WHAT is being approved ("Sign in to accounts.google.com as jo...@gmail.com"): one line of masked text from the browser, never a secret and never page text.
  const what=typeof detail==='string'?detail.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g,' ').replace(/\s+/g,' ').trim().slice(0,140):'';
  const base=MESSAGES[reason]?tr('pw.verify.'+reason,MESSAGES[reason]):tr('pw.verify.generic',MESSAGES.generic);
  const message=what?what:base;
  let win=null;try{win=asked&&!asked.isDestroyed?.()?asked:parentWindow?.()||null;}catch{}
  const options={win,exec,helper:helper??helperPath({packaged}),timeoutMs,env:helperEnv(env),signal};
  const hello=await runCheck('hello',message,options);
  if(signal?.aborted||hello.code==='cancelled')return NOT.cancelled;
  if(hello.code==='failed')return NOT.helperMissing;
  const out=hello.stdout||'';
  if(hello.code==='timeout'||out==='timeout')return NOT.timeout;
  if(out==='result:Verified')return {ok:true,method:'hello'};
  if(out==='result:Canceled')return NOT.cancelled;
  if(!hello.code&&(out.startsWith('unavailable:')||HELLO_FALLBACK.has(out))){
   const credential=await runCheck('password',message,options);
   if(signal?.aborted||credential.code==='cancelled')return NOT.cancelled;
   if(credential.code==='failed')return NOT.helperMissing;
   if(credential.code==='timeout'||credential.stdout==='timeout')return NOT.timeout;
   return credential.stdout==='result:Verified'?{ok:true,method:'credential'}:credential.stdout==='result:Canceled'?NOT.cancelled:credential.stdout==='result:Failed'?NOT.failed:NOT.unavailable;
  }
  return NOT.failed; // RetriesExhausted, DeviceBusy, a helper that could not start, anything unexpected
 };
}

/** macOS owns biometric/password verification; cancellation or failure never unlocks secrets. */
function platformVerifier({platform=process.platform,macAuthentication,linuxAuthentication,env=process.env,...options}={}){
 if(platform==='win32')return windowsVerifier({platform,env,...options});
 if(platform==='linux'){const verifier=linuxAuthentication||require('./linux-authentication.cjs').createLinuxAuthentication(options);return async(reason,{signal}={})=>{if(env.ACIRA_PASSWORDS_TEST_GATE&&testSwitchesAllowed({env,packaged:options.packaged}))return env.ACIRA_PASSWORDS_TEST_GATE==='allow'?{ok:true,method:'test'}:NOT.cancelled;const result=await verifier.verify({signal});return result.ok?result:{...result,message:tr('local.verificationUnavailable','Password verification isn’t available on this system.')};};}
 return async function verify(reason='generic'){
  if(env.ACIRA_PASSWORDS_TEST_GATE&&testSwitchesAllowed({env,packaged:options.packaged}))return env.ACIRA_PASSWORDS_TEST_GATE==='allow'?{ok:true,method:'test'}:NOT.cancelled;
  if(platform!=='darwin')return {ok:false,code:'unavailable',message:tr("local.verificationUnavailable","Password verification isn’t available on this system.")};
  try{
   macAuthentication??=require('./mac-authentication.cjs').createMacAuthentication();
   const result=await macAuthentication.verify(MESSAGES[reason]||MESSAGES.generic);
   if(result?.ok===true&&result.method==='device-owner')return result;
   const code=['cancelled','failed','timeout','unavailable'].includes(result?.code)?result.code:'failed';
   return {ok:false,code,message:tr(code==='cancelled'?'local.macVerificationCancelled':'local.verificationUnavailable',code==='cancelled'?'macOS did not verify you. Your protected items stayed locked.':'Password verification isn’t available on this system.')};
  }catch{return {ok:false,code:'failed',message:tr('local.verificationUnavailable','Password verification isn’t available on this system.')};}
 };
}

/**
 * Short unlock window around a verifier. One prompt at a time; a prompt in flight is shared. `window`: the Acira window that asked.
 * Q-SEC2 (board #6): `options.scope` (e.g. 'replay': protected screenshots) makes a prompt that answers ONLY its own caller: a success never opens the
 * vault's cached window (reveal / copy / export / delete, cards, Tor items) and nobody else shares its result while it is up (they get "busy").
 */
function createGate({verify,now=Date.now,windowMs=60000}){
 let until=0,pending=null,pendingScoped=false,generation=0,controller=null,closed=false;
 async function ensure(reason,window,fresh=false,signal,detail,scope){
  if(closed)return NOT.closed;// the quit: nothing starts a prompt now, not even inside the unlock window
  if(signal?.aborted)return NOT.cancelled;
  const scoped=typeof scope==='string'&&scope!=='';
  if(pending)return fresh||scoped||pendingScoped?NOT.busy:pending;
  if(!fresh&&!scoped&&now()<until)return {ok:true,method:'cached'};
  const epoch=generation;controller=new AbortController();const original=controller,cancel=()=>original.abort();
  signal?.addEventListener('abort',cancel,{once:true});
  pendingScoped=scoped;
  pending=Promise.resolve().then(async()=>{try{if(original.signal.aborted)return NOT.cancelled;const result=await verify(reason,{window,signal:original.signal,detail});if(closed)return NOT.closed;if(epoch!==generation||original.signal.aborted)return NOT.cancelled;if(result.ok&&!scoped)until=now()+windowMs;return result;}catch{return closed?NOT.closed:original.signal.aborted?NOT.cancelled:NOT.failed;}finally{signal?.removeEventListener('abort',cancel);pending=null;pendingScoped=false;controller=null;}});
  return pending;
 }
 return {
  ensure:(reason,window,options)=>ensure(reason,window,false,options?.signal,options?.detail,options?.scope),
  ensureFresh:(reason,window,options)=>ensure(reason,window,true,options?.signal,options?.detail,options?.scope),
  lock(){generation++;until=0;controller?.abort();},
  /** For good (the quit): every ensure from now on is refused as closed, a prompt that is up is told to stop and its answer refused; drain() still waits for it to end. */
  close(){closed=true;generation++;until=0;controller?.abort();},
  get closed(){return closed;},
  drain(){return pending?pending.then(()=>undefined):Promise.resolve();},
  get generation(){return generation;},
  get unlocked(){return now()<until;},
  remainingMs:()=>Math.max(0,until-now()),
 };
}
/*
 * Gates made outside the vault service (secured workspaces make their own) that close with the vault's admission at the quit and that the vault step's drain waits for.
 * The list lives here, not in passwords/index.cjs, so tying a gate to the vault does not load the passwords service.
 */
const vaultGates=new Set();let vaultGatesClosed=false;
function closesWithVault(gate){vaultGates.add(gate);if(vaultGatesClosed)try{gate.close();}catch{}return gate;}
function closeVaultGates(){vaultGatesClosed=true;for(const gate of vaultGates)try{gate.close();}catch{}}
// Only once the vault has closed them (the vault step, agent on): with the agent off that step never runs, and the session step's drain must not start waiting on a prompt
// it never had to wait for before (a secured workspace's Touch ID or Windows Hello box up at the quit would hold the cookie flush and the downloads kept for the restart).
function drainVaultGates(){if(!vaultGatesClosed)return Promise.resolve();return Promise.all([...vaultGates].map(gate=>Promise.resolve().then(()=>gate.drain()).catch(()=>{}))).then(()=>undefined);}
module.exports={createGate,windowsVerifier,platformVerifier,testSwitchesAllowed,MESSAGES,closesWithVault,closeVaultGates,drainVaultGates};
