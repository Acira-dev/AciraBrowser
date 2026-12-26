// SPDX-License-Identifier: AGPL-3.0-only
/* W-SYNC3 (22 Nov, the team ruling): the vault's lock belongs to Acira's agent, not to the browser.
 *
 *   agent OFF  the browser's own password manager and Settings > Passwords are upstream's: the list is open, no "Vault locked" gate, no cards / agent sections, and
 *              no agent code path can read, fill or import from the vault (it is not even running: panel.cjs refuses to start the core, and every door below refuses).
 *   agent ON   the vault is locked at the moment of switching (the person's unlock, then every use, are required exactly as before).
 *   agent OFF again: back to upstream behaviour.
 *
 * Two pieces here, both agent-owned, over one hook in the browser's own passwords service (`agentLayer` / `setAgentLayer`, desktop/passwords/):
 *   main.cjs creates the service with the gate's own answer (desktop/agent-gate.cjs `on()`), which loads nothing under agent/ while the agent is off;
 *   attach(agentSwitch)     registered by panel.cjs BEFORE any other listener of the switch, so a flip reaches the vault first (ON: lock, then answer);
 *   guardPasswords(getter)  the ONE door agent code reaches the service through (the adapter's `passwords()`): while the service says the layer is off it throws.
 * The service itself refuses withUnlockedItem and peekLogins while off (second line), and vault-fill.cjs refuses when it is handed such a service (third). */
'use strict';

/**
 * Forwards every flip of the switch to the shared passwords service (a service that does not exist yet reads the switch when it is created).
 * @param {{ onChange: (listener: (on: boolean) => void) => (() => void) }} agentSwitch
 * @param {{ passwordsIndex?: () => { setAgentLayerShared: (on: boolean) => unknown }, log?: (...args: unknown[]) => void }} [options]
 * @returns {() => void} unsubscribe
 */
function attach(agentSwitch, options = {}) {
  const { passwordsIndex = () => require('../passwords/index.cjs'), log = () => {} } = options;
  return agentSwitch.onChange((on) => {
    try {
      const out = passwordsIndex().setAgentLayerShared(on === true);
      if (out && typeof out.catch === 'function') out.catch((error) => log('vault agent gate:', error && error.message));
    } catch (error) {
      log('vault agent gate:', error && error.message);
    }
  });
}

/** `getService` is the browser adapter's `passwords` door. The returned door throws (code 'agent-off') while the service says the agent layer is off. */
function guardPasswords(getService) {
  return (...args) => {
    const service = getService(...args);
    if (service && service.agentLayer === false) throw new (require('../passwords/vault.cjs').VaultError)('agent-off', 'Your AI is switched off in Settings, so it cannot use saved passwords.');
    return service;
  };
}

module.exports = { attach, guardPasswords };
