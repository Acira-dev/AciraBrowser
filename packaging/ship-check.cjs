'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The ship gate for a BUILT Acira Agentic installer (`node scripts/golive-ship.mjs`, launch audit "golive:ship"). It inspects what is actually in the finished folder
// (release/agent by default), not what the sources say, and fails loudly on each way a launch goes wrong silently:
//   package     the installer, its update documents and the unpacked program are there, and it is the agentic app
//   runtime     the generated agent bundle and its PDF worker, the panel bundle (current: it has the import wizard), desktop/import-hub/**, import-snapshot.cjs and windows-helper.cjs are in app.asar, and resources/acira-verify.exe is there
//   config      the PUBLIC cloud config is inside app.asar, secret-free, and says where Acira Cloud is (else every customer sees "accounts are not set up")
//   signed      Authenticode signatures of the installer and the program (a warning when unsigned; a failure with --require-signed, and always a failure for a bad or foreign signature)
//   fuses       the Electron fuses are burned, read back from the built exe
//   feed        resources/app-update.yml names an update feed that is not Acira Browser's, and beta.yml / latest.yml match the installer byte for byte (sha512, size)
//   legal       the Terms, Privacy, Refund and Support addresses are in the config (and answer, with --online); the licence, notices and source offer ship in resources/legal
//   tor         resources/tor/tor.exe and its transports are there, match the hashes pinned in app.asar, and tor.exe --version runs (Tor mode is never silently dead)
//   version     the built version is the one in package.json and is newer than the one already published (--published <version>, or the feed with --online)
// Every check returns {id, level: 'pass'|'warn'|'fail'|'skip', title, detail, fix}. Nothing here changes anything; --online only sends GET requests to the founder's own addresses.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const publicConfig = require('../desktop/agent/public-config.cjs');
const { AGENT_WINDOWS, fuseProblems, describe: describeFuses } = require('./fuses.cjs');
const { inspectSignatures } = require('./authenticode.cjs');

const BROWSER = path.resolve(__dirname, '..');
const r = (id, level, title, detail = '', fix = '') => ({ id, level, title, detail, fix });

/** Paths inside app.asar the app needs at run time. desktop/** is shipped whole; this list is what a missing generated file or a partial checkout would silently leave out. */
const RUNTIME_FILES = [
  'desktop/agent/agent-core.cjs', 'desktop/agent/agent-core-pdf-worker.cjs', 'desktop/agent/modules.cjs', 'desktop/agent/messages/en.json.br', 'desktop/agent/panel-preload.cjs', 'desktop/agent/panel/index.html',
  'desktop/windows-helper.cjs', 'desktop/browser-services/import-snapshot.cjs',
  ...['index', 'os-crypt', 'dpapi-helper', 'chromium-data', 'chromium-sessions', 'firefox-extras', 'mozlz4', 'safari-zip', 'state-extras', 'ai-history', 'ai-history-store'].map((name) => `desktop/import-hub/${name}.cjs`),
];
/** Strings the CURRENT panel bundle must contain (the shell answers the import.hub channel; a panel built before the wizard would show the old one-button importer). */
const PANEL_MARKERS = [['the import wizard', 'Import from your old browser'], ['the import.hub channel', 'import.hub']];
const PRODUCT_FEED = /(^|\.)acirabrowser\.com$|AciraBrowserUpdates/i;

/** Compares two dotted versions with an optional -prerelease (beta.11 < beta.12 < 1.0.0): -1, 0, 1. */
function compareVersions(a, b) {
  const split = (v) => { const m = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?/.exec(String(v).trim()); return m ? { nums: m[1].split('.').map(Number), pre: m[2] ? m[2].split('.') : null } : null; };
  const x = split(a), y = split(b);
  if (!x || !y) return 0;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) { const d = (x.nums[i] || 0) - (y.nums[i] || 0); if (d) return d < 0 ? -1 : 1; }
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;           // 1.0.0 > 1.0.0-beta
  if (!y.pre) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) { const d = Number(p) - Number(q); if (d) return d < 0 ? -1 : 1; }
    else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** The few fields of electron-builder's yml documents that the gate needs (top-level scalars, and the first `files:` entry). */
