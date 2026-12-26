'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The on/off switch of the global "Ask Acira" shortcut (Settings > Ask Acira shortcut). quick-ask.cjs owns the shortcut and the mini window; panel.cjs creates it once per process and binds
// it here; agent-main.cjs answers the panel's `quickask.get` / `quickask.set` through this module and remembers the choice (`quickAskEnabled`, on by default). A process that never created
// the shortcut (an isolated test profile, ACIRA_QUICK_ASK=off, no agent) reports `available:false`, so the setting says so instead of pretending.

const SETTING = 'quickAskEnabled';
let bound = null;

/** quickAsk: the object createQuickAsk() returned ({register, unregister, isRegistered, accelerator}). */
function bind(quickAsk) { bound = quickAsk && typeof quickAsk.register === 'function' ? quickAsk : null; }

/** Whether the person wants the shortcut: on unless they turned it off. */
function wanted(settings) {
  try { return !settings || typeof settings.get !== 'function' || settings.get(SETTING, true) !== false; } catch { return true; }
}

/** Makes the shortcut match the choice. Returns whether it is registered now (false when switched off, or when another app owns the key). */
function apply(enabled) {
  if (!bound) return false;
  try {
    if (enabled) return Boolean(bound.register());
    bound.unregister();
    return false;
  } catch { return false; }
}

/** {available, registered, accelerator}: what the Settings row shows besides the person's own choice. */
function status() {
  if (!bound) return { available: false, registered: false, accelerator: '' };
  let registered = false;
  try { registered = typeof bound.isRegistered === 'function' ? Boolean(bound.isRegistered()) : false; } catch { registered = false; }
  return { available: true, registered, accelerator: String(bound.accelerator || '') };
}

module.exports = { SETTING, bind, wanted, apply, status };
