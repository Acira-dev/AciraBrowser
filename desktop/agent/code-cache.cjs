'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The agent core (desktop/agent/agent-core.cjs, about 9 MB) is loaded the first time the agent is used, not at browser start. Compiling it takes about 135 ms of the ~215 ms
// that load costs; V8 can skip most of that with a code cache written the first time. This loads a CommonJS file through the same wrapper `require` uses, but with that cache:
//   const {exports, cache} = loadCached(file, {cacheDir, log})     cache: 'miss' (compiled, cache written) | 'hit' | 'rejected' (V8 refused it: compiled again, rewritten) | 'off'
// The cache file is named after a hash of the SOURCE and the V8 version, so a changed bundle or a new Electron never reads an old one (V8 itself only compares the source length);
// older cache files are removed. Anything that goes wrong with the cache (no folder, read-only disk, a damaged file) means a plain compile: the cache is an optimisation, never a dependency.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const Module = require('node:module');

function cachePath(cacheDir, file, source) {
  const hash = crypto.createHash('sha1').update(source).digest('hex').slice(0, 16);
  const v8 = String(process.versions.v8 || '0').replace(/[^0-9.]/g, '');
  return path.join(cacheDir, path.basename(file) + '.' + hash + '.' + v8 + '.cache');
}

// V8 checks the header of a cache (version, flags, source length) but not its payload: the file carries its own SHA-1, so a truncated or damaged file is never handed to V8.
const MAGIC = Buffer.from('ACC1');
const frame = data => Buffer.concat([MAGIC, crypto.createHash('sha1').update(data).digest(), data]);
function unframe(buffer) {
  if (!buffer || buffer.length < 25 || !buffer.subarray(0, 4).equals(MAGIC)) return null;
  const data = buffer.subarray(24);
  return crypto.createHash('sha1').update(data).digest().equals(buffer.subarray(4, 24)) ? data : null;
}

function writeCache(script, target, file) {
  try {
    const data = frame(script.createCachedData());
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, target);
    for (const name of fs.readdirSync(path.dirname(target))) { // older caches of this file (another bundle or another V8) are of no use
      const other = path.join(path.dirname(target), name);
      if (other !== target && name.startsWith(path.basename(file) + '.') && name.endsWith('.cache')) { try { fs.rmSync(other, { force: true }); } catch { /* in use */ } }
    }
  } catch { /* a read-only disk or a missing folder: nothing is lost */ }
}

function loadCached(file, { cacheDir = null, log = () => {} } = {}) {
  const source = fs.readFileSync(file, 'utf8');
  let script = null, cache = 'off', target = null;
  try {
    target = cacheDir ? cachePath(cacheDir, file, source) : null;
    let cachedData;
    if (target) { try { cachedData = fs.readFileSync(target); } catch { cachedData = undefined; } }
    const payload = cachedData ? unframe(cachedData) : undefined;
    script = new vm.Script(Module.wrap(source), { filename: file, cachedData: payload || undefined });
    cache = !target ? 'off' : !cachedData ? 'miss' : !payload || script.cachedDataRejected ? 'rejected' : 'hit';
  } catch (error) {
    log('code cache unavailable, compiling without it:', error && error.message);
    script = new vm.Script(Module.wrap(source), { filename: file });
    cache = 'off';
  }
  // The module is registered like any require()d one, so a later require() of the same file gets this instance.
  const existing = Module._cache[file];
  if (existing && existing.loaded) return { exports: existing.exports, cache: 'hit' };
  const mod = new Module(file, module);
  mod.filename = file;
  mod.paths = Module._nodeModulePaths(path.dirname(file));
  Module._cache[file] = mod;
  try {
    const wrapper = script.runInThisContext();
    wrapper.call(mod.exports, mod.exports, Module.createRequire(file), mod, file, path.dirname(file));
    mod.loaded = true;
  } catch (error) {
    delete Module._cache[file];
    throw error;
  }
  // written after the module ran, so the functions V8 compiled while it initialised are in the cache too
  if (target && (cache === 'miss' || cache === 'rejected')) writeCache(script, target, file);
  return { exports: mod.exports, cache };
}

module.exports = { loadCached, cachePath };
