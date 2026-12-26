"use strict";
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { systemTool } = require("../windows-system-tool.cjs");
// "Acira Browser", or "Acira Browser QA" in a QA build (its own registration: desktop/build-identity.cjs).
const REGISTERED_APPLICATION = require("../build-identity.cjs").registeredApplication;
const { tm } = require("../tm.cjs");
const { keepLegacyDefault, writeRegistryString } = require("./windows-legacy-default.cjs");
const { sameAsGarbled } = require("../windows-registry-text.cjs");

// Where other browsers install their executables (and the icon lookup built on it) lives in browser-icons.cjs.
const { browserExecutables, createBrowserIcons } = require("../browser-services/browser-icons.cjs");

// Registration metadata only. Never reads or writes protected UserChoice values.
const registryHives = ["HKCU", "HKLM", "HKCR"];
const registryArgs = (hive, key, name) => ["query", hive + "\\" + key, ...(name === undefined ? ["/ve"] : ["/v", name])];
const registryValue = (output) => /REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/.exec(output)?.[1].trim() || null;
function readRegistryString(hive, key, name) {
  if (process.platform !== "win32" || !registryHives.includes(hive)) return null;
  try {
    return registryValue(
      execFileSync(systemTool("reg.exe"), registryArgs(hive, key, name), {
        encoding: "utf8",
        windowsHide: true,
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  } catch {
    return null;
  }
}
/** The same read without blocking the main process: each `reg.exe` spawn costs ~70ms, which froze every window when
 * these ran synchronously at the first setup step (B's main-process profile, 24 Oct). */
function readRegistryStringAsync(hive, key, name) {
  if (process.platform !== "win32" || !registryHives.includes(hive)) return Promise.resolve(null);
  return new Promise((resolve) =>
    execFile(systemTool("reg.exe"), registryArgs(hive, key, name), { encoding: "utf8", windowsHide: true, timeout: 1500 }, (error, output) =>
      resolve(error ? null : registryValue(output)),
    ),
  );
}
function normalizedExecutable(value, env = process.env) {
  return path.win32
    .normalize(
      value.replace(
        /%([a-zA-Z0-9_]+)%/g,
        (match, name) => env[name] || env[name.toUpperCase()] || match,
      ),
    )
    .replace(/^\\\\\?\\/, "")
    .toLowerCase();
}
/** `needsLink` false: a command that is only the program (the Clients\\StartMenuInternet entry), not one that is given a link or a file as %1. */
function commandMatches(command, executable, env, needsLink = true) {
  if (typeof command !== "string" || /[\r\n\0]/.test(command)) return false;
  const match =
    /^"([^"]+)"(.*)$/.exec(command) || /^([^\s"]+)(.*)$/.exec(command);
  return (
    !!match &&
    (!needsLink || /%[1L](?:["\s]|$)/i.test(match[2])) &&
    // reg.exe prints a non-ASCII letter of the user's folder (C:\Users\José) in the console's code page, which reads back as garbage: windows-registry-text.cjs
    sameAsGarbled(normalizedExecutable(match[1], env), normalizedExecutable(executable, env))
  );
}
function findWindowsRegistration({
  executable,
  name = REGISTERED_APPLICATION,
  read = readRegistryString,
  env = process.env,
}) {
  if (
    typeof executable !== "string" ||
    !executable ||
    typeof name !== "string" ||
    !name ||
    /[\r\n\0]/.test(name)
  )
    return null;
  for (const hive of ["HKCU", "HKLM"]) {
    const capabilities = read(hive, "Software\\RegisteredApplications", name);
    if (
      typeof capabilities !== "string" ||
      !/^Software\\/i.test(capabilities) ||
      capabilities.length > 600 ||
      /[\r\n\0]/.test(capabilities)
    )
      continue;
    const associations = ["http", "https"].map((protocol) =>
      read(hive, capabilities + "\\URLAssociations", protocol),
    );
    if (
      associations.some(
        (id) => typeof id !== "string" || !/^[a-zA-Z0-9_.-]{1,120}$/.test(id),
      )
    )
      continue;
    if (
      associations.every((id) =>
        commandMatches(
          read("HKCR", id + "\\shell\\open\\command"),
          executable,
          env,
        ),
      )
    )
      return { hive, name };
  }
  return null;
}
/** What Microsoft's Default Programs structure asks of a browser's registration, checked over a registry reader (read(hive, key, name), name undefined = the key's default
 * value; HKCR is the merged class view): the problems found, [] when whole. "not-registered" when RegisteredApplications has no entry. The app itself is more lenient
 * (findWindowsRegistration: http and https are enough, so an install from before 14.9 is still known); this is the full list the setup writes and
 * qa/win-default-check.ps1 prints, in the same words. */
function registrationProblems({ executable, name = REGISTERED_APPLICATION, read, env = process.env }) {
  let hive = null,
    capabilities = null;
  for (const candidate of ["HKCU", "HKLM"]) {
    const path = read(candidate, "Software\\RegisteredApplications", name);
    if (typeof path === "string" && /^Software\\/i.test(path) && path.length <= 600 && !/[\r\n\0]/.test(path)) {
      hive = candidate;
      capabilities = path;
      break;
    }
  }
  if (!capabilities) return ["not-registered"];
  const problems = [];
  const capability = (sub, value) => read(hive, capabilities + (sub ? "\\" + sub : ""), value);
  const opens = (id) => typeof id === "string" && /^[a-zA-Z0-9_.-]{1,120}$/.test(id) && commandMatches(read("HKCR", id + "\\shell\\open\\command"), executable, env);
  if (!capability("", "ApplicationDescription")) problems.push("no-description");
  if (capability("", "ApplicationName") !== name) problems.push("name-differs");
  for (const protocol of ["http", "https"]) if (!opens(capability("URLAssociations", protocol))) problems.push("url-" + protocol);
  for (const extension of [".htm", ".html"]) if (!opens(capability("FileAssociations", extension))) problems.push("file-" + extension.slice(1));
  const client = capability("Startmenu", "StartmenuInternet");
  if (typeof client !== "string" || !client || /[\\\r\n\0]/.test(client)) problems.push("no-startmenu-link");
  else if (!commandMatches(read(hive, "Software\\Clients\\StartMenuInternet\\" + client + "\\shell\\open\\command"), executable, env, false)) problems.push("startmenu-client");
  return problems;
}
/** findWindowsRegistration with an async reader: the same checks, with the reads of each hive in parallel. */
async function findWindowsRegistrationAsync({
  executable,
  name = REGISTERED_APPLICATION,
  read = readRegistryStringAsync,
  env = process.env,
}) {
  if (typeof executable !== "string" || !executable || typeof name !== "string" || !name || /[\r\n\0]/.test(name))
    return null;
  const found = await Promise.all(
    ["HKCU", "HKLM"].map(async (hive) => {
      const capabilities = await read(hive, "Software\\RegisteredApplications", name);
      if (
        typeof capabilities !== "string" ||
        !/^Software\\/i.test(capabilities) ||
        capabilities.length > 600 ||
        /[\r\n\0]/.test(capabilities)
      )
        return null;
      const associations = await Promise.all(["http", "https"].map((protocol) => read(hive, capabilities + "\\URLAssociations", protocol)));
      if (associations.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9_.-]{1,120}$/.test(id))) return null;
      const commands = await Promise.all(associations.map((id) => read("HKCR", id + "\\shell\\open\\command")));
      return commands.every((command) => commandMatches(command, executable, env)) ? { hive, name } : null;
    }),
  );
  return found[0] || found[1] || null;
}
/** Windows only: whether the PERSON'S default for both http and https is this program. The answer is Windows' own (the shell's association query behind
 * Electron's getApplicationInfoForProtocol), so a choice made in Settings > Default apps counts; Acira still reads no UserChoice value itself.
 * app.isDefaultProtocolClient cannot say this on Windows: it only compares HKCU\Software\Classes\<scheme>\shell\open\command, which neither the
 * setup nor Windows Settings writes, so it answered "no" with Acira chosen (26 Nov: About went on offering "Make default").
 * null = Windows gave no answer. The address only names the scheme; nothing is requested. */
