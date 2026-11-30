// Memory (13.3): the main-process bundle is held by Electron as one byte per character only when it is plain ASCII, and the twelve catalogs
// a person is not using are stored packed. Neither may change what the program does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {build as esbuild} from 'esbuild';
import {oneByteSource, sameProgram, hasWideText} from '../scripts/one-byte-source.mjs';
import {bundleDesktop, runtimeAlias, workingTreeSource, packedCatalogs, PACKED_CATALOG} from '../scripts/desktop-bundle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = code => vm.runInNewContext(code);

test('ASCII text is returned as it is', () => {
  const text = 'var a = /Rucktaste|Retour/; // cafe\nvar b = "Uni";';
  assert.equal(oneByteSource(text), text);
  assert.equal(hasWideText(text), false);
});

test('accented Latin letters are escaped too: Electron holds a script with any non-ASCII character as two-byte text', () => {
  const text = 'var r = /Rücktaste|Retour arrière/; // café\nvar s = "ok";';
  const out = oneByteSource(text);
  assert.equal(hasWideText(out), false);
  assert.equal(out, 'var r = /R\\u00FCcktaste|Retour arri\\u00E8re/; // caf\\u00E9\nvar s = "ok";');
  assert.equal(sameProgram(text, out), null);
  assert.equal(run(`${out}; r.test("Rücktaste") + "|" + r.test("Rucktaste")`), 'true|false');
});

test('a regular expression with full-width brackets means the same with escapes', () => {
  const text = 'var r = /Alt\\+[^+()（）\\s]+\\+N/;';
  const out = oneByteSource(text);
  assert.equal(hasWideText(out), false);
  assert.equal(out, 'var r = /Alt\\+[^+()\\uFF08\\uFF09\\s]+\\+N/;');
  assert.equal(sameProgram(text, out), null);
  for (const sample of ['Alt+Shift+N', 'Alt+（Umschalt）+N', 'Alt+Maj+N', 'Alt+(x)+N', 'Alt+x+y+N'])
    assert.equal(run(`${out}; r.test(${JSON.stringify(sample)})`), run(`${text}; r.test(${JSON.stringify(sample)})`), sample);
});

test('strings, templates, astral characters and combining ranges keep their value', () => {
  const text = 'var s = "\\u2026 ok…", t = `${1}…${2}`, r = /[̀-ͯ]/g, e = /😀/u, f = /[😀-😎]/u;';
  const out = oneByteSource(text);
  assert.equal(hasWideText(out), false);
  assert.equal(sameProgram(text, out), null);
  const pick = code => run(`${code}; JSON.stringify([s, t, "e\\u0301".replace(r, ""), e.test("\\u{1F600}"), f.test("\\u{1F60A}"), f.test("a")])`);
  assert.equal(pick(out), pick(text));
});

test('a backslash before the character still escapes exactly that character', () => {
  const odd = 'var r = /a\\（b/, s = "x\\（y";', even = 'var r = /a\\\\（b/, s = "x\\\\（y";';
  for (const text of [odd, even]) {
    const out = oneByteSource(text);
    assert.equal(hasWideText(out), false);
    assert.equal(sameProgram(text, out), null, text);
    const probe = code => run(`${code}; JSON.stringify([s, r.test("a（b"), r.test("a\\\\（b")])`);
    assert.equal(probe(out), probe(text));
  }
  assert.equal(run(`${oneByteSource(odd)}; s`), 'x（y');
  assert.equal(run(`${oneByteSource(even)}; s`), 'x\\（y');
});

test('comments lose nothing: a line separator still ends a // comment', () => {
  const text = 'var x = 0; // see… x = 5;\n/* “quoted” – dash */ x += 1;';
  const out = oneByteSource(text);
  assert.equal(hasWideText(out), false);
  assert.equal(run(`${out}; x`), 6);
  assert.equal(run(`${text}; x`), 6);
});

test('what an escape cannot keep identical stops the build instead of changing a meaning', () => {
  assert.throws(() => oneByteSource('var t = String.raw`a…b`;'), /tagged template/);
  assert.throws(() => oneByteSource('var Ω = 1;'), /identifier/);
  assert.throws(() => oneByteSource('var s = "a\\ b…";'), /line continuation/);
});

