'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// files.saveAs {suggestedName, mediaType, content, encoding?} -> the OS "Save as" dialog -> {ok:true, path} | {canceled:true}.
// The panel's exports (a replay, an audit log, a draft skill) go to disk only through this: the person sees the dialog and chooses the place and the name;
// nothing is written before they confirm, an existing file is never replaced without the dialog's own overwrite question, the suggested name is cleaned
// (no folders, no reserved names, no right-to-left tricks), the size is capped, and a file type that runs code is never written.
//   const saver = createSaveAs({dialog, fs, downloadsDir, getWindow, log})
//   saver.saveAs(payload, {window}) -> Promise<{ok:true,path}|{canceled:true}>
const path = require('node:path');
const nodeFs = require('node:fs');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_NAME = 120;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i; // Windows device names, with or without an extension
// A file that a double click would RUN. The content is text or data made by the agent; saving it as a program is never what an export is for.
const RUNS_CODE = new Set(['exe', 'msi', 'msp', 'com', 'scr', 'pif', 'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'lnk', 'url', 'reg', 'dll', 'jar', 'cpl', 'msc', 'gadget', 'appref-ms', 'sh', 'command', 'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk']);
const EXTENSIONS = {
  'text/plain': 'txt', 'text/markdown': 'md', 'text/csv': 'csv', 'text/html': 'html', 'application/json': 'json', 'application/x-ndjson': 'ndjson', 'text/xml': 'xml',
  'application/xml': 'xml', 'application/zip': 'zip', 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg',
};
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}$/i;

function fail(message, code = 'invalid_args') {
  return Object.assign(new Error(message), { code });
}

/** The extension (lower case, no dot) of a file name, '' when there is none. */
const extensionOf = name => {
  const base = path.win32.basename(String(name || ''));
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
};

/** A plain file name: no folders, no characters Windows refuses, no control or bidirectional-override characters, no device names, no code-running type. */
function safeName(name, mediaType) {
  let value = String(name == null ? '' : name).normalize('NFC');
  value = value.split(/[\\/]/).pop() || '';
  value = value.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/[​-‏‪-‮⁦-⁩﻿]/g, '');
  value = value.replace(/^[\s.]+|[\s.]+$/g, '').replace(/\s+/g, ' ');
  if (value.length > MAX_NAME) {
    const ext = extensionOf(value);
    value = ext ? value.slice(0, Math.max(1, MAX_NAME - ext.length - 1)) + '.' + ext : value.slice(0, MAX_NAME);
  }
  if (!value) value = 'acira-export';
  if (RESERVED.test(value.split('.')[0])) value = '_' + value;
  const wanted = EXTENSIONS[String(mediaType || '').toLowerCase()];
  const ext = extensionOf(value);
  if (!ext && wanted) value += '.' + wanted;
  else if (RUNS_CODE.has(ext)) value += '.' + (wanted || 'txt'); // report.exe -> report.exe.txt
  return value;
}

function bytesOf(payload) {
  const { content, encoding } = payload;
  if (typeof content !== 'string') throw fail('Nothing to save.');
  if (encoding === 'base64') {
    if (content.length > Math.ceil(MAX_BYTES * 4 / 3) + 8) throw fail('That file is too large to save.', 'too_large');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw fail('The content is not valid base64.');
    return Buffer.from(content, 'base64');
  }
  if (content.length > MAX_BYTES) throw fail('That file is too large to save.', 'too_large');
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.byteLength > MAX_BYTES) throw fail('That file is too large to save.', 'too_large');
  return bytes;
}

function createSaveAs({ dialog, fs = nodeFs, downloadsDir = () => '', getWindow = () => undefined, log = () => {} }) {
  let busy = false;
  return {
    safeName,
    MAX_BYTES,
    /** options.window: the window to attach the dialog to (the panel's window). */
    async saveAs(payload, options = {}) {
      if (!payload || typeof payload !== 'object') throw fail('Nothing to save.');
      if (payload.encoding !== undefined && payload.encoding !== 'base64' && payload.encoding !== 'utf8') throw fail('Unknown encoding.');
      const mediaType = payload.mediaType === undefined ? 'text/plain' : payload.mediaType;
      if (typeof mediaType !== 'string' || !MEDIA_TYPE.test(mediaType)) throw fail('That is not a media type.');
      if (payload.suggestedName !== undefined && (typeof payload.suggestedName !== 'string' || payload.suggestedName.length > 400)) throw fail('That is not a file name.');
      const bytes = bytesOf(payload);
      if (busy) throw fail('A save dialog is already open.', 'busy');
      busy = true;
      try {
        const name = safeName(payload.suggestedName, mediaType);
        const folder = (() => { try { return downloadsDir() || ''; } catch { return ''; } })();
        const ext = extensionOf(name);
        const filters = ext ? [{ name: ext.toUpperCase() + ' file', extensions: [ext] }, { name: 'All files', extensions: ['*'] }] : [{ name: 'All files', extensions: ['*'] }];
        const window = options.window || getWindow();
        const result = await dialog.showSaveDialog(window && !window.isDestroyed?.() ? window : undefined, {
          title: 'Save',
          defaultPath: folder ? path.join(folder, name) : name,
          filters,
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        });
        if (!result || result.canceled || !result.filePath) return { canceled: true };
        const chosen = String(result.filePath);
        if (!path.isAbsolute(chosen)) throw fail('That is not a place a file can be saved.');
        if (RUNS_CODE.has(extensionOf(chosen))) throw fail('Acira does not save files that run programs. Choose another file type.', 'blocked_type');
        // the dialog (and the operating system's overwrite question) was the person's decision; write exactly there, nowhere else
        await fs.promises.writeFile(chosen, bytes, { flag: 'w' });
        log('saved a file from the panel', bytes.byteLength, 'bytes');
        return { ok: true, path: chosen };
      } finally {
        busy = false;
      }
    },
  };
}

module.exports = { createSaveAs, safeName, extensionOf, MAX_BYTES, RUNS_CODE };