async function windowsOpensWebLinksHere({ app, env = process.env }) {
  try {
    const executable = normalizedExecutable(app.getPath("exe"), env);
    // One scheme after the other (14.7): each call's shell lookup (AssocQueryString) runs on the main thread before it returns, so asking for both at once
    // put both lookups in one stretch; now a window's input is handled between them. The icon each answer carries is read off this thread by Electron.
    const handlers = [];
    for (const protocol of ["http", "https"]) handlers.push(await app.getApplicationInfoForProtocol(protocol + "://example.com/"));
    if (handlers.some((handler) => typeof handler?.path !== "string" || !handler.path)) return null;
    return handlers.every((handler) => normalizedExecutable(handler.path, env) === executable);
  } catch {
    return null;
  }
}
function createDefaultBrowserService({
  app,
  shell,
  platform = process.platform,
  registeredAppName = REGISTERED_APPLICATION,
  // May return the registration or a promise of it. The default reads the registry asynchronously, so status() never
  // blocks the main process: it answers from the last lookup and refreshes in the background (warmed at creation).
  getRegistration = () =>
    findWindowsRegistrationAsync({
      executable: app.getPath("exe"),
      name: registeredAppName,
    }),
  // Windows: true / false / null (no answer). May be a promise, like getRegistration.
  getWindowsDefault = () => windowsOpensWebLinksHere({ app }),
  now = Date.now,
  // 14.7: for this long after the service is made (at start-up), status() answers from what it knows and never asks Windows' shell by itself: that question
  // runs on the main thread (Electron's getApplicationInfoForProtocol) and starts a process to read the handler's icon, and it was asked at every start.
  // An explicit refreshDefault() (setup's default step, Settings > About, Make default) still asks at once.
  quietMs = 20000,
  browserIconLookup,
  // Windows: while Acira is the default, the old-style per-user link keys follow it (windows-legacy-default.cjs). A QA, test or rig copy never writes them.
  keepLegacy = () => {
    const identity = require("../build-identity.cjs");
    if (identity.qa || identity.test || process.env.ACIRA_BROWSER_TEST_DATA) return Promise.resolve(0);
    const executable = app.getPath("exe");
    return keepLegacyDefault({
      executable,
      name: registeredAppName,
      htmlProgId: identity.progId.replace(/\.Url$/, ".Html"),
      read: (key, value) => readRegistryStringAsync("HKCU", key, value === "" ? undefined : value),
      write: writeRegistryString,
      matches: (current, wanted) => current === wanted || (wanted.startsWith('"') && commandMatches(current, executable)),
    });
  },
  windowsBuild = require("../windows-version.cjs").currentBuild({ platform }),
}) {
  let registration = null,
    checkedAt = -Infinity,
    lookup = null;
  let windowsDefault = null,
    windowsDefaultAt = -Infinity,
    windowsDefaultLookup = null,
    followUp = null;
  const quietUntil = now() + quietMs;
  const iconLookup = browserIconLookup || createBrowserIcons({ app, platform });
  const accept = (found) => {
    registration =
      found && ["HKCU", "HKLM"].includes(found.hive) && found.name === registeredAppName
        ? { hive: found.hive, name: found.name }
        : null;
    checkedAt = now();
  };
  /** Look the registration up again; resolves when the answer is in (at once for a synchronous getter). */
  let legacyKept = false;
  // Only for an installed copy with its own per-user registration, once each time it becomes the default.
  async function settleLegacy() {
    if (windowsDefault === false) legacyKept = false;
    if (windowsDefault !== true || legacyKept) return;
    await refresh();
    if (registration?.hive !== "HKCU" || legacyKept) return;
    legacyKept = true;
    try {
      await keepLegacy();
    } catch {
      legacyKept = false;
    }
  }
  function refresh() {
    if (platform !== "win32" || !app.isPackaged) return Promise.resolve();
    if (lookup) return lookup;
    let found;
    try {
      found = getRegistration();
    } catch {
      accept(null);
      return Promise.resolve();
    }
    if (!found || typeof found.then !== "function") {
      accept(found);
      return Promise.resolve();
    }
    lookup = found.then(accept, () => accept(null)).finally(() => (lookup = null));
    return lookup;
  }
  /** Ask Windows again which program opens web links; resolves when status() has the new answer. Cheap (no program is started). */
  function refreshDefault() {
    if (platform !== "win32" || !app.isPackaged) return Promise.resolve();
    // A question asked while an older lookup is still being read must not take that one's answer: the person may have chosen in Settings after it started
    // (the window gets focus and asks again). It waits for the older one and then reads again; every caller still gets one answer read after its question.
    const startLookup = () => {
      const started = new Promise((resolve) => resolve(getWindowsDefault()))
        .catch(() => null)
        .then((answer) => {
          windowsDefault = typeof answer === "boolean" ? answer : null;
          windowsDefaultAt = now();
          void settleLegacy().catch(() => {});
        })
        .finally(() => {
          if (windowsDefaultLookup === started) windowsDefaultLookup = null;
        });
      return (windowsDefaultLookup = started);
    };
    if (!windowsDefaultLookup) return startLookup();
    if (!followUp) {
      // one follow-up is enough for any number of callers that come while the older read is still going
      followUp = windowsDefaultLookup.then(() => {
        followUp = null;
        return startLookup();
      });
    }
    return followUp;
  }
  function registered(force = false) {
    if (platform !== "win32" || !app.isPackaged) return null;
    if (force || now() - checkedAt >= 5000) void refresh();
    return registration;
  }
  // Prefetch the registration a little after startup (reg.exe, asynchronous); status() and registered() refresh it on demand anyway. Windows' own answer
  // (refreshDefault) is not prefetched: it is asked when something needs it (14.7).
  setTimeout(() => {
    void refresh();
  }, 4000).unref?.();
  // Once, well after the start-up work: a person who chose Acira in Windows long ago need not open About for the link keys to follow (settleLegacy).
  if (platform === "win32") setTimeout(() => void refreshDefault(), 90000).unref?.();
  function status() {
    let isDefault = false,
      statusKnown = true;
    if (platform === "win32" && now() >= quietUntil && now() - windowsDefaultAt >= 5000) void refreshDefault();
    if (platform === "win32") {
      // Only Windows' own answer counts. The old-style class that app.isDefaultProtocolClient reads is no sign of anything: Windows Settings never writes it, and
      // Acira now does itself (windows-legacy-default.cjs), so it would go on saying "yes" after another browser was chosen. Asked and no answer: not known.
      if (app.isPackaged) {
        isDefault = windowsDefault === true;
        if (windowsDefault === null && windowsDefaultAt !== -Infinity) statusKnown = false;
      }
    } else if (app.isPackaged)
      try {
        isDefault =
          app.isDefaultProtocolClient("http") &&
          app.isDefaultProtocolClient("https");
      } catch {
        statusKnown = false;
      }
    const installed = registered(),
      supported =
        !!app.isPackaged && (platform !== "win32" || !!installed || isDefault);
    const note = !app.isPackaged
      ? tm("defaultbrowser.noteDevelopmentRun")
      : !supported
        ? tm("defaultbrowser.noteUnregistered")
        : !statusKnown
          ? tm("defaultbrowser.noteUnknown")
          : isDefault
            ? tm("defaultbrowser.noteIsDefault")
            : tm("defaultbrowser.noteChoose");
    return { supported, isDefault, statusKnown, note };
  }
  /** Data URLs of installed browsers' own icons, keyed by browser name; browsers that aren't installed are omitted. The
   * lookup is shared (main hands the same one to Settings' import list), so each browser's file is read once per session. */
  function browserIcons(names) {
    return iconLookup.icons(names).catch(() => ({}));
  }
  async function request() {
    await Promise.all([refresh(), refreshDefault()]);
    const current = status();
    if (!current.supported || current.isDefault)
      return { ...current, requested: false };
    if (platform === "win32") {
      const key =
        registration?.hive === "HKLM"
          ? "registeredAppMachine"
          : "registeredAppUser";
      const uri =
        registration && require("../windows-version.cjs").supportsDefaultAppsDeepLink(windowsBuild)
          ? "ms-settings:defaultapps?" +
            key +
            "=" +
            encodeURIComponent(registration.name)
          : "ms-settings:defaultapps";
      await shell.openExternal(uri);
      return { ...status(), requested: true };
    }
    const http = app.setAsDefaultProtocolClient("http"),
      https = app.setAsDefaultProtocolClient("https");
    // Linux refuses both for a bare AppImage whose .desktop file is not installed: without a word the button seemed to do nothing. Say what to do.
    if (platform === "linux" && !http && !https) return { ...status(), requested: false, note: tm("defaultbrowser.noteLinuxRefused") };
    return { ...status(), requested: http || https };
  }
  /** Setup's import step shows installed browsers' icons; reading them spawns registry queries, so only a first run warms them up early. */
  function warmIcons() {
    if (platform === "win32") setTimeout(() => void browserIcons(), 0);
  }
  return { status, refreshDefault, browserIcons, warmIcons, request };
}
module.exports = {
  REGISTERED_APPLICATION,
  browserExecutables,
  readRegistryString,
  commandMatches,
  registrationProblems,
  findWindowsRegistration,
  findWindowsRegistrationAsync,
  readRegistryStringAsync,
  windowsOpensWebLinksHere,
  createDefaultBrowserService,
};
