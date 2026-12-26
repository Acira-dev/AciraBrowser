'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// D2: the shell side of generated documents (the core's DocumentHost, contracts.ts). Runs in the Electron main process.
//   const documents = createDocuments({electron, app, paths, isUserPickedFile, getWindow, env, log})
//   documents.outputDir()                      -> <Downloads>\Acira (ACIRA_DOCUMENTS_DIR overrides it; tests use that)
//   documents.save({fileName, bytes, mediaType, mode:'output'|'dialog'}) -> {ok:true, path, name, bytes, renamed, folder} | {canceled:true}
//   documents.printToPdf(html, {pageSize, landscape, title}) -> Uint8Array   (hidden window, no script, no network)
//   documents.canRead(path) / readFile(path, maxBytes)                       (attachments, the output folder, files the person picked)
//   documents.open(path) / reveal(path)                                      (the panel's file card; only files we made, never an executable type)
// Rules: a file is NEVER replaced (a taken name gets " (2)"; the file is created with the exclusive flag so two writers cannot collide); a file
// type that runs code is never written; the name is cleaned like every other export (save-as.cjs); the dialog mode is the person's own choice.
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { safeName, extensionOf, RUNS_CODE } = require('./save-as.cjs');

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_TRIES = 500;
/** What the panel may open or reveal: documents only. Never a type that runs code (save-as.cjs RUNS_CODE) and never macro-enabled Office files. */
const OPENABLE = new Set(['docx', 'pptx', 'xlsx', 'pdf', 'csv', 'tsv', 'md', 'txt']);
const FOLDER_NAME = 'Acira';

function fail(message, code = 'invalid_args') {
  return Object.assign(new Error(message), { code });
}

/** True when `child` is `parent` or inside it (case-insensitive on Windows). */
function isInside(parent, child) {
  const rel = nodePath.relative(parent, child);
  if (rel === '') return true;
  return !rel.startsWith('..') && !nodePath.isAbsolute(rel);
}

/** A folder setting we accept: an absolute path of sane length without control characters; anything else is "not set". */
function cleanFolder(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  // eslint-disable-next-line no-control-regex
  if (!v || v.length > 400 || /[\u0000-\u001f]/.test(v) || !nodePath.isAbsolute(v)) return '';
  return nodePath.resolve(v);
}

