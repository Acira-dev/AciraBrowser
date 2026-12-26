'use strict';
const {tr}=require('./text.cjs');
// One passwords service per process (every window shares the vault, the unlock window and the import token).
const {createPasswords}=require('./passwords.cjs');
const {safeStorageKeys}=require('./vault.cjs');
const {createGate,platformVerifier,testSwitchesAllowed,closeVaultGates,drainVaultGates}=require('./gate.cjs');
let shared=null,admissionClosed=false;

/**
 * What a copied password carries on Windows so clipboard history (Win+V), the cloud clipboard and clipboard monitors skip it, as KeePass
 * and 1Password do. Written in the same atomic clipboard.write as the text (a second write would replace it). Other platforms get text only.
 */
const WINDOWS_PRIVATE_FORMATS=['ExcludeClipboardContentFromMonitorProcessing','CanIncludeInClipboardHistory','CanUploadToCloudClipboard'];
function clipboardPort({clipboard,ClipboardItem,platform=process.platform}){
 return {
  writeText:text=>clipboard.writeText(text),readText:()=>clipboard.readText(),clear:()=>clipboard.clear(),
  async writeSecret(text){
   if(platform!=='win32'||typeof ClipboardItem!=='function')return clipboard.writeText(text);
   const items={'text/plain':text};
   for(const name of WINDOWS_PRIVATE_FORMATS)items[`electron application/osclipboard;format="${name}"`]=new Blob([new Uint8Array(4)]);// DWORD 0
   try{await clipboard.write([new ClipboardItem(items)]);}catch{await clipboard.writeText(text);}// never lose the copy over a format
  },
 };
}

/** Native pickers and confirmations. In an unpackaged run inside an isolated test profile only, ACIRA_PASSWORDS_TEST_FILES (JSON {open,save,confirm}) stands in for them. */
function dialogs({dialog,appDialog,env,packaged,saves=null}){
 const stub=testSwitchesAllowed({env,packaged})&&env.ACIRA_PASSWORDS_TEST_FILES?(()=>{try{return JSON.parse(env.ACIRA_PASSWORDS_TEST_FILES);}catch{return null;}})():null;
 return {
  confirm:async(window,{message,detail,confirmLabel,destructive})=>{
   if(stub)return stub.confirm!==false;
   const result=await(appDialog||dialog).showMessageBox(window,{type:destructive?'warning':'question',title:tr('pw.dialog.title','Passwords'),message,detail,buttons:[tr('pw.dialog.cancel','Cancel'),confirmLabel],defaultId:0,cancelId:0});
   return result.response===1;
  },
  pickOpen:async(window,options)=>{
   if(stub)return stub.open||null;
   /* Agent layer hook (FIX-3): with Acira's agent OFF this chooser is upstream's exactly (csv and txt, no start folder); ON it also offers the other managers' exports (json, 1pux) and starts in Downloads, where browsers save theirs. */
   const agentOn=options?.agentLayer===true;
   let defaultPath;if(agentOn){try{defaultPath=require('electron').app.getPath('downloads');}catch{}}
   const result=await dialog.showOpenDialog(window,{title:tr('pw.dialog.importTitle','Import passwords'),...(defaultPath?{defaultPath}:{}),properties:['openFile'],filters:[{name:tr('pw.dialog.filterFile','Passwords file'),extensions:agentOn?['csv','json','1pux','txt']:['csv','txt']},{name:tr('pw.dialog.filterAll','All files'),extensions:['*']}]});
   return result.canceled||!result.filePaths[0]?null:result.filePaths[0];
  },
  pickSave:async window=>{
   if(stub)return stub.save||null;
   const memory=saves?.(window),name='Acira Passwords.csv';/* it starts where the last Save dialog was answered */
   const result=await dialog.showSaveDialog(window,{title:tr('pw.dialog.exportDialogTitle','Export passwords'),defaultPath:memory?memory.path(name):name,filters:[{name:'CSV',extensions:['csv']}]});
   memory?.done(result);
   return result.canceled||!result.filePath?null:result.filePath;
  },
 };
}
/**
 * Test switch ACIRA_MASKS_TEST_ORIGINS (JSON {"simplelogin":"http://127.0.0.1:PORT",...}): the mask service talks to a local stand-in instead of the
 * real service. Like the other test switches it is read only in an unpackaged run inside an isolated test profile, and it only takes plain
 * loopback origins; an installed app ignores it whatever the environment says.
 */
function maskTestOrigins({env,packaged}){
 if(!testSwitchesAllowed({env,packaged})||!env.ACIRA_MASKS_TEST_ORIGINS)return {};
 try{
  const parsed=JSON.parse(env.ACIRA_MASKS_TEST_ORIGINS),out={};
  for(const [id,origin] of Object.entries(parsed||{})){const url=new URL(String(origin));if(url.protocol==='http:'&&(url.hostname==='127.0.0.1'||url.hostname==='localhost')&&url.pathname==='/'&&!url.username&&!url.password)out[id]=url.origin;}
  return out;
 }catch{return {};}
}
/** `packaged` is Electron's app.isPackaged; leaving it out keeps every test switch off. */
function sharedPasswords({dir,safeStorage,clipboard,ClipboardItem,dialog,appDialog,shell,systemPreferences,maskFetch=null,env=process.env,packaged,saves=null,onLock,agentLayer=false}){
 if(admissionClosed)throw new Error('The vault is closing.');
 if(!shared){shared=createPasswords({dir,keys:safeStorageKeys(safeStorage),gate:createGate({verify:platformVerifier({env,packaged,systemPreferences})}),clipboard:clipboardPort({clipboard,ClipboardItem}),trash:typeof shell?.trashItem==='function'?file=>shell.trashItem(file):null,maskFetch,maskOrigins:maskTestOrigins({env,packaged}),agentLayer:agentLayer===true,...dialogs({dialog,appDialog,env,packaged,saves})});if(typeof onLock==='function')shared.onLock(onLock);if(env.ACIRA_PASSWORDS_TEST_SEED)require('./test-seed.cjs').installTestSeed({service:shared,env,packaged});}/* test-only fixture logins and cards: refuses unless unpackaged + test gate + a .scratch test profile */
 return shared;
}
/** Agent layer hook (agent/vault-agent-gate.cjs): the agent was switched on or off. A service that does not exist yet reads the switch when it is created. */
function setAgentLayerShared(on){return shared?.setAgentLayer(on)??Promise.resolve();}
function lockSharedPasswords(){return shared?.lock()??Promise.resolve();}
/** The vault step's drain: the service's own (its gate, an item use under way) and every gate tied to the vault (gate.cjs closesWithVault: secured workspaces). */
function drainSharedPasswords(){return Promise.all([shared?.drainVerification()??Promise.resolve(),drainVaultGates()]).then(()=>undefined);}
/** The quit: nothing new is admitted, and every gate tied to the vault closes with it (no verification starts after this, one that is up is cancelled where the OS can). */
function closeSharedPasswords(){admissionClosed=true;closeVaultGates();return shared?.closeAdmission()??Promise.resolve();}
/** The quit's own clipboard sweep (passwords.cjs sweepClipboard), asked whatever the close does. */
function sweepSharedClipboard(){return shared?.sweepClipboard()??Promise.resolve();}
module.exports={sharedPasswords,setAgentLayerShared,lockSharedPasswords,drainSharedPasswords,closeSharedPasswords,sweepSharedClipboard,dialogs,clipboardPort,maskTestOrigins,WINDOWS_PRIVATE_FORMATS};
