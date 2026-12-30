'use strict';
// The screenshot editor's page (desktop/shot-editor.html) can only send its few messages and receive its own.
const {contextBridge,ipcRenderer}=require('electron');
const MESSAGES=new Set(['ready','shown','done','save','back','copy-text','words','closed','stay','changed','own-color']);
const picture=value=>value&&typeof value==='object'?{png:value.png instanceof Uint8Array?value.png:null,width:Number(value.width),height:Number(value.height),dense:Number(value.dense),preview:String(value.preview||'')}:null;
contextBridge.exposeInMainWorld('shotEditor',{
 send:(type,value)=>{if(!MESSAGES.has(type))return;ipcRenderer.send('acira:shot-editor',{type,...(['done','save','words'].includes(type)?{picture:picture(value)}:type==='copy-text'?{text:String(value||'').slice(0,200000)}:type==='changed'?{on:value===true}:type==='own-color'?{color:String(value||'').slice(0,7)}:{})});},
 on:listener=>{ipcRenderer.on('acira:shot-editor-state',(_event,state)=>listener(state));},
});
