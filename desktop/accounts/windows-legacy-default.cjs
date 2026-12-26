"use strict";
// Windows only. The old-style per-user keys that say which program opens web links, kept in step with Acira ONLY while Windows itself says Acira is the default
// for http and https. This is a port of what Chromium does once it is the default (chrome/installer/util/shell_util.cc, RegisterChromeAsDefaultXPStyle /
// GetXPStyleDefaultBrowserUserEntries, BSD-3; its comment: some applications still read Software\Classes\http directly). Windows' own choice (UserChoice) is never
// read or written here. Without it, the browser that was the default before keeps these keys: a program that reads them goes on opening that browser although
// Windows Settings shows Acira (3 Dec 2026 report). Web files: .htm, .html and .xhtml only (what Acira opens), where Chromium also takes .shtml and .xht.
const { execFile } = require("node:child_process");
const { systemTool } = require("../windows-system-tool.cjs");

const SCHEMES = ["http", "https"];
const FILES = [".htm", ".html", ".xhtml"];
const START_MENU = "Software\\Clients\\StartMenuInternet";
const command = (executable) => '"' + executable + '" "%1"';

/** Every value to write under HKCU, [key, value name ("" = the key's default value), data], in Chromium's order. */
function legacyDefaultEntries({ executable, name, htmlProgId }) {
  const entries = [];
  for (const extension of FILES) entries.push(["Software\\Classes\\" + extension, "", htmlProgId]);
  for (const scheme of SCHEMES) {
    const key = "Software\\Classes\\" + scheme;
    entries.push(
      [key, "URL Protocol", ""],
      [key + "\\DefaultIcon", "", '"' + executable + '",0'],
      [key + "\\shell\\open\\command", "", command(executable)],
      // empty: an older program's DDE entry under the same names would otherwise be used instead of the command
      [key + "\\shell\\open\\ddeexec", "", ""],
      [key + "\\shell", "", "open"],
    );
  }
  entries.push([START_MENU, "", name]);
  return entries;
}

/** The values that say which program is meant; when all of them already say Acira there is nothing to do. */
const telling = ([key, value, data]) => value === "" && data !== "" && (/\\command$/.test(key) || key === START_MENU || /\\\.x?html?$/.test(key));

/**
 * Bring the keys to Acira. read(key, valueName) resolves to the string under HKCU or null; write(key, valueName, data) writes it; matches(current, wanted)
 * compares two commands the way the rest of this module does (reg.exe may garble a non-ASCII folder name). Returns how many values were written.
 */
async function keepLegacyDefault({ read, write, executable, name, htmlProgId, matches = (current, wanted) => current === wanted }) {
  if (typeof executable !== "string" || !executable || /["\r\n\0%]/.test(executable) || !name || !htmlProgId) return 0;
  const entries = legacyDefaultEntries({ executable, name, htmlProgId });
  let current = true;
  for (const [key, value, data] of entries.filter(telling)) {
    const found = await read(key, value);
    if (typeof found !== "string" || !matches(found, data)) {
      current = false;
      break;
    }
  }
  if (current) return 0;
  // one after the other: the command of a scheme is in place before anything points further at it
  for (const [key, value, data] of entries) await write(key, value, data);
  return entries.length;
}

/** reg.exe's arguments for one value: no shell, so "%1" and quotes reach it as they are. */
const writeArguments = (key, value, data) => ["add", "HKCU\\" + key, ...(value === "" ? ["/ve"] : ["/v", value]), "/t", "REG_SZ", "/d", data, "/f"];

function writeRegistryString(key, value, data) {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise((resolve) => execFile(systemTool("reg.exe"), writeArguments(key, value, data), { windowsHide: true, timeout: 4000 }, (error) => resolve(!error)));
}

module.exports = { legacyDefaultEntries, keepLegacyDefault, writeArguments, writeRegistryString };