// getFolder(): the person's chosen output folder (Settings > Files, setting `documentsFolder`), '' = the default.
// folders: {list(): string[], add(path)} every output folder ever used (settings `documentsFolders`), so a file card in an old chat can still be opened
//          after the folder was changed.
function createDocuments({ electron = {}, app, paths = {}, isUserPickedFile = () => false, getWindow = () => undefined, env = process.env, log = () => {}, fs = nodeFs, getFolder = () => '', setFolder = () => {}, folders = { list: () => [], add: () => {} } } = {}) {
  const { BrowserWindow, dialog, shell } = electron;
  const created = new Set(); // absolute paths this process wrote (open / reveal / read are allowed for them)
  let printing = false;

  const envFolder = () => cleanFolder(env && env.ACIRA_DOCUMENTS_DIR);
  const defaultFolder = () => {
    let downloads = '';
    try { downloads = app.getPath('downloads'); } catch { downloads = ''; }
    if (!downloads) downloads = nodePath.join(os.homedir(), 'Downloads');
    return nodePath.join(downloads, FOLDER_NAME);
  };
  const chosenFolder = () => { try { return cleanFolder(getFolder()); } catch { return ''; } };
  /** The folder files go to: the environment override, else the person's choice, else <Downloads>\Acira. */
  const outputDir = () => envFolder() || chosenFolder() || defaultFolder();
  const knownFolders = () => { try { return (folders.list() || []).map(cleanFolder).filter(Boolean); } catch { return []; } };
  const uploadsRoot = () => (paths.dir ? nodePath.join(paths.dir, 'uploads') : '');

  const realOf = p => {
    try { return fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p); } catch { return nodePath.resolve(p); }
  };

  /** Creates the file with the exclusive flag, trying "name", "name (2)", "name (3)" ... Returns the final path. */
  async function writeNew(dir, name, bytes) {
    await fs.promises.mkdir(dir, { recursive: true });
    const ext = extensionOf(name);
    const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
    let renamed = false;
    for (let n = 1; n <= MAX_TRIES; n++) {
      const candidate = n === 1 ? name : `${stem} (${n})${ext ? '.' + ext : ''}`;
      const target = nodePath.join(dir, candidate);
      let handle;
      try {
        handle = await fs.promises.open(target, 'wx'); // fails if anything (file, folder, link) is already there
      } catch (error) {
        if (error && error.code === 'EEXIST') { renamed = true; continue; }
        throw error;
      }
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      return { path: target, name: candidate, renamed };
    }
    throw fail('Too many files with that name in the folder.', 'name_taken');
  }

  const api = {
    outputDir,
    MAX_BYTES,

    async save({ fileName, bytes, mediaType, mode, runId }) {
      if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength === 0) throw fail('Nothing to save.');
      if (bytes.byteLength > MAX_BYTES) throw fail('That file is too large to save.', 'too_large');
      const name = safeName(fileName, mediaType);
      const ext = extensionOf(name);
      if (RUNS_CODE.has(ext)) throw fail('Acira does not save files that run programs.', 'blocked_type');
      const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (mode === 'dialog') {
        if (!dialog) throw fail('No Save dialog is available.');
        const folder = outputDir();
        const window = getWindow(runId);
        const result = await dialog.showSaveDialog(window && !window.isDestroyed?.() ? window : undefined, {
          title: 'Save',
          defaultPath: nodePath.join(folder, name),
          filters: ext ? [{ name: ext.toUpperCase() + ' file', extensions: [ext] }, { name: 'All files', extensions: ['*'] }] : [{ name: 'All files', extensions: ['*'] }],
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        });
        if (!result || result.canceled || !result.filePath) return { canceled: true };
        const chosen = String(result.filePath);
        if (!nodePath.isAbsolute(chosen)) throw fail('That is not a place a file can be saved.');
        if (RUNS_CODE.has(extensionOf(chosen))) throw fail('Acira does not save files that run programs. Choose another file type.', 'blocked_type');
        // the dialog (and the operating system's own overwrite question) was the person's decision: write exactly there
        await fs.promises.writeFile(chosen, data, { flag: 'w' });
        created.add(realOf(chosen));
        log('saved a generated file through the Save dialog', data.byteLength, 'bytes');
        return { ok: true, path: chosen, name: nodePath.basename(chosen), bytes: data.byteLength, renamed: false, folder: nodePath.dirname(chosen) };
      }
      let dir = outputDir();
      let out;
      try {
        out = await writeNew(dir, name, data);
      } catch (error) {
        // the chosen folder is gone or not writable (an unplugged drive, a deleted folder): the default folder still works, and the result says where it went
        if (dir === defaultFolder() || envFolder()) throw error;
        log('the chosen output folder is not usable, using the default:', error && error.code);
        dir = defaultFolder();
        out = await writeNew(dir, name, data);
      }
      created.add(realOf(out.path));
      try { folders.add(dir); } catch { /* the list is a convenience */ }
      log('saved a generated file', data.byteLength, 'bytes');
      return { ok: true, path: out.path, name: out.name, bytes: data.byteLength, renamed: out.renamed, folder: dir };
    },

    /** What Settings > Files shows: the folder in use, and whether it is the default, the person's choice, or fixed by the environment. */
    folderInfo() {
      const dir = outputDir();
      return { path: dir, isDefault: !envFolder() && !chosenFolder(), overridden: !!envFolder(), defaultPath: defaultFolder() };
    },

    /** The OS folder dialog (the person's own choice, after a click). Stores it; {canceled:true} when they close it. reset:true goes back to the default. */
    async chooseFolder({ window, reset } = {}) {
      if (reset) { setFolder(''); return { ok: true, ...api.folderInfo() }; }
      if (envFolder()) throw fail('The folder is fixed by this computer\'s settings (ACIRA_DOCUMENTS_DIR), so it cannot be changed here.', 'fixed');
      if (!dialog) throw fail('No folder dialog is available.');
      const start = outputDir();
      const result = await dialog.showOpenDialog(window && !window.isDestroyed?.() ? window : undefined, {
        title: 'Where should Acira save the files it makes?',
        defaultPath: fs.existsSync(start) ? start : nodePath.dirname(start),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (!result || result.canceled || !result.filePaths || !result.filePaths[0]) return { canceled: true };
      const chosen = cleanFolder(result.filePaths[0]);
      if (!chosen) throw fail('That is not a folder Acira can use.');
      // it must be writable: create a probe file with the exclusive flag and remove it
      const probe = nodePath.join(chosen, `.acira-write-test-${crypto.randomBytes(4).toString('hex')}`);
      try {
        await fs.promises.mkdir(chosen, { recursive: true });
        await fs.promises.writeFile(probe, '', { flag: 'wx' });
        await fs.promises.unlink(probe);
      } catch {
        throw fail('Acira cannot write to that folder. Choose another one.', 'not_writable');
      }
      setFolder(chosen);
      try { folders.add(chosen); } catch { /* convenience */ }
      return { ok: true, ...api.folderInfo() };
    },

    /** HTML -> PDF with Chromium's printer in a hidden window: no script, no network (only the one local file is loaded), no permissions. */
    async printToPdf(html, { pageSize = 'Letter', landscape = false, title = '' } = {}) {
      if (!BrowserWindow) throw fail('PDF printing is not available.');
      if (typeof html !== 'string' || html.length === 0 || html.length > 40 * 1024 * 1024) throw fail('That document is too large to print.');
      if (printing) throw fail('Another PDF is being made. Try again in a moment.', 'busy');
      printing = true;
      const tmp = nodePath.join(os.tmpdir(), `acira-pdf-${crypto.randomBytes(8).toString('hex')}.html`);
      let win;
      const partition = `acira-pdf-${crypto.randomBytes(6).toString('hex')}`; // in-memory (no "persist:"): nothing is kept
      try {
        await fs.promises.writeFile(tmp, html, { encoding: 'utf8', flag: 'wx' });
        win = require('./helper-windows.cjs').register(new BrowserWindow({
          show: false, width: 900, height: 1200, ...require('./app-icon.cjs').windowIconOption(),
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true, partition, spellcheck: false },
        }));
        const ses = win.webContents.session;
        const tmpUrl = require('node:url').pathToFileURL(tmp).href;
        ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !(details.url === tmpUrl || details.url.startsWith('data:')) }));
        ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        await Promise.race([
          win.loadFile(tmp),
          new Promise((_resolve, reject) => setTimeout(() => reject(new Error('The page took too long to load.')), 30000)),
        ]);
        const footer = `<div style="width:100%;font-size:8px;color:#5F6B7A;text-align:center;font-family:'Segoe UI',Arial,sans-serif;padding:0 40px"><span class="title" style="display:inline-block;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom"></span> &middot; Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`;
        const pdf = await win.webContents.printToPDF({
          pageSize: pageSize === 'A4' ? 'A4' : 'Letter',
          landscape: !!landscape,
          printBackground: true,
          margins: { top: 0.75, bottom: 0.85, left: 0.8, right: 0.8 },
          displayHeaderFooter: true,
          headerTemplate: '<span></span>',
          footerTemplate: footer,
          generateTaggedPDF: true,
          generateDocumentOutline: true,
        });
        void title;
        return new Uint8Array(pdf);
      } finally {
        try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* already gone */ }
        try { await fs.promises.unlink(tmp); } catch { /* the temp file is best effort */ }
        printing = false;
      }
    },

    /** The files the agent may read: this chat's attachments, the output folder, files the person picked in a dialog. */
    canRead(p) {
      try {
        if (typeof p !== 'string' || !nodePath.isAbsolute(p) || p.includes('\0')) return false;
        const real = realOf(p);
        if (created.has(real)) return true;
        // Only folders that hold nothing but our own files are open to the agent: the default <Downloads>\Acira, a folder fixed by the environment, and the chat's
        // attachments. A folder the person chose themselves (their Documents, say) is NOT: the agent reads only the files it made there in this session.
        const roots = [defaultFolder(), envFolder(), uploadsRoot()].filter(Boolean).map(realOf);
        if (roots.some(root => isInside(root, real))) return true;
        return !!isUserPickedFile(p);
      } catch {
        return false;
      }
    },

    async readFile(p, maxBytes = MAX_BYTES) {
      if (!api.canRead(p)) throw fail('That file is not one the agent may read.', 'not_allowed');
      const real = realOf(p);
      const stat = await fs.promises.stat(real);
      if (!stat.isFile()) throw fail('That is not a file.');
      if (stat.size > maxBytes) throw fail(`That file is larger than ${Math.round(maxBytes / 1048576)} MB.`, 'too_large');
      return new Uint8Array(await fs.promises.readFile(real));
    },

    /** A file the panel card may open or show: ours (written in this session) or inside the output folder, and a document type. */
    openable(p) {
      try {
        if (typeof p !== 'string' || !nodePath.isAbsolute(p) || p.includes('\0')) return false;
        if (!OPENABLE.has(extensionOf(p))) return false;
        const real = realOf(p);
        return created.has(real) || [outputDir(), ...knownFolders()].some(root => isInside(realOf(root), real));
      } catch {
        return false;
      }
    },
    async open(p) {
      if (!api.openable(p)) throw fail('That file cannot be opened from here.', 'not_allowed');
      if (!fs.existsSync(p)) throw fail('That file is no longer there.', 'missing');
      if (!shell) throw fail('Opening files is not available.');
      const error = await shell.openPath(p);
      if (error) throw fail(error, 'open_failed');
      return { ok: true };
    },
    reveal(p) {
      if (!api.openable(p)) throw fail('That file cannot be shown from here.', 'not_allowed');
      if (!fs.existsSync(p)) throw fail('That file is no longer there.', 'missing');
      if (!shell) throw fail('Showing files is not available.');
      shell.showItemInFolder(p);
      return { ok: true };
    },
  };
  return api;
}

module.exports = { createDocuments, FOLDER_NAME, OPENABLE };
