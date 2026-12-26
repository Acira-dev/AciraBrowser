'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// KEY1 (founder, 14 Dec 2026): "when I'm in the settings page I can't click Ctrl W to close, and I can't click Ctrl T to open a new tab. Same thing when
// I'm in the agentic mode." Every agent surface (the side panel, the full-page chat, the agent's Settings / History / Audit pages) is ONE sandboxed
// WebContentsView (panel.cjs createView). The browser's shortcuts run from main.cjs `shortcut(wc, event, input)`, which main wires to `before-input-event`
// of the interface, of every tab's page and of the side-panel sites; the agent view never had that wiring, so a key typed in it reached only the React page.
//
// One mechanism, for every agent surface: each key event of the agent view is handed to the browser's own handler, which is the listener main put on the
// interface view's `before-input-event` (the same object every web page's key reaches, with the interface as the "page"). Nothing here re-implements a
// command: the table is desktop/shortcuts.cjs (`resolveShortcut`, which also layers the person's own bindings), and the actions are main's.
//  - Every key down AND up is handed over, as a web page's is: the tab numbers shown while Ctrl/Cmd is held, Ctrl+Tab's hold and the two-digit tab numbers
//    listen to the modifier's release and to the keys typed between, so Ctrl+C in the composer never flashes the numbers.
//  - A key that resolves to a browser command is then cancelled in the agent view (the page does not also see it): a shortcut runs once.
//  - Not handed over: the agent's own keys, which its page handles itself (keyboard.ts): Escape (closes the surface's own menus first, then the arming of
//    Stop) and Mod+Shift+. (Stop everything). Mod+Shift+Y (the panel toggle) and the kill switch are main's, so they ARE handed over.
//  - Editing keys are no browser command (Ctrl+A/C/V/X/Z/Y, arrows, Backspace, Enter, Shift+Enter): the table does not name them, they reach the field.

const {resolveShortcut}=require('../shortcuts.cjs');

/** The browser commands the agent's own page answers itself. Everything else the table resolves belongs to the browser. */
const OWN_ACTIONS=Object.freeze(new Set(['escape','agent-stop-all']));
const KEY_TYPES=Object.freeze(new Set(['keyDown','keyUp']));

const attached=new WeakSet(); // a view is wired once
const handled=new WeakSet();  // an input object is handed over once, whatever listener order or attach count

/**
 * Hands the keys of one agent view to the browser. `interfaceView()` is the browser's interface view (createPanel opts), `resolve` the shortcut table.
 * Returns a function that unhooks it (tests, dispose).
 */
function attach(wc,{interfaceView=()=>null,resolve=resolveShortcut,log=()=>{}}={}){
  if(!wc||typeof wc.on!=='function'||attached.has(wc))return()=>{};
  attached.add(wc);
  const onKey=(event,input)=>{
    if(!input||!KEY_TYPES.has(input.type)||handled.has(input)||(event&&event.defaultPrevented))return;
    handled.add(input);
    let command=null;
    try{command=input.type==='keyDown'?resolve(input):null;}catch{command=null;}
    if(command&&OWN_ACTIONS.has(command.action))return;
    let ui=null;try{const view=interfaceView();ui=view&&view.webContents;}catch{ui=null;}
    if(!ui||typeof ui.emit!=='function'||(typeof ui.isDestroyed==='function'&&ui.isDestroyed()))return;
    const relayed={defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};
    let heard=false;
    try{heard=ui.emit('before-input-event',relayed,input)===true;}
    catch(error){log('a key could not be handed to the browser:',error&&error.message);return;}
    if(heard&&((command&&command.action)||relayed.defaultPrevented)&&event&&typeof event.preventDefault==='function')event.preventDefault();
  };
  wc.on('before-input-event',onKey);
  return()=>{try{wc.removeListener('before-input-event',onKey);}catch{/* destroyed */}attached.delete(wc);};
}

module.exports={attach,OWN_ACTIONS};