test('sameProgram sees a changed value', () => {
  assert.notEqual(sameProgram('var r = /a（/;', 'var r = /a）/;'), null);
  assert.notEqual(sameProgram('var s = "a…";', 'var s = "a...";'), null);
  assert.notEqual(sameProgram('var s = 1 + 2;', 'var s = 1 - 2;'), null);
  assert.equal(sameProgram('var s = 1 + 2; // …', 'var s = 1 + 2; // \\u2026'), null);
});

test('every catalog stored packed unpacks to the same object, English stays plain', async () => {
  const packed = (await fs.readdir(path.join(root, 'src/i18n'))).filter(name => PACKED_CATALOG.test(path.join(root, 'src/i18n', name)));
  assert.equal(packed.length, 12, 'the twelve other languages');
  assert.equal(PACKED_CATALOG.test(path.join(root, 'src/i18n/en.json')), false);
  for (const name of packed) {
    const file = path.join(root, 'src/i18n', name);
    const result = await esbuild({stdin: {contents: `module.exports = require(${JSON.stringify(file)});`, resolveDir: root}, bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', plugins: [packedCatalogs()]});
    const code = result.outputFiles[0].text;
    assert.equal(code.includes('brotliDecompressSync'), true, name);
    const module = {exports: {}};
    new Function('module', 'exports', 'require', code)(module, module.exports, (id) => { if (id === 'node:zlib') return globalThis.process.getBuiltinModule('node:zlib'); throw new Error(id); });
    assert.deepStrictEqual(module.exports, JSON.parse(await fs.readFile(file, 'utf8')), `${name} unpacks to its file`);
    assert.ok(code.length < (await fs.stat(file)).size * 0.4, `${name} is stored packed (${code.length} of ${(await fs.stat(file)).size} bytes)`);
  }
  // Every locale main.ts can load is one of the packed ones (a language added later must be added to PACKED_CATALOG too).
  const main = await fs.readFile(path.join(root, 'src/i18n/main.ts'), 'utf8');
  const loaded = [...main.matchAll(/require\('\.\/([\w-]+)\.json'\)/g)].map(match => match[1]).sort();
  assert.deepEqual(loaded, packed.map(name => name.replace('.json', '')).sort());
});

test('the release bundle is plain ASCII and smaller for it', async () => {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'acira-onebyte-'));
  try {
    const result = await bundleDesktop({root, output, plugins: [runtimeAlias(root), workingTreeSource(root)]});
    assert.deepEqual(result.warnings, []);
    for (const file of ['desktop/main.cjs', 'desktop/browser-services/filter-engine-worker.cjs']) {
      const code = await fs.readFile(path.join(output, file), 'utf8');
      assert.equal(hasWideText(code), false, `${file} is plain ASCII, so the main process keeps one byte per character`);
      new vm.Script(code, {filename: file});
    }
    // b14 integration (round 15): Beta 14 whole is 9,443,777 bytes (238be97a), over 9 MiB; the line proves the catalogs are packed (12.4 MB unpacked), so 9.25 MiB (as earlier work' 136ad5fb7)
    // b14 integration (round 17c): 9.5 MiB. This guard is here to catch the 12.4 MB bundle (catalogs unpacked, or text kept two bytes a character); the Seamless reveal fixes
    // (earlier work / earlier work) add about 8 KB of main-process code and took Beta 14 to 9,700,361 bytes (9.2510 MiB), still plain ASCII with the catalogs packed.
    // an earlier build touchpad swipe (22 Nov): the Windows / Linux two-finger swipe (touchpad-phases.cjs, touchpad-log.cjs, the swipe controller's web path, its setting and 13 x 2 strings) adds about 24 KB of main-process code, taking the line from 9,961,154 (318 bytes under 9.5 MiB) to 9,985,344 bytes (9.5228 MiB), still plain ASCII with the catalogs packed.
    // 14.2 (22 Nov 2026): 9.75 MiB for the whole 14.2 line (the swipe above, and two new update sentences in 13 languages, D141, add 833 bytes more). The guard
    // still catches what it is for (12.4 MB: catalogs unpacked, or text kept two bytes a character).
    // 14.4 site notifications (24 Nov 2026): WHICH TREE: this measures desktop/main.cjs bundled from the tree the test runs in, and the bundle carries each
    // module's path, so the same commit measures 58,738 bytes more in a checkout under /tmp (its paths to the shared node_modules are longer) than in a
    // worktree beside them. Measured in one tree, the panel's main-process half (its store, the sessions it attaches to only while In Acira, the IPC, the
    // routing, the worker's permission check, the validation, 17 words in 13 catalogs) adds 35,385 bytes to the line fc9b4b692. In a worktree: the line
    // about 10,213,250, with the panel 10,248,633, over 9.75 MiB (10,223,616). Raised to 9.80 MiB (10,276,044): 27,411 bytes left. Still catches 12.4 MB.
    // 14.5 (25 Nov 2026): the five 14.5 branches together (battery: request memo and edge-poller sleep; extension questions bounded; invite links and points
    // with their words in 13 catalogs; the popup hand-shake bound; D187's caption strip) take the line in this worktree to 10,279,031 bytes, 2,987 over 9.80 MiB.
    // Raised to 9.90 MiB (10,380,902): about 100 KB left. Still catches 12.4 MB.
    // Launch plan, sync engine (26 Nov 2026): desktop/sync/ (the service, the client, the seal, the merge, the section adapters and their window host; about 78 KB of code and 20 KB of comments, shipped OFF) takes the bundle
    // in this worktree from 10,345,139 bytes (the accounts line, 35,763 under 9.90 MiB) to 10,428,922, 48,020 over. Raised to 10.00 MiB (10,485,760): about 56 KB left. Still catches 12.4 MB.
    // Accounts round 3 and sync joined (launch-sync, 26 Nov 2026): measured in this worktree the joined bundle is 10,433,365 bytes, 52,395 under 10.00 MiB and 52,463 over 9.90 MiB, so the 10.00 MiB raise stays. Of it,
    // desktop/account/ is 57,289 bytes and desktop/sync/ is 80,772 bytes (esbuild's bytesInOutput per input; both ship OFF). Still catches 12.4 MB.
    // Round 4 S1 (26 Nov 2026): saved-passwords, history, sign-back-in list and identity kinds (four adapters, the engine's days and identity rounds, the vault's sync calls, the identity module's facts and keep-aside, about 94 KB with
    // their comments; all shipped OFF) take the bundle in this worktree from 10,433,365 bytes to 10,527,152 (the 13 x 25 new words are in the catalogs, not in this file), 41,392 over 10.00 MiB. Raised to 10.10 MiB (10,590,617): about 63 KB left. Still catches 12.4 MB.
    // Cloud 2 (26 Nov 2026): the four round 4 pieces joined (S1 passwords, history, sign-back-in list, identity; S2 favorites, customize, tabs; P3 your computers, two-step, recovery key; P4 the move: functions,
    // migrations and the copy script live outside the bundle, only the address list is in it); all shipped OFF. Measured in this worktree (esbuild, the same plugins as this test), the base 7079f756e is 10,476,745
    // bytes; S1 alone 10,527,152 (+50,407), S2 alone 10,507,704 (+30,959), P3 alone 10,543,694 (+66,949), P4 alone 10,477,436 (+691). Joined: 10,625,826 bytes (desktop/account/ 102,734 of it, desktop/sync/ 142,184),
    // 35,209 over 10.10 MiB. Set once to 10.1875 MiB (10,682,368, the smallest step of 64 KiB that holds the joined bundle plus 16 KB): 56,542 bytes left. Still catches 12.4 MB.
    // 14.6 (26 Nov 2026): the day's main-process work (the Share card, the page timeline, Easy Files' last folder per site, the popup glass hand-shake (D199),
    // the mute rework, the side panel content) takes the line fd90dcb38 in this worktree to 10,693,056 bytes, 10,688 over 10.1875 MiB. Raised one 64 KiB step to
    // 10.25 MiB (10,747,904): 54,848 bytes left. Still catches 12.4 MB.
    // 14.7 (29 Nov 2026): the edge light's hold (desktop/light-hold.cjs and its hooks in main.cjs, about 5 KB bundled) took the line in this worktree to
    // 10,748,584 bytes, 680 over 10.25 MiB. Raised to 10.26 MiB (10,758,389): about 9.6 KB left. Still catches 12.4 MB.
    assert.ok((await fs.stat(path.join(output, 'desktop/main.cjs'))).size < 10.26 * 1024 * 1024, 'the catalogs of the other languages are packed (the bundle was 12.4 MB)');
  } finally { await fs.rm(output, {recursive: true, force: true}); }
});
