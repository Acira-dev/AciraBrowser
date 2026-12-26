'use strict';
// 14.9 (7 Dec, the founder saw test windows on his screen: "cant the testing be invisible"). A session ran `node scripts/run-tests.mjs node` by hand: its
// app tests started the real app without the shared hidden-window hook, so their windows showed.
//
// Loaded by every place our tests start the app (the test runner gives it to every test process, qa/prepared-native.mjs, each launcher in tests/ and qa/),
// it refuses to start the app (the Electron binary or a packaged Acira) unless the start is hidden:
//   - NODE_OPTIONS carries the shared hidden-window hook (or the process or the start was given `--require` with it), or
//   - the person set ACIRA_TEST_VISIBLE=1 on purpose to see the window.
// Where the hook file does not exist (another machine: the laptop, Windows CI) nothing changes. Electron run as Node (ELECTRON_RUN_AS_NODE) shows no window
// and is not stopped. It wraps child_process (spawn, spawnSync, execFile, execFileSync, exec, execSync), which Playwright's `_electron.launch` uses too, so
// the check holds whatever helper a test starts the app with. Inside the app itself (process.versions.electron) it does nothing.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const {syncBuiltinESMExports} = require('node:module');

const HOOK = '/tmp/acira-qa/shared/mock-keychain-hook.cjs';
const MESSAGE = 'Acira test app NOT started: this run has no hidden-window hook, so its windows would show on screen. Run it hidden through the coordinator\'s suites.sh or the rig\'s run.sh (they set NODE_OPTIONS="--require ' + HOOK + '"); set ACIRA_TEST_VISIBLE=1 only if you really want to see the window.';
const ROOT = path.resolve(__dirname, '..');

let electronBinary = '';
try { if (!process.versions.electron) electronBinary = path.resolve(String(require(path.join(ROOT, 'node_modules', 'electron')))); } catch { /* no electron here */ }

const APP_NAMES = new Set(['electron', 'electron.exe', 'acira', 'acira.exe', 'acira browser', 'acira browser.exe', 'acira-browser']);

/** Is this command the app (a window-making start), not Electron run as Node? */
function isAppStart(command, env) {
  if (typeof command !== 'string' || !command) return false;
  if (env && env.ELECTRON_RUN_AS_NODE) return false;
  const file = command.replace(/^["']|["']$/g, '');
  if (electronBinary && path.resolve(file) === electronBinary) return true;
  const unix = file.replace(/\\/g, '/');
  if (/\.app\/Contents\/MacOS\/[^/]+$/.test(unix) || /\.AppImage$/i.test(unix) || /node_modules\/\.bin\/electron(\.cmd)?$/i.test(unix)) return true;
  return APP_NAMES.has(path.basename(unix).toLowerCase());
}

/** A shell command line (exec, execSync) that starts the app. */
function isAppCommandLine(line, env) {
  if (typeof line !== 'string' || (env && env.ELECTRON_RUN_AS_NODE)) return false;
  const unix = line.replace(/\\/g, '/');
  return (electronBinary && unix.includes(electronBinary.replace(/\\/g, '/'))) || /\.app\/Contents\/MacOS\/|node_modules\/\.bin\/electron\b|\.AppImage\b/.test(unix);
}

const hookNames = hookPath => { const names = [hookPath]; try { names.push(fs.realpathSync(hookPath)); } catch {} return names; };

/** Why a start may go ahead, or null when it must not. `hookPath` and `processEnv` are for the test. */
function allowed({env, args = [], hookPath = HOOK, processEnv = process.env, execArgv = process.execArgv} = {}) {
  if (!fs.existsSync(hookPath)) return 'no hook on this machine';
  if (processEnv.ACIRA_TEST_VISIBLE === '1' || (env && env.ACIRA_TEST_VISIBLE === '1')) return 'visible on purpose';
  const names = hookNames(hookPath);
  const carries = text => typeof text === 'string' && names.some(name => text.includes(name));
  if (carries(processEnv.NODE_OPTIONS) || carries(env && env.NODE_OPTIONS)) return 'hook in NODE_OPTIONS';
  if (preloads(execArgv).some(carries) || preloads(args).some(carries)) return 'hook given with --require';
  return null;
}

/** The files a command line preloads (--require / -r / --import, joined or apart); never a script's own text (`node -e "..."`). */
function preloads(list) {
  const files = [];
  if (!Array.isArray(list)) return files;
  for (let i = 0; i < list.length; i++) {
    const arg = String(list[i]);
    if (arg === '--require' || arg === '-r' || arg === '--import') { if (i + 1 < list.length) files.push(String(list[++i])); }
    else { const joined = /^(?:--require|--import)=(.*)$/.exec(arg); if (joined) files.push(joined[1]); }
  }
  return files;
}

let told = false;
function refuse() {
  if (!told) { told = true; try { process.stderr.write(MESSAGE + '\n'); } catch {} }
  const error = new Error(MESSAGE);
  error.code = 'ACIRA_TEST_NOT_HIDDEN';
  throw error;
}

// the (command, args?, options?) and (command, options?) shapes
const split = rest => Array.isArray(rest[0]) ? {args: rest[0], options: rest[1]} : {args: [], options: rest[0]};
const optionsOf = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** Wraps child_process so an app start is checked first. Once per process; returns a function that puts the originals back (for the test). */
function install({hookPath = HOOK} = {}) {
  const original = {};
  const check = (command, rest) => {
    const {args, options} = split(rest);
    const env = optionsOf(options).env;
    if (isAppStart(command, env || process.env) && !allowed({env, args, hookPath})) refuse();
  };
  const checkLine = (line, options) => {
    const env = optionsOf(options).env;
    if (isAppCommandLine(line, env || process.env) && !allowed({env, hookPath})) refuse();
  };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    original[name] = childProcess[name];
    childProcess[name] = function guardedStart(command, ...rest) { check(command, rest); return original[name].call(this, command, ...rest); };
  }
  for (const name of ['exec', 'execSync']) {
    original[name] = childProcess[name];
    childProcess[name] = function guardedLine(line, ...rest) { checkLine(line, rest[0]); return original[name].call(this, line, ...rest); };
  }
  syncBuiltinESMExports();
  return () => { Object.assign(childProcess, original); syncBuiltinESMExports(); };
}

const INSTALLED = Symbol.for('acira.hiddenLaunchGuard');
if (!process.versions.electron && !globalThis[INSTALLED] && fs.existsSync(HOOK)) globalThis[INSTALLED] = install();

module.exports = {HOOK, MESSAGE, allowed, isAppStart, isAppCommandLine, install};
