// The main process ships as ONE bundle (desktop/main.cjs) instead of ~130 files with the same libraries copied into several of them.
// Fewer files to find, read and compile at start, and one copy of each dependency. Both release builds use this.
import fs from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {build as esbuild, transform as esbuildTransform} from 'esbuild';
import {isRelease, releaseDefines, stripTestSwitches} from '../packages/agent-core/scripts/release-options.mjs';
import {oneByteSource, oneByteFile, LATIN1} from './one-byte-source.mjs';
import {agentMessagesEsbuild, agentPrefixes, diskReader, splitCatalog, writeAgentCatalogs} from './agent-messages.mjs';

/** Never bundled: Electron itself, and packages the product loads by path or ships as their own file. */
export const EXTERNAL = ['electron', 'electron-chrome-extensions'];

/** A worker-thread script the bundle starts by path: built as a second bundle beside main.cjs (bundleDesktop), so it is not in PATH_LOADED. */
export const WORKER_ENTRY = 'desktop/browser-services/filter-engine-worker.cjs';
/** 14.7: the profile database's whole-file work (the start-up check, the daily copy) runs on this worker thread (desktop/database-jobs.cjs); like the filter engine's
 *  worker it is its own small bundle beside main.cjs, with database.cjs inlined. */
export const DATABASE_WORKER_ENTRY = 'desktop/database-worker.cjs';

/** R4-37: Acira no longer registers Ghostery's cosmetic preload (content-filter-preload.cjs feeds the engine), so the release does not ship
 *  @ghostery/adblocker-electron-preload. The blocker library still resolves that package's path when it loads (preload_path.js, used only by its
 *  own enableBlockingInSession, which Acira never calls); in the bundle that path is a fixed empty string instead of a require.resolve. */
export function ghosteryPreloadPathStub() {
  return {name: 'ghostery-preload-path-stub', setup(build) {
    build.onResolve({filter: /^\.\/preload_path(?:\.js)?$/}, args => args.importer.replaceAll('\\', '/').includes('/@ghostery/adblocker-electron/') ? {path: 'ghostery-preload-path', namespace: 'acira-stub'} : undefined);
    build.onLoad({filter: /.*/, namespace: 'acira-stub'}, () => ({contents: "exports.PRELOAD_PATH='';", loader: 'js'}));
  }};
}

/**
 * Files the main process opens by path (preload scripts for sandboxed pages and dialogs, a page template). They are not require()d,
 * so they cannot be bundled; each is copied as it is, to the same place under desktop/ that the source expects.
 * Data files read by path are copied by the release builds themselves (annoyance lists, Reader assets, filter lists) and listed in DATA_LOADED.
 */
export const PATH_LOADED = [
  'desktop/dialog-preload.cjs',
  'desktop/share-preload.cjs',
  'desktop/page-input-preload.cjs',
  'desktop/preload.cjs',
  'desktop/browser-services/content-filter-preload.cjs',
  'desktop/browser-services/passkey-test-stub-preload.cjs',
  'desktop/browser-services/chrome-identity-preload.cjs',
  'desktop/browser-services/tor-identity.cjs',
  'desktop/browser-services/sign-in-beacons.cjs',
  'desktop/browser-services/permission-state-preload.cjs',
  'desktop/browser-services/user-scripts-preload.cjs',
  'desktop/browser-services/side-panel-frame.html',
  'desktop/browser-services/side-panel-frame-preload.cjs',
  'desktop/side-panel-sites-frame.html',
  'desktop/side-panel-sites-frame-preload.cjs',
  'desktop/browser-services/secured-notification-preload.cjs',
  'desktop/browser-services/site-notification-preload.cjs',   // 14.3: a page's notifications to Acira's own panel
  'desktop/browser-services/site-notification-worker-preload.cjs',   // 14.3: a service worker's notifications (type 'service-worker')
  'desktop/browser-services/media-session-preload.cjs',   // Beta 14 N: the page's media-key handlers, for the now-playing card's Previous / Next
  'desktop/devtools-divider.html',   // Beta 14 V: the divider between a page and its docked Developer tools
  'desktop/devtools-divider-preload.cjs',
  'desktop/rewind/peek-frame.html',
  'desktop/rewind/peek-frame-preload.cjs',
  'desktop/screenshot-layer.html',   // Beta 14 R: the area picker of the page screenshot, and its preload
  'desktop/screenshot-layer-preload.cjs',
  /* 15.1: the screenshot editor's page, its script and sums, and its bridge (desktop/shot-editor.cjs) */ 'desktop/shot-editor.html', 'desktop/shot-editor.js', 'desktop/shot-editor-core.js', 'desktop/shot-picker.js', 'desktop/shot-editor-preload.cjs', /* and the process that reads a picture's text on a Mac (desktop/shot-text.cjs) */ 'desktop/shot-text-worker.cjs',
  'desktop/tab-card.html',
  'desktop/zap-layer.html',   // Beta 14 S, Zap: the picker's layer above the page, and the page side that picks and hides
  'desktop/zap-layer-preload.cjs',
  'desktop/tab-card-preload.cjs',
  'desktop/swipe-nav.html',
  'desktop/season-overlay.html',   // Noël, Snowfall over the whole window: the click-through snow window above the page, its script (built from src/season/winter/overlay.ts) and its preload
  'desktop/season-overlay.js',
  'desktop/season-overlay-preload.cjs',
  'desktop/swipe-nav-preload.cjs',
  'desktop/site-prompt.html',
  'desktop/site-prompt-preload.cjs',
  'desktop/browser-services/js-dialog-preload.cjs',
  'desktop/browser-services/capture-tracker-preload.cjs',
  'desktop/passwords/page-preload.cjs',
  'desktop/passwords/prompt-frame.html',
  'desktop/passwords/prompt-frame-preload.cjs',
  'desktop/browser-services/protected-media-preload.cjs',
  'desktop/browser-services/search-preview-preload.cjs',
  'desktop/browser-services/de-amp-preload.cjs',
  'desktop/browser-services/extension-compat.json',
  // Acira's agent (off until the person turns it on): the pages and preloads of its own views, opened by path only once it is on
  'desktop/agent/panel-preload.cjs',
  'desktop/agent/quick-ask.html',
  'desktop/agent/quick-ask-preload.cjs',
  'desktop/agent/glow/glow.html',
  'desktop/agent/glow/light.html',
  'desktop/agent/glow/glow-preload.cjs',
  'desktop/agent/panel-fallback/index.html',
  'desktop/agent/panel-fallback/fallback.js',
];

