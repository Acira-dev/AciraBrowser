'use strict';
// Privacy mode (privacy-mode.cjs) in a frame: this stub is all there is while the mode is off. When it is on, main answers with the page script (privacy-page.cjs) and the settings, and the
// script runs in Acira's own isolated world before the page's first text; a page that is open already gets the same by message.
const {ipcRenderer, webFrame, contextBridge} = require('electron');
/* frame-boot client (frame-boot.cjs) */const bootAnswer=(channel,...args)=>{try{const KEY=Symbol.for('acira.frame-boot');let boot=globalThis[KEY];if(!boot)boot=globalThis[KEY]=ipcRenderer.sendSync('acira:frame-boot',location.href,process.isMainFrame,window===window.top)||{};if(Object.prototype.hasOwnProperty.call(boot,channel))return boot[channel];}catch{/* ask directly */}return ipcRenderer.sendSync(channel,...args);};/* end frame-boot client */
if (/^(?:https?:|about:srcdoc$)/.test(location.href)) {
  let page = null;
  const take = message => {
    if (message?.safe) { page?.safe(); return; }
    if (!message?.settings) { page?.set(null); return; }
    if (!page) {
      if (!message.script) return;
      void webFrame.executeJavaScriptInIsolatedWorld(999, [{code: message.script}]);
      const made = globalThis[Symbol.for('acira.privacy')];
      page = made.page({css: (text, user) => webFrame.insertCSS(text, user ? {cssOrigin: 'user'} : undefined), uncss: key => webFrame.removeInsertedCSS(key), send: event => ipcRenderer.send('acira:privacy-event', event), shield: (...args) => { if (message.settings.helpers) contextBridge.executeInMainWorld({func: made.shield, args}); }});
    }
    page.set(message.settings);
  };
  ipcRenderer.on('acira:privacy-set', (_event, message) => {
    if (message && 'full' in message) page?.full(message.full === true); else take(message);
    if (!message?.round) return;
    // Main keeps an older picture of a tab behind the front one away until this page has hidden its details ('heard') and drawn since ('drawn').
    const say = type => ipcRenderer.send('acira:privacy-event', {type, round: message.round});
    say('heard'); requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => say('drawn'))));
  });
  const early = bootAnswer('acira:privacy');
  if (early) take(early);
}
