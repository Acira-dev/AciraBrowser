'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// `AciraAgentic.exe --acira-mcp-bridge --client <name>`: the installed program acting as the stdio MCP bridge (acira-mcp-bridge.cjs) for agents
// that can only launch a program: Claude Desktop's config file and the stdio-only agents (Goose, Amazon Q, Trae, Witsy, ...). The installed build
// has the RunAsNode fuse burned OFF (packaging/fuses.cjs), so `ELECTRON_RUN_AS_NODE=1 AciraAgentic.exe bridge.cjs` does not work there and a person
// without Node installed would get a dead bridge; this flag is the way instead.
//
// desktop/main.cjs calls run() as its very first statement when the flag is present and then returns, so NONE of the browser starts:
//   - no window, no tray, no profile, no database: nothing of the browser is required or touched;
//   - no single-instance lock: a second Acira would quit at once and hand its command line to the running one (main.cjs `second-instance`); this
//     process never asks for the lock, so the running browser neither sees it nor is disturbed by it;
//   - no GPU process (disableHardwareAcceleration + in-process-gpu + disable-gpu: Chromium otherwise still starts a separate GPU process): there
//     is nothing to draw. The process is the Electron main process plus Chromium's network service, nothing else;
//   - no session, no cookies, no cache: nothing is written to the profile folder in this mode (measured: an empty user-data folder stays empty), so a
//     running Acira's profile is never touched or locked by a bridge process;
//   - the bridge then runs on this process's stdin/stdout, exactly as it does under node, and exits when stdin ends.
// It speaks to the running Acira over its 127.0.0.1 endpoint with the token the discovery file holds for `--client <name>`: no new authority.

const FLAG = '--acira-mcp-bridge';

/** Is this process the bridge? (argv of the process, or any array.) */
function isBridgeMode(argv) {
  return Array.isArray(argv) && argv.includes(FLAG);
}

/**
 * Starts the bridge in this Electron main process. `electron` is `require('electron')` (absent in tests that run it under plain node).
 * `opts.load` overrides loading the bridge script (tests).
 */
function run(electron, opts = {}) {
  const app = electron && electron.app;
  if (app) {
    try {
      app.disableHardwareAcceleration();
    } catch {
      /* already past the point where it can be set: harmless, nothing draws */
    }
    try {
      // in-process-gpu is the one that matters: without it Chromium still starts a separate GPU process (measured on Electron 44 / Windows).
      app.commandLine.appendSwitch('in-process-gpu');
      app.commandLine.appendSwitch('disable-gpu');
      app.commandLine.appendSwitch('disable-software-rasterizer');
    } catch {
      /* same */
    }
    try {
      if (app.dock && typeof app.dock.hide === 'function') app.dock.hide(); // macOS: no Dock icon for a background helper
    } catch {
      /* same */
    }
    // A window-less process must not end because "all windows are closed": it ends when stdin ends (the bridge exits).
    try {
      app.on('window-all-closed', () => undefined);
    } catch {
      /* same */
    }
  }
  // literal names only: the release bundler follows them and puts the bridge inside the one main bundle
  (opts.load || (() => require('./acira-mcp-bridge.cjs')))();
}

module.exports = { FLAG, isBridgeMode, run };
