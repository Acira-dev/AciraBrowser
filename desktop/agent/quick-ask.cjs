'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Global "Ask Acira" shortcut: Ctrl+Shift+Space (Cmd+Shift+Space on macOS) from anywhere opens a small floating composer scoped to the tab the person has in front in their
// Acira window. Enter starts a chat in that window's panel, with that tab as the page it is about; Esc (or clicking away) closes it. Nothing is sent anywhere else.
//
// The mini window is ours and local: a frameless always-on-top window that loads one packaged file (quick-ask.html), sandboxed, no remote content, navigation and new windows
// refused, and it can only talk to this module through two IPC channels that check the sender. A private, Tor or secured window never offers it (it picks no target there).
// Registered through the main process's globalShortcut once per process by panel.cjs (not in main.cjs); a shortcut another app already owns is logged and skipped.
//   createQuickAsk({electron, pickTarget, onSubmit, log, env}) -> {register(), unregister(), open(), close(), isOpen(), accelerator}
//     pickTarget() -> {window, title, host} for the browser window to scope to, or null (no ordinary window)
//     onSubmit({text, target}) -> Promise
const path=require('node:path');

const ACCELERATOR='CommandOrControl+Shift+Space';
const CH={submit:'acira-quick-ask:submit',close:'acira-quick-ask:close',init:'acira-quick-ask:init'};
const MAX_TEXT=4000,WIDTH=620,HEIGHT=150;

/** The text that may be submitted: a string, control characters out (a newline stays), trimmed, capped. Pure. */
function cleanQuestion(value){
 if(typeof value!=='string')return '';
 return Array.from(value,ch=>{const c=ch.charCodeAt(0);return(c<32&&c!==10&&c!==9)||c===127||(c>=0x200b&&c<=0x200f)||(c>=0x202a&&c<=0x202e)||(c>=0x2066&&c<=0x2069)||c===0xfeff?' ':ch;}).join('').replace(/[ \t]+/g,' ').trim().slice(0,MAX_TEXT);
}
/** What the mini window may show of the tab: a short plain title, never a URL. Pure. */
function cleanTitle(value){return cleanQuestion(typeof value==='string'?value.replace(/\s+/g,' '):'').slice(0,80);}

function createQuickAsk({electron,pickTarget,onSubmit,log=()=>{},env=process.env,accelerator=ACCELERATOR}){
 const {BrowserWindow,globalShortcut,ipcMain,screen}=electron||{};
 let win=null,registered=false,handlersOn=false,target=null,busy=false;

 const alive=()=>Boolean(win)&&!win.isDestroyed();
 function place(){
  if(!alive())return;
  let area=null;
  try{const host=target&&target.window&&!target.window.isDestroyed()?target.window.getBounds():null;area=host||(screen&&screen.getPrimaryDisplay().workArea);}catch{/* no screen */}
  if(!area)return;
  const x=Math.round(area.x+(area.width-WIDTH)/2),y=Math.round(area.y+Math.max(40,area.height*0.14));
  win.setBounds({x,y,width:WIDTH,height:HEIGHT});
 }
 function close(){if(alive()){try{win.close();}catch{/* already closing */}}win=null;target=null;busy=false;}
 const fromWindow=event=>Boolean(alive()&&event&&event.sender===win.webContents&&event.senderFrame===win.webContents.mainFrame);
 function installHandlers(){
  if(handlersOn||!ipcMain)return;
  handlersOn=true;
  ipcMain.handle(CH.submit,async(event,text)=>{
   if(!fromWindow(event)||busy)return{ok:false};
   const question=cleanQuestion(text);
   if(!question)return{ok:false,empty:true};
   busy=true;
   const scoped=target;
   close();
   try{await onSubmit({text:question,target:scoped});return{ok:true};}
   catch(error){log('quick ask failed:',error&&error.message);return{ok:false};}
  });
  ipcMain.handle(CH.close,event=>{if(fromWindow(event))close();return{ok:true};});
 }
 function open(){
  if(env.ACIRA_QUICK_ASK==='off'||!BrowserWindow)return false;
  const picked=typeof pickTarget==='function'?pickTarget():null;
  if(!picked||!picked.window||picked.window.isDestroyed())return false;
  if(alive()){target=picked;place();try{win.show();win.focus();}catch{/* closing */}return true;}
  installHandlers();
  target=picked;
  win=require('./helper-windows.cjs').register(new BrowserWindow({
   ...require('./app-icon.cjs').windowIconOption(),width:WIDTH,height:HEIGHT,show:false,frame:false,resizable:false,movable:true,minimizable:false,maximizable:false,fullscreenable:false,skipTaskbar:true,alwaysOnTop:true,
   transparent:false,backgroundColor:'#ffffff',title:'Ask Acira',
   webPreferences:{preload:path.join(__dirname,'quick-ask-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,spellcheck:true,devTools:!(electron.app&&electron.app.isPackaged)},
  }));
  const wc=win.webContents;
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('will-navigate',event=>event.preventDefault());
  wc.on('will-attach-webview',event=>event.preventDefault());
  try{win.setAlwaysOnTop(true,'floating');}catch{/* older platforms */}
  const box=win;win.on('closed',()=>{if(win===box)win=null;}); // a box closed by close() reports 'closed' later: a newer box opened meanwhile stays the current one
  // clicking anywhere else closes it (the Esc key does too): a floating box that lingers would be in the way
  win.on('blur',()=>{if(!busy)setTimeout(()=>{if(win===box&&alive()&&!win.isFocused())close();},120);});
  win.once('ready-to-show',()=>{if(!alive())return;place();win.show();win.focus();});
  wc.once('did-finish-load',()=>{if(alive())wc.send(CH.init,{title:cleanTitle(picked.title)});});
  win.loadFile(path.join(__dirname,'quick-ask.html')).catch(error=>{log('quick ask page failed:',error&&error.message);close();});
  return true;
 }
 return{
  accelerator,
  open,close,isOpen:alive,
  isRegistered:()=>registered,
  register(){
   if(registered||!globalShortcut||env.ACIRA_QUICK_ASK==='off')return false;
   try{registered=globalShortcut.register(accelerator,()=>{try{if(alive())close();else open();}catch(error){log('quick ask toggle failed:',error&&error.message);}});}
   catch(error){log('quick ask shortcut not registered:',error&&error.message);registered=false;}
   if(!registered)log('quick ask shortcut',accelerator,'is not available (another app may own it)');
   return registered;
  },
  unregister(){if(registered&&globalShortcut){try{globalShortcut.unregister(accelerator);}catch{/* app is quitting */}}registered=false;close();},
 };
}

module.exports={createQuickAsk,cleanQuestion,cleanTitle,ACCELERATOR,CH,MAX_TEXT};