/** Read by path, copied by the release builds (see release-build*.mjs) or built separately; tests/release-desktop-bundle.test.mjs checks the list is complete. */
export const DATA_LOADED = [
  'desktop/ui-preload.cjs', // built from ui-preload-entry.cjs
  // Acira's agent: built by the release builds (scripts/release-agent.mjs); the main bundle opens them by path once the agent is on
  'desktop/agent/agent-core.cjs', 'desktop/agent/agent-core-pdf-worker.cjs', 'desktop/agent/panel', 'desktop/agent/phone', 'desktop/agent/glow',
  'desktop/agent/modules.cjs', 'desktop/agent/messages', // the agent's main-process code as one bundle, and its messages (13 languages): made by bundleAgent, read only when the agent is turned on
  'desktop/agent/panel-fallback', // the folder of the two files above
  'desktop/agent/cloud-config.json', // optional, a build's own settings file: never in the repository
  'desktop/agent/safety-report.json', // optional, written by the safety run
  '.env.local', 'docs/security/safety-report.json', // development checkouts only: agent-main.cjs reads neither in an installed app
  'desktop/browser-services/autoconsent-preload.cjs', // built from autoconsent-preload-entry.cjs (the entry only: DuckDuckGo's autoconsent is the file below)
  'desktop/browser-services/frame-start-preload.cjs', // built from frame-start-preload-entry.cjs (zap, scriptlets, farbling, store bar, passkey guard, page risk, and on macOS the picture-in-picture signal and Mac passkeys, as ONE preload)
  'desktop/browser-services/autoconsent-library.js', // DuckDuckGo's autoconsent, built beside the preload by bundleAnswerPreload and handed to a frame that finds a consent tool (optional-filtering.cjs)
  'desktop/native/build/mac-material.node', // compiled and copied by copyMacMaterial on macOS
  'desktop/browser-services/annoyance-lists', 'desktop/browser-services/helium-annoyances.txt',
  'desktop/browser-services/vendor/readability/Readability.js', 'desktop/browser-services/vendor/dompurify/purify.min.js',
  'dist', 'resources/filters', 'preview-manifest.json', // dist/resources: next to desktop/ in the app; the manifest is a development-only extra
  'desktop/browser-services/tor-engine/win-x64/tor.exe', // extraResources puts it at resources/tor/tor.exe; this path is the development fallback
  'desktop/browser-services/tor-engine/win-x64/pluggable_transports', // bridge clients: resources/tor/pluggable_transports in the app; development fallback
  'scripts/fetch-tor.mjs', // development builds only (tor-engine.cjs repairDevEngine); installed apps ship tor.exe instead
  'desktop/browser-services/filter-engine-worker.cjs', // built by bundleDesktop beside main.cjs (WORKER_ENTRY): the filter engine's compile thread
  'desktop/database-worker.cjs', // built by bundleDesktop beside main.cjs (DATABASE_WORKER_ENTRY): the database's start-up check and daily copy, off the main thread
  'desktop/main.cjs', // the bundle itself; web-apps.cjs names it only in development launch arguments
  'package.json', // the app's own, written by each release build (electron-builder: packed with its metadata); build-identity.cjs reads it beside the running app
];

/**
 * Every module in the bundle shares one __dirname, so a file in desktop/browser-services/ that says __dirname would look beside the
 * bundle. Each module's __dirname is rewritten to the folder its source lives in, so paths like join(__dirname,'annoyance-lists') keep working.
 */
export function rewriteDirname(relative, text, base = 'desktop') {
  if (!relative.startsWith('desktop/') || !text.includes('__dirname')) return text;
  // `base` is the folder the bundle itself sits in (desktop/ for main.cjs, desktop/agent/ for the agent's bundle): each module's __dirname is its source folder, seen from there
  const folder = path.posix.relative(base, path.posix.dirname(relative));
  if (folder === '') return text;
  return text.replace(/\b__dirname\b/g, `require('node:path').join(__dirname,${JSON.stringify(folder)})`);
}

