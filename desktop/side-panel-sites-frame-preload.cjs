'use strict';
// The side panel sites frame (desktop/side-panel-sites-frame.html) can only send its own commands and receive its own state.
const {contextBridge,ipcRenderer}=require('electron');
const COMMANDS=new Set(['close','back','reload','dock','tab','zoom-reset','outside','entered','gone','veil-gone','still-ready','resize-start','resize-move','resize-end','reset-width',
 /* 14.6: the card held by its header and put at a place */
 'drag-press','drag-start','lift-painted','drag-drop','drag-landed','drag-cancel']);
contextBridge.exposeInMainWorld('sidePanelSitesFrame',{
 command:(name,detail)=>{
  if(!COMMANDS.has(name))return;
  const x=detail&&Number.isFinite(detail.x)?Math.round(detail.x):undefined;
  /* 14.6: the place a dragged card is let go at, one of the two names */
  const place=detail&&(detail.place==='left'||detail.place==='right')?detail.place:undefined;
  ipcRenderer.send('acira:side-panel-sites-frame',name,x,place);
 },
 onState:listener=>{ipcRenderer.on('acira:side-panel-sites-frame-state',(_event,state)=>listener(state));},
});
