'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > About (launch audit PL-16): what this program is, under which licence it is distributed, where its source code and third-party notices are, and where the legal and support pages of
// this release are. Two shell channels, both answered here:
//   about.info                      -> { name, version, packaged, platform, arch, engine:{electron, chrome}, license:{id, name, url}, files:{license, notices, source}, links:{terms, privacy, refund, support, supportEmail, source} }
//   about.openLegal {which}         -> { ok:true } | { ok:false, message }   opens the licence text, the third-party notices or the source offer with the system's own viewer
// The links come from the release's PUBLIC config (public-config.cjs aboutLinks): null until the founder fills them in (the panel then says so instead of showing a dead link). The three
// files ship with every installer in resources/legal (packaging/agent-config.cjs LEGAL_RESOURCES); in a development checkout they are read from where they live in the repository.
const fs = require('node:fs');
const path = require('node:path');
/* a development checkout's root (desktop/agent/ sits two folders under it); an installed app takes its files from resources/legal */
const checkout = () => path.dirname(path.dirname(__dirname));

const LICENSE = Object.freeze({ id: 'AGPL-3.0-only', name: 'GNU Affero General Public License, version 3 only', url: 'https://www.gnu.org/licenses/agpl-3.0.html' });
/** which -> [file in resources/legal, path in a development checkout relative to apps/acira-browser] */
const FILES = Object.freeze({
  license: ['LICENSE-AGPL-3.0.txt', 'LICENSE'],
  notices: ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
  source: ['SOURCE.txt', path.join('packaging', 'legal', 'SOURCE.txt')],
});
/** BLD-1 item 2: the browser UI (dist) and the agent UI (panel) built more than this far apart read as "mixed". */
const BUILD_MIXED_MS = 5 * 60 * 1000;
const EMPTY_LINKS = Object.freeze({ terms: null, privacy: null, refund: null, support: null, supportEmail: null, source: null });

/**
 * @param {{
 *   app: { getVersion(): string, isPackaged: boolean },
 *   shell: { openPath(file: string): Promise<string> | string },
 *   links?: () => Record<string, string | null>,     // cloudAuth.aboutLinks
 *   resourcesPath?: string,                           // process.resourcesPath of an installed build
 *   devRoot?: string,                                  // apps/acira-browser of a checkout
 *   fsApi?: typeof fs, versions?: Record<string, string>, platform?: string, arch?: string,
 *   log?: (...args: unknown[]) => void,
 * }} opts
 */
