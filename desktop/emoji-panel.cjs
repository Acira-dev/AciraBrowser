'use strict';
// 14.6 (a member): the page menu's Emoji…. The system's picker types into whatever has the keyboard. The menu is a layer of Acira's own that holds the keyboard until it has closed, and closing hands it to the tab's page, which is
// not where a side panel's or a Link preview's field is. So: wait until the menu has gone, give the keyboard to the field's own page, and only then open the picker, once.
const WAIT_MS=600,STEP_MS=16;
function createEmojiPanel({app,menuOpen,focus,later=setTimeout,now=Date.now}){
 return {
  /** Windows and a Mac; false where Electron has no picker to open (Linux, an old Windows). */
  supported(){try{return typeof app.showEmojiPanel==='function'&&(typeof app.isEmojiPanelSupported!=='function'||app.isEmojiPanelSupported()===true);}catch{return false;}},
  /** Opens the picker for the page `contents`. Resolves true when it was asked to open, false when that page was gone. The menu is waited for WAIT_MS at most. */
  show(contents){const until=now()+WAIT_MS;return new Promise(done=>{const step=()=>{if(contents.isDestroyed())return done(false);if(menuOpen()&&now()<until)return void later(step,STEP_MS);focus(contents);app.showEmojiPanel();done(true);};later(step,0);});}
 };
}
module.exports={createEmojiPanel,WAIT_MS};