/** The main process asks for desktop/runtime.cjs (the reducer, built from src/runtime/core.ts) and desktop/i18n.cjs: in the bundle they are simply those sources.
 *  EXACT: only the request that resolves to desktop/runtime.cjs (or desktop/i18n.cjs) is aliased, whichever folder asks for it ('./runtime.cjs' from desktop/, '../runtime.cjs' from
 *  desktop/browser-services/). A same-named file elsewhere is not: ext-api/runtime.cjs (the chrome.runtime package) was once swallowed by a filter on the bare file name, so the
 *  packaged apps got the reducer where the package should be, and no extension API package installed (13.8). */
export function runtimeAlias(root) {
  // Compared as real paths: esbuild hands a plugin the REAL folder of the importer, and a checkout reached through a link (a Mac's /tmp, a Windows junction) must not turn the alias off.
  const real = folder => { try { return realpathSync.native(folder); } catch { return path.resolve(folder); } };
  const same = (a, b) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const aliases = [['runtime.cjs', path.join(root, 'src/runtime/core.ts'), /^(?:\.{1,2}\/)+runtime\.cjs$/], ['i18n.cjs', path.join(root, 'src/i18n/main.ts'), /^(?:\.{1,2}\/)+i18n\.cjs$/]];
  return {name: 'runtime-from-source', setup(build) {
    for (const [name, to, filter] of aliases) {
      build.onResolve({filter}, args => {
        const folder = args.resolveDir || (args.importer ? path.dirname(args.importer) : '');
        return folder && same(path.resolve(real(folder), args.path), path.join(real(path.join(root, 'desktop')), name)) ? {path: to} : undefined;
      });
    }
  }};
}

/** For the working-tree build: desktop sources are read from disk with __dirname rewritten. */
export function workingTreeSource(root, base = 'desktop') {
  return {name: 'desktop-working-tree', setup(build) {
    build.onLoad({filter: /\.cjs$/}, async args => {
      const relative = path.relative(root, args.path).replaceAll('\\', '/');
      if (!relative.startsWith('desktop/')) return undefined;
      return {contents: rewriteDirname(relative, await fs.readFile(args.path, 'utf8'), base), loader: 'js', resolveDir: path.dirname(args.path)};
    });
  }};
}

/** Memory: the catalogs of the twelve other languages are 5.9 MB of text in the bundle, kept by V8 for as long as the process lives although a person uses at most one
 *  (src/i18n/main.ts builds a catalog the first time its language is in use). Here each is stored brotli-compressed (about 1 MB together) and unpacked at that moment:
 *  the same object comes out (tests/release-desktop-bundle.test.mjs). English stays plain: it is built at start and is the fallback. */
