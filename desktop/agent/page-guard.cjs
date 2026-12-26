'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// W-GAPS-C (not-verified list): two browser prompts a PAGE can open that no agent click can answer and that wedge the tab: the print dialog (`window.print()`: the OS dialog is modal and the main frame stops
// answering CDP until a person dismisses it, measured in trial-state.cjs / quarantine-trial.cjs) and the Payment Request sheet (`new PaymentRequest(...).show()`). Electron has no hook for either, so in a tab an agent
// run holds, a guard script (new documents of every frame, and the current one) makes `window.print()` a no-op and `PaymentRequest.prototype.show()` reject the way a dismissed sheet does (NotAllowedError):
// the prompt is dismissed, the page and the run carry on. Installed on the agent's own lease when the tab is claimed, removed when it is released; the person's own tabs and the agent-off browser never get it.
// A page that reads `window.print.toString()` can see it was replaced: this is a dismissal, not a disguise.

const crypto = require('node:crypto');

/**
 * The guard script. With a binding name (W-GAPS-C2) the page's refused print / payment attempt is also reported to the browser through a Runtime binding: the script takes the function the moment it exists and
 * removes it from `window`, so the page cannot find it by name; a page that could still call it would only add a notice line ("<site> tried to open the print dialog"), never anything else.
 */
function sourceFor(binding) {
  const tell = binding ? 'var tell=window[' + JSON.stringify(binding) + '];try{delete window[' + JSON.stringify(binding) + '];}catch(e){}var say=function(k){try{if(typeof tell==="function")tell(k);}catch(e){}};' : 'var say=function(){};';
  return '(function(){try{'
    + tell
    + 'var noop=function print(){say("print");};'
    + 'Object.defineProperty(window,"print",{value:noop,writable:true,configurable:true,enumerable:true});'
    + 'var PR=window.PaymentRequest;'
    + 'if(PR&&PR.prototype&&typeof PR.prototype.show==="function"){'
    + 'Object.defineProperty(PR.prototype,"show",{value:function show(){say("payment");return Promise.reject(new DOMException("The payment request was not allowed.","NotAllowedError"));},writable:true,configurable:true,enumerable:true});}'
    + '}catch(e){}})();';
}
const SOURCE = sourceFor('');

/**
 * Installs the guard on `lease` (a page-debugger lease). Resolves to { remove() }; never throws (a lease that is over simply installs nothing).
 * `onDismissed(kind)` (kind: 'print' | 'payment'): called when the page tried one of them and it was refused, so the person is told once per task.
 */
async function installPageGuard(lease, { onDismissed } = {}) {
  const rec = { id: null, removed: false, binding: '', listener: null };
  try {
    if (!lease || lease.over || typeof lease.sendCommand !== 'function') return { remove: async () => {} };
    let source = SOURCE;
    if (typeof onDismissed === 'function' && typeof lease.on === 'function') {
      try {
        const name = '__acira_' + crypto.randomBytes(8).toString('hex');
        await lease.sendCommand('Runtime.enable').catch(() => {});
        await lease.sendCommand('Runtime.addBinding', { name });
        rec.binding = name;
        rec.listener = (_event, method, params, sessionId) => {
          if (sessionId || method !== 'Runtime.bindingCalled' || !params || params.name !== name) return;
          const kind = params.payload === 'print' || params.payload === 'payment' ? params.payload : null;
          if (kind) { try { onDismissed(kind); } catch { /* the notice is best effort */ } }
        };
        lease.on('message', rec.listener);
        source = sourceFor(name);
      } catch { rec.binding = ''; if (rec.listener) { try { lease.removeListener('message', rec.listener); } catch { /* gone */ } rec.listener = null; } }
    }
    const added = await lease.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source });
    rec.id = (added && added.identifier) || null;
    await lease.sendCommand('Runtime.evaluate', { expression: source }).catch(() => {});
  } catch { /* the tab went away or the debugger is not ours: nothing to guard */ }
  return {
    async remove() {
      if (rec.removed) return; rec.removed = true;
      if (rec.listener) { try { lease.removeListener('message', rec.listener); } catch { /* gone */ } }
      try { if (rec.id && !lease.over) await lease.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: rec.id }); } catch { /* gone */ }
      try { if (rec.binding && !lease.over) await lease.sendCommand('Runtime.removeBinding', { name: rec.binding }); } catch { /* gone */ }
    },
  };
}

module.exports = { installPageGuard, sourceFor, SOURCE };