function parseYml(text) {
  const out = { files: [] };
  let inFiles = false, current = null;
  for (const line of String(text).split(/\r?\n/)) {
    let m;
    if (/^files:\s*$/.test(line)) { inFiles = true; continue; }
    if (inFiles && (m = /^\s*-\s+url:\s*(.+?)\s*$/.exec(line))) { current = { url: m[1].replace(/^['"]|['"]$/g, '') }; out.files.push(current); continue; }
    if (inFiles && current && (m = /^\s+(sha512|size):\s*(.+?)\s*$/.exec(line))) { current[m[1]] = m[2].replace(/^['"]|['"]$/g, ''); continue; }
    if ((m = /^([A-Za-z][A-Za-z0-9]*):\s*(.*?)\s*$/.exec(line))) { inFiles = false; out[m[1]] = m[2].replace(/^['"]|['"]$/g, ''); }
    else if (/^\S/.test(line) && !/^\s*-/.test(line)) inFiles = false;
  }
  return out;
}

function sha512Base64(file) {
  const hash = crypto.createHash('sha512'), fd = fs.openSync(file, 'r'), buf = Buffer.allocUnsafe(1 << 20);
  try { for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return hash.digest('base64');
}

function readAsarFile(asar, archive, relative) {
  try { return asar.extractFile(archive, relative.split('/').join(path.sep)); } catch { return null; }
}

/**
 * Is app.asar internally consistent? Every file in an archive electron-builder packs carries the SHA-256 of its content in the archive's header; this reads each one back and compares.
 * An archive packed while a source file CHANGED SIZE (another build rewriting desktop/agent/agent-core.cjs in a shared checkout) has every file after it shifted: it holds the right names and the
 * wrong bytes, and the installed app dies at start (observed twice, 16 Nov 2026). Returns {checked, bad: [paths]}.
 */
function verifyAsarFiles(asar, archive) {
  // @electron/asar caches an archive's header by PATH: the same path rebuilt in this process (package-agent.mjs builds again after a corrupt archive) would be read with the old header and every file would look wrong
  if (typeof asar.uncache === 'function') asar.uncache(archive);
  const { header } = asar.getRawHeader(archive);
  const bad = [];
  let checked = 0;
  (function walk(node, base) {
    for (const [name, entry] of Object.entries(node.files || {})) {
      const rel = base ? base + '/' + name : name;
      if (entry.files) { walk(entry, rel); continue; }
      if (entry.unpacked || !entry.integrity) continue;
      checked++;
      let ok = false;
      try { const buffer = asar.extractFile(archive, rel.split('/').join(path.sep)); ok = buffer.length === entry.size && crypto.createHash('sha256').update(buffer).digest('hex') === entry.integrity.hash; } catch { ok = false; }
      if (!ok) bad.push(rel);
    }
  })(header, '');
  if (typeof asar.uncache === 'function') asar.uncache(archive);
  return { checked, bad };
}

/**
 * @param {{
 *   dir: string,                          // release/agent (absolute): the folder electron-builder wrote
 *   sourceConfig?: string,                // desktop/agent/cloud-config.json (the founder's file), to see the build is not stale
 *   packageVersion?: string,              // package.json version
 *   requireSigned?: boolean, publisher?: string,
 *   published?: string,                   // the version already published (from the feed or --published)
 *   online?: boolean, fetchImpl?: typeof fetch, allowNoTor?: boolean, runTor?: (file) => {status, stdout},
 *   readSignatures?: Function, asar?: any, readFusesFn?: Function,
 * }} opts
 * @returns {Promise<Array<{id:string, level:string, title:string, detail:string, fix:string}>>}
 */
async function inspectBuild(opts) {
  const out = [];
  const dir = path.resolve(opts.dir);
  const unpacked = path.join(dir, 'win-unpacked'), resources = path.join(unpacked, 'resources');
  const exe = path.join(unpacked, 'AciraAgentic.exe'), archive = path.join(resources, 'app.asar');
  const asar = opts.asar || require(path.join(BROWSER, 'node_modules', '@electron', 'asar'));
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const rel = (p) => path.relative(BROWSER, p).replace(/\\/g, '/');

  // ---- package ----
  if (!fs.existsSync(dir)) return [r('package.folder', 'fail', 'No build folder', rel(dir), 'Build it: node scripts/package-agent.mjs')];
  const installer = fs.readdirSync(dir).find((n) => /^AciraAgenticSetup\.exe$/i.test(n));
  if (!installer) out.push(r('package.installer', 'fail', 'There is no installer (AciraAgenticSetup.exe) in the folder', rel(dir), 'A --dir build makes only the unpacked program. Build without --dir: node scripts/package-agent.mjs'));
  else out.push(r('package.installer', 'pass', 'Installer present', `${installer} ${(fs.statSync(path.join(dir, installer)).size / 1048576).toFixed(1)} MB`));
  if (!fs.existsSync(exe) || !fs.existsSync(archive)) { out.push(r('package.unpacked', 'fail', 'The unpacked program or its app.asar is missing', rel(unpacked), 'Rebuild with package-agent.mjs.')); return out; }
  let pkg = null;
  try { pkg = JSON.parse(readAsarFile(asar, archive, 'package.json').toString('utf8')); } catch { /* reported below */ }
  if (!pkg) { out.push(r('package.asar', 'fail', 'package.json cannot be read out of app.asar', rel(archive))); return out; }
  if (pkg.aciraIdentity !== 'agentic' || pkg.name !== 'acira-agentic') out.push(r('package.identity', 'fail', 'This is not the Acira Agentic build', `name ${pkg.name}, identity ${pkg.aciraIdentity}`, 'Build with package-agent.mjs (ACIRA_BUILD_IDENTITY=agentic).'));
  else out.push(r('package.identity', 'pass', 'Identity is the separate Acira Agentic app', `${pkg.name} ${pkg.version}`));
  {
    const verdict = opts.verifyAsar === false ? null : verifyAsarFiles(asar, archive);
    if (verdict && verdict.bad.length) out.push(r('package.asar', 'fail', 'app.asar is CORRUPT: its files do not match the hashes recorded inside it', `${verdict.bad.length} of ${verdict.checked} files, first: ${verdict.bad.slice(0, 3).join(', ')}`, 'A source file changed while the installer was being packed (another build rewriting a bundle in the same checkout). Rebuild when nothing else is writing to desktop.'));
    else if (verdict) out.push(r('package.asar', 'pass', 'app.asar is intact', `${verdict.checked} files match their recorded hashes`));
  }

  // ---- runtime: the generated bundle, the panel, the import hub and Windows helper are in the archive and in resources (a build from a tree where a generated file was missing starts and then fails at the first use) ----
  {
    const header = (() => { try { if (typeof asar.uncache === 'function') asar.uncache(archive); return asar.getRawHeader(archive).header; } catch { return null; } })();
    const entryOf = (relative) => { let node = header; for (const part of relative.split('/')) { node = node && node.files && node.files[part]; if (!node) return null; } return node; };
    const inArchive = (relative) => (header ? Boolean(entryOf(relative)) : readAsarFile(asar, archive, relative) !== null);
    const missing = RUNTIME_FILES.filter((file) => !inArchive(file));
    if (!fs.existsSync(path.join(resources, 'acira-verify.exe'))) missing.push('resources/acira-verify.exe');
    // the coding-agent adapters (I4): plain files beside app.asar; the manifest names both adapters, and the notices ship with them
    for (const name of ['manifest.json', 'NOTICES.txt']) if (!fs.existsSync(path.join(resources, 'acp-adapters', name))) missing.push(`resources/acp-adapters/${name}`);
    try {
      const adapters = JSON.parse(fs.readFileSync(path.join(resources, 'acp-adapters', 'manifest.json'), 'utf8')).adapters || {};
      for (const id of ['claude', 'codex']) if (!adapters[id]) missing.push(`resources/acp-adapters/manifest.json (adapter ${id})`);
    } catch { /* absent or unreadable: reported above or below as missing */ }
    if (missing.length) out.push(r('package.runtime', 'fail', 'Files the app needs are missing from the build', `missing: ${missing.join(', ')}`, 'Generate them and rebuild: node packages/agent-core/scripts/build.mjs (agent-core.cjs and its PDF worker), the panel bundle (apps/agent-panel), node scripts/build-installer-helper.cjs acira-verify.exe; desktop/** is packaged whole by electron-builder'));
    else {
      const assets = header && entryOf('desktop/agent/panel/assets') && entryOf('desktop/agent/panel/assets').files ? Object.keys(entryOf('desktop/agent/panel/assets').files).filter((name) => /^index-.*\.js$/.test(name)) : [];
      const text = assets.map((name) => (readAsarFile(asar, archive, 'desktop/agent/panel/assets/' + name) || Buffer.alloc(0)).toString('utf8')).join('\n');
      const absent = PANEL_MARKERS.filter(([, marker]) => !text.includes(marker)).map(([what]) => what);
      if (!assets.length) out.push(r('package.runtime', 'fail', 'The panel bundle (desktop/agent/panel/assets/index-*.js) is not in the build', 'no index-*.js', 'Build the panel (npm run build in apps/agent-panel) and rebuild the package'));
      else if (absent.length) out.push(r('package.runtime', 'fail', 'The panel bundle in the build is stale: it lacks features the shell has', `missing in the panel: ${absent.join(', ')}`, 'Rebuild the panel (npm run build in apps/agent-panel; it writes desktop/agent/panel) and then the package'));
      else out.push(r('package.runtime', 'pass', 'Agent runtime, panel, import hub and Windows helper are in the build', `${RUNTIME_FILES.length} files, panel bundle ${assets.join(', ')}`));
    }
  }

  // ---- config ----
  const shippedBuffer = readAsarFile(asar, archive, 'desktop/agent/cloud-config.json');
  if (!shippedBuffer) {
    out.push(r('config.shipped', 'fail', 'The installer ships NO Acira Cloud config: every customer would see "accounts are not set up"', 'desktop/agent/cloud-config.json is not in app.asar', 'Copy desktop/agent/cloud-config.example.json to cloud-config.json, fill in the PUBLIC values (LAUNCH.md section 10) and rebuild.'));
  } else {
    let parsed = null;
    try { parsed = JSON.parse(shippedBuffer.toString('utf8')); } catch { /* below */ }
    if (!parsed) out.push(r('config.shipped', 'fail', 'The shipped cloud-config.json is not valid JSON'));
    else {
      const result = publicConfig.validate(parsed, { shipping: true });
      if (result.problems.length) out.push(r('config.secrets', 'fail', 'The shipped cloud config is not public-only', publicConfig.describe(result).join(' | '), 'Remove the secret, rotate it if it ever left your machine, rebuild. Only public values belong in cloud-config.json.'));
      else out.push(r('config.secrets', 'pass', 'The shipped cloud config holds public values only', 'no secret-looking value, no unknown setting, https only'));
      const missing = ['url', 'anonKey'].filter((k) => !String(parsed[k] || '').trim());
      if (missing.length) out.push(r('config.cloud', 'fail', 'The shipped config has no Acira Cloud address / anon key', `missing: ${missing.join(', ')}`, 'Fill url and anonKey (Supabase project URL and the publishable / anon key).'));
      else out.push(r('config.cloud', 'pass', 'Acira Cloud is configured in the installer', new URL(parsed.url).host));
      if (!String(parsed.phonePageUrl || '').trim()) out.push(r('config.phone', 'warn', 'No phone page address: "From anywhere" phone approval falls back to the local network', '', 'Set phonePageUrl (LAUNCH.md section 9).'));
      if (opts.sourceConfig && fs.existsSync(opts.sourceConfig) && fs.readFileSync(opts.sourceConfig, 'utf8') !== shippedBuffer.toString('utf8')) out.push(r('config.stale', 'fail', 'The config in the installer differs from desktop/agent/cloud-config.json', '', 'The installer was built from an older file. Rebuild.'));
    }
  }

  // ---- legal files and addresses ----
  const legalMissing = ['LICENSE-AGPL-3.0.txt', 'THIRD_PARTY_NOTICES.md', 'SOURCE.txt'].filter((n) => !fs.existsSync(path.join(resources, 'legal', n)));
  if (legalMissing.length) out.push(r('legal.files', 'fail', 'The licence, notices or source offer are not in the installation', `missing in resources/legal: ${legalMissing.join(', ')}`, 'Rebuild with package-agent.mjs (packaging/agent-config.cjs LEGAL_RESOURCES).'));
  else out.push(r('legal.files', 'pass', 'Licence, third-party notices and source offer ship in resources/legal'));
  let cfg = null;
  try { cfg = shippedBuffer ? JSON.parse(shippedBuffer.toString('utf8')) : null; } catch { cfg = null; }
  const need = [['legalTermsUrl', 'Terms of service'], ['legalPrivacyUrl', 'Privacy policy'], ['legalRefundUrl', 'Refund policy']];
  const urls = [];
  for (const [key, label] of need) {
    const v = cfg ? String(cfg[key] || '').trim() : '';
    if (!v) out.push(r(`legal.${key}`, 'fail', `${label} address is not in the shipped config`, key, `Set ${key} in desktop/agent/cloud-config.json: Stripe live mode, card networks and EU/UK consumer law need it.`));
    else if (!publicConfig.publicUrl(v)) out.push(r(`legal.${key}`, 'fail', `${label} address is not an https address`, v.slice(0, 80)));
    else { out.push(r(`legal.${key}`, 'pass', `${label} address`, new URL(v).host + new URL(v).pathname)); urls.push([label, v]); }
  }
  const support = cfg ? (String(cfg.supportEmail || '').trim() || String(cfg.supportUrl || '').trim()) : '';
  if (!support) out.push(r('legal.support', 'fail', 'No support contact (supportEmail or supportUrl) in the shipped config', '', 'People who pay must be able to reach you. Set supportEmail or supportUrl.'));
  else { out.push(r('legal.support', 'pass', 'Support contact set', support.includes('@') ? '(e-mail)' : new URL(support).host)); if (cfg && String(cfg.supportUrl || '').trim() && publicConfig.publicUrl(cfg.supportUrl)) urls.push(['Support page', String(cfg.supportUrl).trim()]); }
  if (!cfg || !String(cfg.sourceCodeUrl || '').trim()) out.push(r('legal.source', 'warn', 'No source-code address (sourceCodeUrl): Settings > About shows a placeholder', '', 'AGPL-3.0 section 6: publish the source of this version (a public repository tag or archive) and set sourceCodeUrl.'));
  else out.push(r('legal.source', 'pass', 'Source-code address set', new URL(cfg.sourceCodeUrl).host));
  if (opts.online && fetchImpl) {
    for (const [label, url] of urls) {
      try {
        const res = await fetchImpl(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(15000) });
        out.push(res.ok ? r(`legal.online.${label}`, 'pass', `${label} answers`, `HTTP ${res.status}`) : r(`legal.online.${label}`, 'fail', `${label} does not answer`, `HTTP ${res.status} ${url}`, 'Publish the page before the launch.'));
      } catch (e) { out.push(r(`legal.online.${label}`, 'fail', `${label} cannot be reached`, `${url}: ${e && e.message}`)); }
    }
  }

  // ---- fuses (read back from the built exe) ----
  try {
    const problems = await (opts.fuseProblemsFn || fuseProblems)(exe, AGENT_WINDOWS);
    if (problems.length) out.push(r('fuses', 'fail', 'The Electron fuses are not the hardened set', describeFuses(problems), 'The build did not burn them: rebuild with package-agent.mjs (packaging/agent-config.cjs). RunAsNode and NODE_OPTIONS on make the exe easy to abuse and to flag as malware.'));
    else out.push(r('fuses', 'pass', 'Electron fuses burned (read back from the exe)', 'RunAsNode off, NODE_OPTIONS off, --inspect off, cookie encryption on, only app.asar loaded and its hash checked'));
  } catch (e) { out.push(r('fuses', 'fail', 'The fuses could not be read from the exe', e && e.message)); }

  // ---- Tor mode (private windows with Tor) ----
  // The engine starts resources/tor/tor.exe directly (never through Node: the RunAsNode fuse is off), and refuses to start a tor.exe or a pluggable transport whose SHA-256 is not the one pinned in
  // desktop/browser-services/tor-engine/tor-version.json (inside app.asar). A build without them, or with a file that does not match, would give a Tor mode that never starts.
  {
    const torDir = path.join(resources, 'tor'), torExe = path.join(torDir, 'tor.exe');
    if (!fs.existsSync(torExe)) {
      out.push(r('tor', opts.allowNoTor ? 'warn' : 'fail', 'Tor mode would not start: resources/tor/tor.exe is not in the installation', 'private windows with Tor would say the Tor engine is missing', 'Build without --skip-tor. If this release leaves Tor windows out on purpose, pass --no-tor-ok.'));
    } else {
      const problems = [];
      let manifest = null;
      try { manifest = JSON.parse(readAsarFile(asar, archive, 'desktop/browser-services/tor-engine/tor-version.json').toString('utf8')); } catch { /* reported below */ }
      const pins = {};
      if (manifest && manifest.files && manifest.files['tor.exe']) {
        pins['tor.exe'] = manifest.files['tor.exe'].sha256;
        for (const [name, entry] of Object.entries((manifest.pluggableTransports && manifest.pluggableTransports.files) || {})) if (name.endsWith('.exe')) pins[name] = entry.sha256;
      } else problems.push('the pinned hashes (tor-engine/tor-version.json) are not inside app.asar');
      for (const [name, sha] of Object.entries(pins)) {
        const file = path.join(torDir, ...name.split('/'));
        if (!fs.existsSync(file)) problems.push(`${name} is missing`);
        else if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== sha) problems.push(`${name} differs from its pinned hash (the engine would refuse to start it)`);
      }
      if (!problems.length) {
        try {
          const ran = (opts.runTor || ((file) => require('node:child_process').spawnSync(file, ['--version'], { timeout: 15000, windowsHide: true, encoding: 'utf8' })))(torExe);
          if (!ran || ran.status !== 0 || !/Tor version/i.test(String(ran.stdout || ''))) problems.push(`tor.exe --version did not answer (exit ${ran && ran.status}${ran && ran.error ? ', ' + ran.error.message : ''})`);
        } catch (e) { problems.push(`tor.exe could not be run: ${e && e.message}`); }
      }
      if (problems.length) out.push(r('tor', 'fail', 'Tor mode would not start', problems.join(' | '), 'Rebuild with package-agent.mjs (it copies the pinned engine from desktop/browser-services/tor-engine/win-x64: node scripts/fetch-tor.mjs fetches it).'));
      else out.push(r('tor', 'pass', 'Tor engine ships and verifies', `tor.exe ${manifest.tor || ''} and its transports match their pinned hashes; tor.exe --version runs`));
    }
  }

  // ---- signatures ----
  let signedNow = false;
  try {
    const files = [exe, path.join(resources, 'acira-verify.exe'), ...(installer ? [path.join(dir, installer)] : [])];
    const sig = inspectSignatures(files, { publisher: opts.publisher || '', rehearsal: false, read: opts.readSignatures });
    const unsigned = sig.entries.filter((e) => e.status === 'NotSigned');
    const bad = sig.problems.filter((p) => !/is not signed\.$/.test(p));
    if (bad.length) out.push(r('signed', 'fail', 'The signature is wrong', bad.join(' | '), 'A signature that is invalid, untrusted, foreign or without a timestamp is worse than none: re-sign (docs/launch/CODE_SIGNING.md).'));
    else if (unsigned.length) out.push(r('signed', opts.requireSigned ? 'fail' : 'warn', 'NOT SIGNED: Windows SmartScreen and Edge will warn every person who downloads it', unsigned.map((e) => path.basename(e.file)).join(', '), 'Configure a certificate (CSC_LINK + CSC_KEY_PASSWORD, ACIRA_SIGN=azure or ACIRA_SIGN_COMMAND, with ACIRA_PUBLISHER_NAME) and rebuild. Do not ship unsigned to customers.'));
    else out.push(r('signed', 'pass', 'Signed and trusted', sig.lines.slice(0, 3).join(' | ')));
    signedNow = sig.entries.length > 0 && !unsigned.length && !bad.length;
  } catch (e) { out.push(r('signed', opts.requireSigned ? 'fail' : 'warn', 'Signatures could not be read', e && e.message)); }

  // ---- update feed ----
  const updateYml = path.join(resources, 'app-update.yml');
  let feedUrl = '';
  if (!fs.existsSync(updateYml)) out.push(r('feed.named', 'fail', 'No update feed: installed copies will never update', 'resources/app-update.yml is missing', 'Set "url" in packaging/agent-feed.json or "feedUrl" in desktop/agent/cloud-config.json (or pass --feed) and rebuild.'));
  else {
    const yml = parseYml(fs.readFileSync(updateYml, 'utf8'));
    feedUrl = yml.url || '';
    let u = null; try { u = new URL(feedUrl); } catch { /* below */ }
    if (!u || u.protocol !== 'https:') out.push(r('feed.named', 'fail', 'The update feed is not an https address', feedUrl || '(none)', 'Updates are fetched over https only.'));
    else if (PRODUCT_FEED.test(u.hostname) || PRODUCT_FEED.test(u.pathname)) out.push(r('feed.named', 'fail', 'The update feed is Acira Browser\'s own: it would offer the OTHER product\'s installer', u.href, 'Use your own feed (packaging/agent-feed.json).'));
    else out.push(r('feed.named', 'pass', 'Update feed named', u.href));
    if (signedNow && !yml.publisherName && !/publisherName/.test(fs.readFileSync(updateYml, 'utf8'))) out.push(r('feed.publisher', 'warn', 'Signed build, but app-update.yml names no publisher: updates are not checked against the certificate', '', 'verifyUpdateCodeSignature needs the publisher in app-update.yml: build with signing configured (signing-config.cjs sets it).'));
    else if (signedNow) out.push(r('feed.publisher', 'pass', 'Installed copies verify the publisher of every update'));
  }
  const channelDoc = ['beta.yml', 'latest.yml'].find((n) => fs.existsSync(path.join(dir, n)));
  if (!channelDoc) out.push(r('feed.documents', 'fail', 'No beta.yml / latest.yml next to the installer', rel(dir), 'Publish those, the installer and its .blockmap at the feed. Build without --dir and with a feed.'));
  else if (installer) {
    const doc = parseYml(fs.readFileSync(path.join(dir, channelDoc), 'utf8'));
    const file = path.join(dir, installer), actualSize = fs.statSync(file).size;
    const entry = doc.files.find((f) => f.url === installer) || doc.files[0] || {};
    const problems = [];
    if ((doc.path || entry.url) !== installer) problems.push(`it names ${doc.path || entry.url} instead of ${installer}`);
    if (entry.size && Number(entry.size) !== actualSize) problems.push(`size ${entry.size} vs the installer's ${actualSize}`);
    const actual = sha512Base64(file);
    if ((doc.sha512 || entry.sha512) && (doc.sha512 || entry.sha512) !== actual) problems.push('sha512 differs from the installer');
    if (!(doc.sha512 || entry.sha512)) problems.push('no sha512');
    if (problems.length) out.push(r('feed.documents', 'fail', `${channelDoc} does not match the installer`, problems.join('; '), 'Rebuild, and publish the .yml, the installer and the .blockmap together.'));
    else out.push(r('feed.documents', 'pass', `${channelDoc} matches the installer`, `version ${doc.version}, sha512 verified`));
    if (doc.version && pkg.version && doc.version !== pkg.version) out.push(r('feed.version', 'fail', `${channelDoc} says version ${doc.version}, the program is ${pkg.version}`));
    if (fs.existsSync(path.join(dir, installer + '.blockmap'))) out.push(r('feed.blockmap', 'pass', 'Blockmap present (differential updates)'));
    else out.push(r('feed.blockmap', 'warn', 'No .blockmap next to the installer: every update downloads the whole installer'));
  }

  // ---- version ----
  const builtVersion = String(pkg.version || '');
  if (opts.packageVersion && builtVersion !== opts.packageVersion) out.push(r('version.stale', 'fail', 'The built version is not the version in package.json', `built ${builtVersion}, package.json ${opts.packageVersion}`, 'The folder is from an older build. Rebuild.'));
  else out.push(r('version.built', 'pass', 'Built version', builtVersion));
  let published = opts.published || '';
  if (!published && opts.online && fetchImpl && feedUrl) {
    for (const name of ['beta.yml', 'latest.yml']) {
      try {
        const res = await fetchImpl(new URL(name, feedUrl).href, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
        if (res.ok) { const doc = parseYml(await res.text()); if (doc.version) { published = doc.version; break; } }
      } catch { /* the feed may not exist yet */ }
    }
  }
  if (published) {
    if (compareVersions(builtVersion, published) > 0) out.push(r('version.bumped', 'pass', `Version bumped: ${builtVersion} is newer than the published ${published}`));
    else out.push(r('version.bumped', 'fail', `Version NOT bumped: ${builtVersion} is not newer than the published ${published}`, '', 'Installed copies only update to a HIGHER version. Raise "version" in package.json and rebuild.'));
  } else out.push(r('version.bumped', opts.online ? 'warn' : 'skip', 'The published version is not known, so "bumped" cannot be confirmed', opts.online ? 'the feed does not answer yet (a first release is fine)' : 'run with --online (reads your feed) or --published <version>', ''));
  return out;
}

const ICON = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', skip: 'skip' };
function format(results) {
  return results.map((x) => `${ICON[x.level].padEnd(4)}  ${x.title}${x.detail ? `\n        ${x.detail}` : ''}${x.fix && x.level !== 'pass' ? `\n        -> ${x.fix}` : ''}`).join('\n');
}

module.exports = { inspectBuild, format, compareVersions, parseYml, sha512Base64, verifyAsarFiles, r, RUNTIME_FILES, PANEL_MARKERS };
