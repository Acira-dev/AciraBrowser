'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Sandboxed preload of the Ask Acira mini window (quick-ask.cjs): the page gets exactly three things, nothing else.
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('quickAsk',Object.freeze({
 onInit:listener=>{if(typeof listener!=='function')return;ipcRenderer.on('acira-quick-ask:init',(_event,info)=>{try{listener(info&&typeof info==='object'?{title:typeof info.title==='string'?info.title.slice(0,80):''}:{title:''});}catch{/* the page is closing */}});},
 submit:text=>ipcRenderer.invoke('acira-quick-ask:submit',typeof text==='string'?text.slice(0,4000):''),
 close:()=>ipcRenderer.invoke('acira-quick-ask:close'),
}));