/** The expression that gives a JSON text back from its brotli-compressed form. */
function unpack(json) {
  const packed = zlib.brotliCompressSync(Buffer.from(json, 'utf8'), {params: {[zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: json.length}});
  return `JSON.parse(require('node:zlib').brotliDecompressSync(Buffer.from(${JSON.stringify(packed.toString('base64'))}, 'base64')).toString('utf8'))`;
}
export const PACKED_CATALOG = /[\\/]src[\\/]i18n[\\/](?:es|fr|de|pt-BR|it|ja|zh-CN|ar|tr|ru|ko|hi)\.json$/;
export function packedCatalogs(read = diskReader()) {
  return {name: 'packed-catalogs', setup(build) {
    // the browser's ids only: the agent's messages are files of their own (scripts/agent-messages.mjs), read when the agent is turned on
    const prefixes = agentPrefixes(read);
    build.onLoad({filter: PACKED_CATALOG}, async args => {
      const json = JSON.stringify(splitCatalog(JSON.parse(await fs.readFile(args.path, 'utf8')), prefixes).base);
      return {contents: `module.exports = ${unpack(json)};`, loader: 'js'};
    });
  }};
}

/** 14.9: the agent is NOT in main.cjs. desktop/agent/modules.cjs (the one file the gate, desktop/agent-gate.cjs, reaches the agent through) is a file of its own beside the bundle, bundled by
 *  bundleAgent below and read only when the agent is turned on: here its require stays a plain require. */
export const AGENT_ENTRY = 'desktop/agent/modules.cjs';
export const AGENT_SHARED_TABLE = 'desktop/agent-shared.cjs';
export const AGENT_MESSAGES_DIR = 'desktop/agent/messages';
export function agentOutOfMain() {
  return {name: 'agent-out-of-main', setup(build) {
    build.onResolve({filter: /^\.\/agent\/modules\.cjs$/}, args => /[\\/]desktop[\\/][^\\/]+\.cjs$/.test(args.importer) ? {path: './agent/modules.cjs', external: true} : undefined);  // from main.cjs, the gate and the dev-tools dock (all in desktop/)
  }};
}

/** The keys of desktop/agent-shared.cjs (the browser modules the agent shares with it), from its source text. */
export function sharedModuleKeys(text) {
  return new Set([...text.matchAll(/^\s*'([^']+\.cjs)'\s*:\s*\(\)\s*=>/gm)].map(match => match[1]));
}

/** For the agent's bundle: a browser module that main.cjs holds (so it holds the browser's state) is NOT bundled a second time; the agent's require of it is answered from the table the gate gives
 *  it (desktop/agent-shared.cjs). A browser module the agent reaches that the table does not list stops the build. `mainInputs` are the paths main.cjs's bundle was made from (its metafile). */
export function agentSharedModules({root, shared, mainInputs}) {
  const main = new Set(mainInputs.map(item => String(item).replaceAll('\\', '/')));
  return {name: 'agent-shared-modules', setup(build) {
    build.onResolve({filter: /^\.{1,2}\//}, async args => {
      if (args.pluginData?.agentShared) return undefined;
      const found = await build.resolve(args.path, {kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, namespace: args.namespace, pluginData: {agentShared: true}});
      if (found.errors.length || found.external || found.namespace !== 'file') return found.errors.length ? {errors: found.errors} : found;
      const relative = path.relative(root, found.path).replaceAll('\\', '/');
      if (relative.startsWith('desktop/') && !relative.startsWith('desktop/agent/') && main.has(relative)) {
        const key = relative.slice('desktop/'.length);
        if (!shared.has(key)) return {errors: [{text: `The agent reaches ${relative}, which main.cjs holds: list it in ${AGENT_SHARED_TABLE} so the agent shares the browser's copy.`}]};
        return {path: key, namespace: 'acira-shared'};
      }
      return found;
    });
    build.onLoad({filter: /.*/, namespace: 'acira-shared'}, args => ({contents: `module.exports = globalThis[Symbol.for('acira.agent.shared')][${JSON.stringify(args.path)}]();`, loader: 'js'}));
  }};
}

/** The agent's main-process code as ONE bundle at desktop/agent/modules.cjs, and its messages (13 languages) as files beside it. `plugins` are the ones the release build gave bundleDesktop (committed-tree sources),
 *  `mainInputs` the paths of main.cjs's bundle (bundleDesktop's `metafile.inputs`), `read` how the tree's files are read. Returns esbuild's result. */
export async function bundleAgent({root, output, plugins, mainInputs, read = diskReader(root), minify = isRelease() ? RELEASE_AGENT_MINIFY : MAIN_MINIFY}) {
  const shared = sharedModuleKeys(read(AGENT_SHARED_TABLE));
  // HARDEN2: the RELEASE form is made in two passes. Pass 1 bundles as written (no minifying, QA defines applied); the bundle's TEXT then loses every read of a test-only switch (also through an `env` alias:
  // the overlay plugins serve the committed text, so the switches are removed from the bundle and not from a file on disk), and pass 2 minifies it fully (white space, syntax and identifiers: dead branches
  // and names go). No source map is made for it: a map of pass 2 would describe a text that exists nowhere else. The development and test forms are unchanged.
  const releaseForm = minify === RELEASE_AGENT_MINIFY;
  const result = await esbuild({
    ...(releaseForm ? {legalComments: 'eof', define: releaseDefines()} : minify), absWorkingDir: root, entryPoints: [path.join(root, AGENT_ENTRY)], outfile: path.join(output, AGENT_ENTRY),
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: EXTERNAL, sourcemap: releaseForm ? false : 'external', sourcesContent: true, metafile: true, logLevel: 'silent',
    plugins: [agentSharedModules({root, shared, mainInputs: Array.isArray(mainInputs) ? mainInputs : Object.keys(mainInputs)}), ghosteryPreloadPathStub(), oneSuffixList(), ...(plugins || [])],
  });
  const file = path.join(output, AGENT_ENTRY);
  if (releaseForm) {
    const out = await esbuildTransform(stripTestSwitches(await fs.readFile(file, 'utf8')), {minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: true, keepNames: false, legalComments: 'eof', loader: 'js', format: 'cjs', target: 'node22'});
    await fs.writeFile(file, out.code);
  }
  await fs.writeFile(file, oneByteSource(await fs.readFile(file, 'utf8')));
  if (!releaseForm) {
    await fs.mkdir(path.join(output, 'sourcemaps'), {recursive: true});
    await fs.rename(`${file}.map`, path.join(output, 'sourcemaps/agent-modules.cjs.map'));
  }
  writeAgentCatalogs(path.join(output, AGENT_MESSAGES_DIR), read);
  return result;
}

/** 14.7 (RAM): the cookie-banner rules (DuckDuckGo's compact-rules.json, about 480 KB) were an object written out in the bundle: that much text kept for the life of
 *  main, and its parsed form kept as well. In the built app the module is a FUNCTION that unpacks a fresh copy from about 100 KB of brotli; autoconsent-rules.cjs keeps
 *  the few rules every page needs, the others as bytes (autoconsent-prefilter.cjs packRules), and lets the copy go. The rules are the same, value for value. */
export const PACKED_RULES = /[\\/]@duckduckgo[\\/]autoconsent[\\/]rules[\\/]compact-rules\.json$/;
export function packedRules() {
  return {name: 'packed-rules', setup(build) {
    build.onLoad({filter: PACKED_RULES}, async args => {
      const json = JSON.stringify(JSON.parse(await fs.readFile(args.path, 'utf8')));
      return {contents: `module.exports = () => ${unpack(json)};`, loader: 'js'};
    });
  }};
}

/** 14.7 (RAM): ONE public-suffix library in main. Acira asks tldts; the blocker library asks tldts-experimental, a second copy of the suffix list in another form
 *  (about 130 KB of text and its tables). In the bundle the blocker's import goes to tldts, the exact one (the same functions; asked about every host in the shipped
 *  filter lists the two give the same answers). Acira's own code is unchanged: password and passkey origin checks keep the exact library. */
export function oneSuffixList() {
  return {name: 'one-suffix-list', setup(build) {
    build.onResolve({filter: /^tldts-experimental$/}, args => build.resolve('tldts', {kind: args.kind, importer: args.importer, resolveDir: args.resolveDir}));
  }};
}

/** Where the Chrome extension API work packages live. ext-api/_packages.cjs lists them by literal name so this bundle follows them (a folder read at run time is invisible to a bundler:
 *  until 13.8 the packaged Mac and Windows apps shipped none of them, silently). */
export const EXT_API_DIR = 'desktop/browser-services/ext-api';

/** The package files among repository paths (the loader's rule, ext-api/index.cjs loadPackages): top-level .cjs files of the folder, except index.cjs and names starting with '_'. */
export function extApiPackageFiles(paths) {
  const prefix = EXT_API_DIR + '/';
  return paths.map(item => String(item).replaceAll('\\', '/')).filter(item => item.startsWith(prefix) && !item.slice(prefix.length).includes('/')).map(item => item.slice(prefix.length))
    .filter(name => name.endsWith('.cjs') && name !== 'index.cjs' && !name.startsWith('_')).sort();
}

/** Throws unless the bundle carries every package file, the list that loads them (so `files.length + 1` files are expected), and each package file BOUND to the right module. `inputs` is the esbuild metafile's `inputs` object
 *  (the paths of the bundle's inputs and what each one required) or just the array of input paths (presence only); `files` the package files the source tree has (extApiPackageFiles).
 *  Bound: what ext-api/_packages.cjs requires as './runtime.cjs' must BE ext-api/runtime.cjs, not a same-named module somewhere else (an alias on a bare file name once put the reducer there). */
export function checkBundledPackages(inputs, files) {
  const paths = Array.isArray(inputs) ? inputs : Object.keys(inputs), norm = item => String(item).replaceAll('\\', '/');
  const has = file => paths.some(item => { const value = norm(item); return value === `${EXT_API_DIR}/${file}` || value.endsWith(`:${EXT_API_DIR}/${file}`); });
  if (!files.length) throw new Error(`No extension API packages found in ${EXT_API_DIR}: the release would ship without them.`);
  const missing = files.filter(file => !has(file));
  if (!has('_packages.cjs')) missing.unshift('_packages.cjs');
  if (missing.length) throw new Error(`The main bundle is missing ${missing.length} of ${files.length + 1} extension API package files (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', ...' : ''}): list each in ${EXT_API_DIR}/_packages.cjs.`);
  if (Array.isArray(inputs)) return;
  const listKey = paths.find(item => { const value = norm(item); return value === `${EXT_API_DIR}/_packages.cjs` || value.endsWith(`:${EXT_API_DIR}/_packages.cjs`); }), required = inputs[listKey]?.imports || [];
  const wrong = [];
  for (const file of files) {
    const found = required.find(entry => entry.original === `./${file}`);
    if (!found) wrong.push(`${file} (not required by _packages.cjs)`);
    else if (!(norm(found.path) === `${EXT_API_DIR}/${file}` || norm(found.path).endsWith(`:${EXT_API_DIR}/${file}`))) wrong.push(`${file} (bound to ${norm(found.path)})`);
  }
  if (wrong.length) throw new Error(`${wrong.length} extension API package file(s) are bound to the wrong module in the bundle: ${wrong.slice(0, 6).join('; ')}${wrong.length > 6 ? '; ...' : ''}. A plugin's filter is matching by file name.`);
}

/** The same checks on a FINISHED main.cjs (a packaged app's, read from its app.asar): esbuild writes a comment line with the source path above every module it bundles, so a package that
 *  is in the bundle has its path there; and the package map in the bundled _packages.cjs must call, for each file, the module that was bundled FROM that file (esbuild writes the source path
 *  into each module's definition). scripts/check-bundled-ext-api.mjs runs this on a packaged app. */
export function checkBundledText(text, files) {
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The module's definition, which survives white-space minification (comments do not): var require_x=__commonJS({"<path>"(exports,module){...}});
  const defined = file => new RegExp(`var\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*__commonJS\\s*\\(\\s*\\{\\s*"(?:[^"\\n]*[/:])?${escape(EXT_API_DIR + '/' + file)}"`).exec(text);
  const has = file => !!defined(file);
  if (!files.length) throw new Error(`No extension API packages found in ${EXT_API_DIR}.`);
  const missing = files.filter(file => !has(file));
  if (!has('_packages.cjs')) missing.unshift('_packages.cjs');
  if (missing.length) throw new Error(`The packaged main.cjs is missing ${missing.length} of ${files.length + 1} extension API package files (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', ...' : ''}).`);
  // Bindings: inside the bundled _packages.cjs, "<file>": require_x() where require_x was bundled from ext-api/<file>.
  const header = defined('_packages.cjs'), after = text.slice(header.index + header[0].length), next = after.search(/__commonJS\s*\(|__esm\s*\(/), region = next < 0 ? after : after.slice(0, next);
  const wrong = [];
  for (const file of files) {
    const call = new RegExp(`"${escape(file)}"\\s*:\\s*([A-Za-z_$][\\w$]*)\\s*\\(\\s*\\)`).exec(region);
    if (!call) { wrong.push(`${file} (the package map does not call a bundled module for it)`); continue; }
    const definition = new RegExp(`var\\s+${escape(call[1])}\\s*=\\s*__commonJS\\s*\\(\\s*\\{\\s*"([^"]+)"`).exec(text);
    if (!definition || !(definition[1] === `${EXT_API_DIR}/${file}` || definition[1].endsWith(`/${EXT_API_DIR}/${file}`))) wrong.push(`${file} (bound to ${definition ? definition[1] : call[1]})`);
  }
  if (wrong.length) throw new Error(`${wrong.length} extension API package file(s) are bound to the wrong module in the packaged main.cjs: ${wrong.slice(0, 6).join('; ')}${wrong.length > 6 ? '; ...' : ''}.`);
}

/** True when this main.cjs is a bundle: esbuild's module helper (minified or not), or the source-path comment it writes above every module, is in it. The Linux app ships desktop/main.cjs as written
 *  (an unbundled tree: its package files are files in the app.asar), and has neither. */
export function isBundledMain(text) {
  return /(?:^|;)\s*var\s+__commonJS\s*=/m.test(text) || /^\/\/ .*desktop\/[^\s]*\.cjs$/m.test(text);
}

/** The same guarantee for an UNBUNDLED app (Linux): throws unless every package file and the list that loads them are there as files. `paths` are the paths the app holds, written like the
 *  repository's (desktop/browser-services/ext-api/x.cjs; a leading slash and backslashes are fine: an app.asar's listing, or a folder's); only that folder's own entries count. `files` are the
 *  package files the source tree has (extApiPackageFiles); the list, _packages.cjs, makes one more. */
export function checkUnbundledTree(paths, files) {
  const prefix = EXT_API_DIR + '/';
  const present = new Set([...paths].map(item => String(item).replaceAll('\\', '/').replace(/^\/+/, '')).filter(item => item.startsWith(prefix) && !item.slice(prefix.length).includes('/')).map(item => item.slice(prefix.length)));
  if (!files.length) throw new Error(`No extension API packages found in ${EXT_API_DIR}.`);
  const missing = files.filter(file => !present.has(file));
  if (!present.has('_packages.cjs')) missing.unshift('_packages.cjs');
  if (missing.length) throw new Error(`The unbundled app is missing ${missing.length} of ${files.length + 1} extension API package files (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', ...' : ''}).`);
}

/** 14.7 (RAM): V8 keeps the bundle's whole text for as long as the main process lives, so the shipped main.cjs carries no white space or comments (about 2.2 MB less).
 *  ONLY white space. Identifiers and syntax are NOT minified: main turns functions into text for pages and worker threads (`${fn.toString()}`), and some of those
 *  texts call each other by name (threat-lists.cjs, page-risk.cjs), so a renamed function would break them, in built apps only. No lineLimit: esbuild keeps it by
 *  splitting long strings over lines, and a check that searches main.cjs for a string could then miss it. A crash stack's line and column still name one place in
 *  the source map (scripts/symbolicate-stack.mjs). tests/release-desktop-bundle.test.mjs proves the minified bundle is the same program. */
export const MAIN_MINIFY = Object.freeze({minifyWhitespace: true});
/** The release form of the AGENT's main-process bundle (desktop/agent/modules.cjs), chosen by ACIRA_RELEASE=1 (packages/agent-core/scripts/release-options.mjs): legal comments kept at the end, and the QA / trace / test switches
 *  (ACIRA_QA_RUN, ACIRA_AGENT_TEST, ... every name isTestOnlyEnv accepts) made dead (bundleAgent: `define` plus stripTestSwitches on the bundle's text), then minified in full, identifiers too (bundleAgent's second pass). desktop/main.cjs is NOT given the defines: main's own QA hooks read
 *  ACIRA_QA_RUN and the packaged-app rigs depend on them. */
export const RELEASE_AGENT_MINIFY = Object.freeze({minifyWhitespace: true, legalComments: 'eof', define: releaseDefines()});

/** Builds output/desktop/main.cjs; the source map goes to output/sourcemaps/ (outside the product, kept with the release for crash stacks). */
export async function bundleDesktop({root, output, plugins, packageFiles, minify = MAIN_MINIFY, read = diskReader(root)}) {
  const result = await esbuild({
    ...minify, absWorkingDir: root, entryPoints: [path.join(root, 'desktop/main.cjs')], outfile: path.join(output, 'desktop/main.cjs'),
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: EXTERNAL, sourcemap: 'external', sourcesContent: true, metafile: true, logLevel: 'silent', plugins: [agentOutOfMain(), ghosteryPreloadPathStub(), packedCatalogs(read), agentMessagesEsbuild(read), packedRules(), oneSuffixList(), ...(plugins || [])],
  });
  // The extension API packages must be in the bundle (the committed-source builds pass the files of the tree they build; otherwise the working tree's folder is read).
  checkBundledPackages(result.metafile.inputs, packageFiles ?? extApiPackageFiles((await fs.readdir(path.join(root, EXT_API_DIR)).catch(() => [])).map(name => `${EXT_API_DIR}/${name}`)));
  // Memory: plain ASCII only, so the main process holds the bundle's text as one byte per character instead of two (scripts/one-byte-source.mjs).
  const mainFile = path.join(output, 'desktop/main.cjs');
  await fs.writeFile(mainFile, oneByteSource(await fs.readFile(mainFile, 'utf8')));
  // The filter engine is compiled on a worker thread (desktop/browser-services/filter-updates.cjs); the worker is its own small bundle so it finds the engine library without node_modules.
  // 14.7: the database worker (desktop/database-jobs.cjs) the same way.
  for (const entry of [WORKER_ENTRY, DATABASE_WORKER_ENTRY]) {
    await esbuild({absWorkingDir: root, entryPoints: [path.join(root, entry)], outfile: path.join(output, entry), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: EXTERNAL, logLevel: 'silent', plugins: [oneSuffixList()]});
    const workerFile = path.join(output, entry);
    await fs.writeFile(workerFile, oneByteSource(await fs.readFile(workerFile, 'utf8')));
  }
  await fs.mkdir(path.join(output, 'sourcemaps'), {recursive: true});
  await fs.rename(path.join(output, 'desktop/main.cjs.map'), path.join(output, 'sourcemaps/main.cjs.map'));
  return result;
}

/** The cookie-banner answering preload (browser-services/autoconsent-preload-entry.cjs, DuckDuckGo's autoconsent bundled in: a sandboxed frame preload cannot require it).
 *  Memory: every frame of every page reads this 177 KB script, and any character above U+00FF in it (a typographic quote in a regular expression or a comment) makes
 *  the renderer hold it as two-byte text, so it comes out as Latin-1 (scripts/one-byte-source.mjs). The four builds that write it (build-ui-preload.mjs, release-build.mjs
 *  and the two committed-source builds) all go through here. */
export const ANSWER_PRELOAD_ENTRY = 'desktop/browser-services/autoconsent-preload-entry.cjs';
/** Beta 14 speed pass 2: the library is not compiled in every document. A page's main frame only loads it where a consent tool turns up (autoconsent-lazy.cjs),
 *  yet its ~180 KB of code was part of the preload, so every new document parsed it at its start, before the page's own scripts (about 1.5-2 ms a load, measured
 *  with the library left out). The library is now bundled on its own and carried in the preload as the text of a string returned by a function nothing calls
 *  until `require('@duckduckgo/autoconsent').default` is first read (the entry's library()): the parser only skips over that text, and the library is compiled then,
 *  in the preload's own world (webFrame.executeJavaScriptInIsolatedWorld on Electron's context-isolation world, which runs at once and is not subject to the
 *  page's content security policy). Same library, same code, same moment of use. */
export const LIBRARY_KEY = 'acira.autoconsent.library', PRELOAD_WORLD = 999;
export async function answerLibrarySource(root) {
  const out = await esbuild({absWorkingDir: root, stdin: {contents: `globalThis[Symbol.for(${JSON.stringify(LIBRARY_KEY)})]=require('@duckduckgo/autoconsent').default;`, resolveDir: root, sourcefile: 'autoconsent-library.js', loader: 'js'}, bundle: true, write: false, platform: 'browser', format: 'iife', target: 'chrome130', legalComments: 'inline', logLevel: 'silent'});
  // one-byte like the preload itself, so the library is Latin-1 text when it is compiled too (scripts/one-byte-source.mjs)
  return oneByteSource(out.outputFiles[0].text, LATIN1);
}
export const LIBRARY_FILE = 'autoconsent-library.js', LIBRARY_CHANNEL = 'acira:autoconsent-library';
/** 14.4 (RAM): the library's text is no longer carried in the preload at all. Even as a string the parser only skips, the 193 KB were read and held by EVERY frame's renderer
 *  (1.4 MB a page on the bench: 20.2 against 18.8 MB with the text taken out). It is a file beside the preload (LIBRARY_FILE, written by bundleAnswerPreload) that the main process
 *  reads once and hands over, as text, to the one frame that finds a consent tool (LIBRARY_CHANNEL, optional-filtering.cjs); the frame compiles it as before, in the preload's own
 *  world (999). Same library, same code, same moment of use; where main cannot give it, the banner stays as the site drew it. */
export function onDemandLibrary() {
  return {name: 'acira-autoconsent-on-demand', setup(build) {
    build.onResolve({filter: /^@duckduckgo\/autoconsent$/}, () => ({path: 'autoconsent-on-demand', namespace: 'acira-autoconsent-on-demand'}));
    build.onLoad({filter: /.*/, namespace: 'acira-autoconsent-on-demand'}, () => ({loader: 'js', contents:
      `const {webFrame,ipcRenderer}=require('electron');const KEY=Symbol.for(${JSON.stringify(LIBRARY_KEY)});\n` +
      `function librarySource(){const text=ipcRenderer.sendSync(${JSON.stringify(LIBRARY_CHANNEL)});if(typeof text!=='string'||text.length<1000)throw new Error('The cookie-banner library was not handed over.');return text;}\n` +
      `module.exports={get default(){if(!globalThis[KEY]){const done=webFrame.executeJavaScriptInIsolatedWorld(${PRELOAD_WORLD},[{code:librarySource(),url:'acira-autoconsent-library.js'}]);if(done&&typeof done.catch==='function')done.catch(()=>{});}const library=globalThis[KEY];if(typeof library!=='function')throw new Error('The cookie-banner library did not load.');return library;}};\n`}));
  }};
}
/** 14.6 (RAM, lever 3): the page-start scripts every session has, built into ONE preload (browser-services/frame-start-preload-entry.cjs lists them). A registered preload script is read
 *  and held by the renderer of every frame of every page, one wrapped function each; esbuild writes no comments and, here, no white space, and the file is one byte per character
 *  (the same Latin-1 step as the cookie-banner preload). Identifiers and syntax are NOT minified: the scripts wrap built-ins and pass functions into the page's world, and a
 *  renamed or rewritten function is a risk for nothing. The four builds that write the cookie-banner preload (build-ui-preload.mjs, release-build.mjs and the two committed-source
 *  builds) write this one the same way. */
export const FRAME_START_ENTRY = 'desktop/browser-services/frame-start-preload-entry.cjs', FRAME_START_FILE = 'desktop/browser-services/frame-start-preload.cjs';
export async function bundleFrameStartPreload({root, outfile, plugins = [], metafile = false, logLevel = 'silent'}) {
  const result = await esbuild({absWorkingDir: root, entryPoints: [FRAME_START_ENTRY], outfile, bundle: true, platform: 'browser', format: 'cjs', target: 'chrome130', external: ['electron'], legalComments: 'none', minifyWhitespace: true, metafile, logLevel, plugins});
  await oneByteFile(path.resolve(root, outfile), LATIN1);
  return result;
}
/** 15.1: Acira's own color picker for the screenshot editor's page (src/shotPicker/index.tsx: the look settings' component and its style sheet, with React, as one script the page reads
 *  the first time the picker is opened). The page has no message catalogs, so src/i18n is replaced by the few words main sends (src/shotPicker/words.ts). `read` gives a file of the tree
 *  that is built (the committed one in a release). Every build that makes a program calls this (tests/shot-picker.test.cjs). */
export const SHOT_PICKER_ENTRY = 'src/shotPicker/index.tsx', SHOT_PICKER_FILE = 'desktop/shot-picker.js';
export async function bundleShotPicker({root, outfile, plugins = [], read = file => fs.readFile(path.join(root, file), 'utf8'), metafile = false, logLevel = 'silent'}) {
  const own = {name: 'shot-picker', setup(builder) {
    builder.onResolve({filter: /^\.\.\/i18n$/}, () => ({path: path.join(root, 'src/shotPicker/words.ts')}));
    builder.onResolve({filter: /\.css$/}, args => ({path: path.relative(root, path.resolve(args.resolveDir, args.path)).replaceAll('\\', '/'), namespace: 'style'}));
    builder.onLoad({filter: /.*/, namespace: 'style'}, async args => ({contents: `const node=document.createElement('style');node.textContent=${JSON.stringify((await esbuild({stdin: {contents: String(await read(args.path)), loader: 'css'}, minify: true, write: false, logLevel: 'silent'})).outputFiles[0].text)};document.head.append(node);`, loader: 'js'}));
  }};
  return esbuild({absWorkingDir: root, entryPoints: [SHOT_PICKER_ENTRY], outfile, bundle: true, platform: 'browser', format: 'iife', target: 'es2022', jsx: 'automatic', minify: true, charset: 'ascii', legalComments: 'none', define: {'process.env.NODE_ENV': '"production"'}, metafile, logLevel, plugins: [own, ...plugins]});
}
/** 14.6 (RAM, lever 3): the frame preloads that are NOT in the frame-start bundle (content-filter, media-session, capture-tracker, search-preview, ...) ship without their comments
 *  and white space too, one byte per character: the renderer of every frame that runs one reads and holds its text. Only the files the releases copy as they are
 *  (PATH_LOADED) and only the preloads of the page-start kind (`desktop/browser-services/*-preload.cjs`); identifiers and syntax are not touched, so a function that is
 *  handed to the page's world (contextBridge.executeInMainWorld) or wraps a built-in is the function it was. The three builds that copy PATH_LOADED call this for each file. */
/** content-filter-preload.cjs is NOT one of them: optional-filtering.cjs also reads it as TEXT and builds the child-frame runtime out of it by exact string replacement (the electron require, the
 *  main-frame test, the teardown hook). Stripped, two of the three strings are gone, the injected script no longer parses and filtering inside iframes silently stops, in built apps only.
 *  It ships byte for byte as committed. */
export const TEXT_READ_PRELOADS = new Set(['desktop/browser-services/content-filter-preload.cjs']);
export const isFramePreload = file => /^desktop\/browser-services\/[a-z-]+-preload\.cjs$/.test(file) && !TEXT_READ_PRELOADS.has(file);
export async function shippedFile(file, bytes) {
  if (!isFramePreload(file)) return bytes;
  const out = await esbuildTransform(Buffer.from(bytes).toString('utf8'), {minifyWhitespace: true, loader: 'js', target: 'chrome130', legalComments: 'none'});
  return Buffer.from(oneByteSource(out.code, LATIN1), 'latin1');
}
export async function bundleAnswerPreload({root, outfile, plugins = [], metafile = false, banner, logLevel = 'silent'}) {
  const library = onDemandLibrary(), text = await answerLibrarySource(root);
  const result = await esbuild({absWorkingDir: root, entryPoints: [ANSWER_PRELOAD_ENTRY], outfile, bundle: true, platform: 'browser', format: 'cjs', target: 'chrome130', external: ['electron'], legalComments: 'inline', metafile, logLevel, plugins: [library, ...plugins], ...(banner ? {banner: {js: banner}} : {})});
  await oneByteFile(path.resolve(root, outfile), LATIN1);
  await fs.writeFile(path.join(path.dirname(path.resolve(root, outfile)), LIBRARY_FILE), text, 'latin1');
  return result;
}
