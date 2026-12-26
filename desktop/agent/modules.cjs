'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The three modules of the agent the browser's gate (desktop/agent-gate.cjs) reaches, behind ONE file. In a source run this file is read as it is and each getter loads its module on first use.
// In a packaged app the main bundle (desktop/main.cjs) does NOT carry the agent: the release builds (scripts/desktop-bundle.mjs bundleAgent) bundle this file, with everything it
// needs, as a file of its own at this same path, and the gate loads it only when the agent is turned on. Nothing here may be required from anywhere but the gate.
module.exports = {
  get panel() { return require('./panel.cjs'); },
  get agentSwitch() { return require('./agent-switch.cjs'); },
  get agentMain() { return require('./agent-main.cjs'); },
  // the few other agent files main.cjs and the dev-tools dock reach (each only once the agent is on, or when the MCP bridge is run as the program)
  get bridgeMode() { return require('./bridge-mode.cjs'); },
  get popupOpener() { return require('./popup-opener.cjs'); },
  get targetPicker() { return require('./target-picker.cjs'); },
  get composerIntents() { return require('./composer-intents.cjs'); },
  get helperWindows() { return require('./helper-windows.cjs'); },
  get idleUpdate() { return require('./idle-update.cjs'); },
  get appIcon() { return require('./app-icon.cjs'); },
  get profileErase() { return require('./profile-erase.cjs'); } // a removed profile while the agent is off: the store's file only
};
