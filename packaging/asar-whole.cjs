'use strict';
// An app.asar is WHOLE on disk before anybody reads, hashes or signs it.
// @electron/asar's createPackage / createPackageWithOptions end their write stream and return without waiting for it (lib/disk.js: `return out.end()`), so the last files' bytes can still be
// on their way when the call comes back. Something that reads the archive at once then finds zeros where a file should be, and a signature made in that moment would seal a file that is still
// changing. Measured on 25 Dec 2026 with a small folder: 8 of 4,846 packs alone and 711 of 9,459 with ten running side by side were read short, each time 342 bytes under the size the archive
// had 50 ms later (in a test list that was one chance red: "carries no guard build stamp").
// The size an archive must reach is in its own header, and the header is on disk before the library goes on to the files: 8 bytes, the header, then every packed file at its offset
// (unpacked files, such as *.node, live beside the archive and are copied before the call returns).
const fs = require('node:fs');

/** The size `archive` has once it is whole, read from its own header. */
function wholeSize(archive, asar = require('@electron/asar')) {
  const { header, headerSize } = asar.getRawHeader(archive);
  let end = 0;
  const walk = (node) => { for (const entry of Object.values((node && node.files) || {})) { if (entry.files) walk(entry); else if (!entry.unpacked && entry.offset !== undefined) end = Math.max(end, Number(entry.offset) + Number(entry.size || 0)); } };
  walk(header);
  return 8 + headerSize + end;
}

/** Returns the archive's size once it is whole. After `limitMs` (default 60 s) it throws a plain error that names the file and both sizes. `stat` and `sleep` can be given by a test. */
async function waitForWholeAsar(archive, { asar, limitMs = 60000, everyMs = 5, stat = (file) => fs.statSync(file).size, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const whole = wholeSize(archive, asar);
  for (let waited = 0, size = stat(archive); size < whole; size = stat(archive)) {
    if (waited >= limitMs) throw new Error(`${archive} is not whole: ${size} of ${whole} bytes on disk after ${Math.round(limitMs / 1000)} s. The pack did not finish writing; nothing may read, hash or sign it.`);
    await sleep(everyMs); waited += everyMs;
  }
  return whole;
}

/** Packs `source` into `archive` (createPackageWithOptions) and comes back only when the archive is whole. Returns its size. */
async function packWholeAsar(source, archive, options = {}, deps = {}) {
  const asar = deps.asar || require('@electron/asar');
  await asar.createPackageWithOptions(source, archive, options);
  return waitForWholeAsar(archive, { ...deps, asar });
}

module.exports = { wholeSize, waitForWholeAsar, packWholeAsar };