function createAbout(opts) {
  const fsApi = opts.fsApi || fs;
  const log = opts.log || (() => {});
  const root = opts.app.isPackaged ? path.join(opts.resourcesPath || process.resourcesPath || '', 'legal') : null;
  const fileFor = (which) => {
    const entry = FILES[which];
    if (!entry) return null;
    return root ? path.join(root, entry[0]) : path.join(opts.devRoot || checkout(), entry[1]);
  };
  const exists = (file) => { try { return Boolean(file) && fsApi.statSync(file).isFile(); } catch { return false; } };
  const versions = opts.versions || process.versions;
  const appRoot = opts.devRoot || checkout();

  /** The commit this program was built from: a build stamp or SNAPSHOT_COMMIT.txt at the app root, else the checkout's HEAD (read from .git, nothing is spawned). '' when unknown. */
  function commitOf() {
    const read = (file) => { try { return String(fsApi.readFileSync(file, 'utf8')).trim(); } catch { return ''; } };
    try { const stamp = JSON.parse(read(path.join(appRoot, 'build-stamp.json')) || '{}'); if (stamp && /^[0-9a-f]{7,40}$/i.test(String(stamp.commit || ''))) return String(stamp.commit).slice(0, 8); } catch { /* no stamp */ }
    const snap = read(path.join(appRoot, 'SNAPSHOT_COMMIT.txt'));
    if (/^[0-9a-f]{7,40}$/i.test(snap)) return snap.slice(0, 8);
    let dir = appRoot;
    for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
      let gitDir = path.join(dir, '.git');
      try {
        const st = fsApi.statSync(gitDir);
        if (st.isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(read(gitDir)); if (!m) continue; gitDir = path.resolve(dir, m[1].trim()); }
      } catch { continue; }
      const head = read(path.join(gitDir, 'HEAD'));
      if (/^[0-9a-f]{40}$/i.test(head)) return head.slice(0, 8);
      const ref = /^ref:\s*(\S+)/.exec(head);
      if (!ref) return '';
      const loose = read(path.join(gitDir, ref[1]));
      if (/^[0-9a-f]{40}$/i.test(loose)) return loose.slice(0, 8);
      for (const line of read(path.join(gitDir, 'packed-refs')).split(/\r?\n/)) { const [sha, name] = line.split(' '); if (name === ref[1] && /^[0-9a-f]{40}$/i.test(sha)) return sha.slice(0, 8); }
      return '';
    }
    return '';
  }

  /** The product's version. A development launch reports Electron's own number as the app's (`electron .`), which reads as a bug beside the engine line: the package's version is used then. */
  function productVersion() {
    const reported = String(opts.app.getVersion() || '');
    if (reported && reported !== String(versions.electron || '')) return reported;
    try { const pkg = JSON.parse(String(fsApi.readFileSync(path.join(appRoot, 'package.json'), 'utf8'))); if (pkg && typeof pkg.version === 'string' && pkg.version) return require('./build-version.cjs').agenticVersion(pkg.version); } catch { /* keep what the app says */ }
    return reported;
  }

  /** BLD-1 item 2: {commit, chromeBuiltAt, panelBuiltAt, mixed}. The two times are the files' own: the browser UI's dist/index.html and the agent UI's panel/index.html. */
  function buildStamp() {
    const timeOf = (rel) => { try { const st = fsApi.statSync(path.join(appRoot, rel)); return st.isFile() ? Math.round(st.mtimeMs) : 0; } catch { return 0; } };
    const chrome = timeOf(path.join('dist', 'index.html')), panel = timeOf(path.join('desktop', 'agent', 'panel', 'index.html'));
    const mixed = chrome > 0 && panel > 0 ? { older: chrome < panel ? 'browser' : 'agent', apart: Math.abs(chrome - panel) > BUILD_MIXED_MS } : null;
    return {
      commit: commitOf(),
      chromeBuiltAt: chrome ? new Date(chrome).toISOString() : '',
      panelBuiltAt: panel ? new Date(panel).toISOString() : '',
      mixed: mixed && mixed.apart ? mixed.older : '',
    };
  }

  function info() {
    let links = EMPTY_LINKS;
    try { links = { ...EMPTY_LINKS, ...(opts.links ? opts.links() : {}) }; } catch { /* no config: every link stays null */ }
    return {
      name: 'Acira Agentic',
      version: productVersion(),
      packaged: Boolean(opts.app.isPackaged),
      platform: opts.platform || process.platform,
      arch: opts.arch || process.arch,
      engine: { electron: String(versions.electron || ''), chrome: String(versions.chrome || '') },
      license: LICENSE,
      files: { license: exists(fileFor('license')), notices: exists(fileFor('notices')), source: exists(fileFor('source')) },
      links,
      build: buildStamp(),
    };
  }

  async function openLegal(payload) {
    const which = payload && typeof payload === 'object' ? payload.which : payload;
    if (typeof which !== 'string' || !Object.prototype.hasOwnProperty.call(FILES, which)) return { ok: false, message: 'That document is not available.' };
    const file = fileFor(which);
    if (!exists(file)) return { ok: false, message: 'That document is not in this installation. The licence text is at the address shown in About.' };
    try {
      const problem = await opts.shell.openPath(file);
      if (problem) { log('about: openPath failed:', problem); return { ok: false, message: 'Windows could not open that document. It is in the Acira folder, in resources\\legal.' }; }
      return { ok: true };
    } catch (error) {
      log('about: openPath threw:', error && error.message);
      return { ok: false, message: 'Windows could not open that document.' };
    }
  }

  return { info, openLegal, fileFor, FILES: Object.keys(FILES) };
}

module.exports = { createAbout, LICENSE, FILES, BUILD_MIXED_MS };
