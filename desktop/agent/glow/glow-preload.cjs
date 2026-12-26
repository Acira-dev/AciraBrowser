'use strict';
// The glow window's only door to main (desktop/agent/glow-window.cjs): state in, "Take over" from the input guard's toast out. Main checks the sender.
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('aciraGlow',Object.freeze({
 on:handler=>{if(typeof handler==='function')ipcRenderer.on('acira-glow:message',(_event,message)=>handler(message));},
 takeover:()=>ipcRenderer.send('acira-glow:action','takeover'),
 ready:()=>ipcRenderer.send('acira-glow:action','ready'),
 action:name=>{if(name==='takeover'||name==='chat'||name==='stop')ipcRenderer.send('acira-glow:action',name);},
 pillRect:rect=>ipcRenderer.send('acira-glow:pill',Array.isArray(rect)?rect.slice(0,4).map(Number):null),
}));
