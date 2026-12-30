'use strict';
// The peek frame page (desktop/rewind/peek-frame.html) can only send its commands and receive its own state.
const {contextBridge,ipcRenderer}=require('electron');
// An edge that is dragged says so with numbers (peek.cjs resize); anything else is dropped here.
const SIZING=new Set(['down','size','up','reset']);
const COMMANDS=new Set(['close','tab','split','copy','back','reload','stop','ready','entered','gone','retry','download']);
contextBridge.exposeInMainWorld('peekFrame',{
 command:name=>{if(COMMANDS.has(name))ipcRenderer.send('acira:peek-frame',name);},
 size:message=>{if(!message||!SIZING.has(message.type))return;const number=value=>typeof value==='number'&&Number.isFinite(value)?value:undefined;ipcRenderer.send('acira:peek-frame-size',{type:message.type,edge:typeof message.edge==='string'?message.edge.slice(0,2):undefined,width:number(message.width),height:number(message.height)});},
 onState:listener=>{ipcRenderer.on('acira:peek-frame-state',(_event,state)=>listener(state));},
});
