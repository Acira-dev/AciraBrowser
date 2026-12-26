'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// A program of the Windows system folder by its FULL path.
// Every Windows system program desktop/ starts (the registry tool, the list of
// running programs, the prompt a native host registered as a batch file runs through) gets its path here.
//
// The folder is %SystemRoot%\System32 when SystemRoot is a plain absolute drive path, and C:\Windows\System32 in every other case (not set, a
// relative path, a network or device path, a part that is "." or "..", a character no folder name has). When
// the file is not there the start fails, and each caller answers as it does when the program itself fails. Nothing here touches the disk.
const path = require('node:path');

const USUAL_ROOT = 'C:\\Windows';

/** X:\name\name and nothing else: no drive-relative (X:name), network (\\server) or device (\\?\, \\.\) form, no "." or ".." part, no empty part,
 *  no character a Windows name cannot hold, no name that ends in a blank or a dot (Windows would drop those and open another folder). */
function isPlainDrivePath(value) {
  if (typeof value !== 'string' || value.length > 240 || !/^[A-Za-z]:\\[^\\]/.test(value)) return false;
  return value.slice(3).replace(/\\$/, '').split('\\').every((part) => part !== '' && part !== '.' && part !== '..' && !/[<>:"/|?*\u0000-\u001f]/.test(part) && !/[ .]$/.test(part));
}

/** The Windows folder: SystemRoot when it is a plain absolute drive path, else the usual place. (Windows itself reads the name in any case of its
 *  letters; the three spellings are for a copy of the environment, which does not.) */
function systemRoot(env = process.env) {
  const value = env.SystemRoot ?? env.SYSTEMROOT ?? env.systemroot;
  return isPlainDrivePath(value) ? value.replace(/\\$/, '') : USUAL_ROOT;
}

/** `<Windows folder>\System32\<name>` for a plain program name such as reg.exe. Always a full path; a name that is not one is a mistake in the code. */
function systemTool(name, env = process.env) {
  if (typeof name !== 'string' || !/^[a-z0-9]+\.exe$/i.test(name)) throw new TypeError('systemTool takes a plain program name such as reg.exe');
  return path.win32.join(systemRoot(env), 'System32', name);
}

/** `given` when it is itself a plain absolute drive path (a program Windows names by a variable of its own), else the system folder's program `name`. */
function fullPathOr(given, name, env = process.env) {
  return isPlainDrivePath(given) ? given : systemTool(name, env);
}

module.exports = { isPlainDrivePath, systemRoot, systemTool, fullPathOr };
