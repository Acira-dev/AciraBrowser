// Round 3 (motion fix): switching between two new tab pages never dips to the bare ground. A page starts from a picture it already has
// (its own tab's last decoded one, else the one the page it replaced was showing), the replacing picture crossfades on the workspace
// length once it has decoded (and not at all when it is the same picture), and a resumed page does not replay its reveal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const page = read('src/features/newtab/NewTabPage.tsx');
const css = read('src/styles/new-tab-page.css').replace(/\/\*[\s\S]*?\*\//g, '');

test('decoded pictures are remembered per tab and as the last one shown, and only within the same profile owner', () => {
  assert.match(page, /const seenByTab = new Map<string, Seen>\(\)/);
  assert.match(page, /let lastSeen: Seen \| null = null/);
  assert.match(page, /const fits = \(seen: Seen \| undefined \| null\) => Boolean\(seen\) && seen!\.owner === owner && /, 'a private or other-profile picture is never carried over');
  assert.match(page, /\(!seen!\.artwork\.id\.startsWith\('template:'\) \|\| seen!\.artwork\.id === initial\.id\)/, '14.10: a theme\'s picture only to a page that shows that theme');
  assert.match(page, /fits\(own\) \? own! : fits\(lastSeen\) \? lastSeen : null/);
  assert.match(page, /seenByTab\.size > 24/, 'the per-tab memory is bounded');
  assert.match(page, /held\.size > 8/, 'the retained decoded images are bounded');
});

test('the same picture again changes nothing on screen; another one replaces a carried seed with a crossfade', () => {
  assert.match(page, /swap = old\.owner !== owner \|\| old\.src !== src/);
  assert.match(page, /crossfade: old\.owner === owner && old\.seed === 'carried'/);
  assert.match(page, /seed: old\.seed, crossfade: old\.crossfade/, 'an unchanged picture keeps its flags, so its layer is not restarted');
});

test('a seeded picture paints on the first frame without an entrance; the replacing one fades on the workspace length', () => {
  assert.match(page, /decoding=\{seed \? 'sync' : 'async'\}/);
  assert.match(css, /\.nt-art\[data-seeded\] > img\[data-current\]\s*\{\s*animation:\s*none;?\s*\}/);
  assert.match(css, /\.nt-art\[data-crossfade\] > img\[data-current\]\s*\{[^}]*animation-duration:\s*calc\(130ms \* var\(--motion-scale, 1\)\)/);
  assert.ok(css.indexOf('.nt-art[data-crossfade]') < css.indexOf('.nt-art[data-reduced] > img[data-current]'), 'the reduced-motion fade still wins');
});

test('a resumed page does not replay its reveal', () => {
  assert.match(page, /decoded\.seed === 'own' \|\| \(decoded\.seed === 'carried' && document\.documentElement\.dataset\.modeSwitch === 'workspace'\)/);
  assert.match(page, /data-resumed=\{resumed \|\| undefined\}/);
  assert.match(css, /\.nt-page\[data-resumed\]\[data-resumed\] :is\(\.nt-vapor, \.nt-glow\)\s*\{\s*animation:\s*none;?\s*\}/);
});

test('a page waits for the profile\'s own images instead of showing the first catalog painting while they load', () => {
  // The list of personal images arrives a moment after the page mounts. Until then the choice (a personal image, or a pool that
  // includes them) falls back to the first catalog painting, which flashed on every workspace switch and every new tab.
  assert.match(page, /const awaitingPersonal = artOn && personal\.pending && \(prefs\.perTab \|\| prefs\.artwork\.startsWith\('personal:'\)\)/);
  assert.match(page, /useDecodedArtwork\([^;]*awaitingPersonal\);/, 'the hold reaches the decoder');
  assert.match(page, /const target = hold \? null : candidate \?\?/, 'held: nothing new is decoded, so the shown picture (or the ground) stays');
});

test('a remote collection on a daily or hourly interval changes its picture on the same terms as the built-in ones', () => {
  // The built-in pictures follow useArtworkDay: identical all period, and changing only when the person is not typing. The remote seed read the
  // clock itself on every render, so the picture swapped right after midnight or the hour while a search was being typed.
  assert.match(page, /prefs\.hourly \? artworkDay\.toISOString\(\)\.slice\(0, 13\) : prefs\.daily \? artworkDay\.toDateString\(\) : 'fixed'/);
  assert.doesNotMatch(page, /new Date\(\)/, 'nothing in the page reads the clock during render');
});

test('reduced motion never swaps a New Tab animation for another: switching the setting with a New Tab on screen replays nothing (no dark frame)', () => {
  const fs = require('node:fs'), path = require('node:path'), root = path.join(__dirname, '..');
  for (const file of ['src/styles/new-tab-page.css', 'src/features/newtab/empty-page.css', 'src/features/newtab/aura-tip.css']) {
    const css = fs.readFileSync(path.join(root, file), 'utf8');
    // every rule that applies only with motion reduced (Acira's setting, the system's, or the page's own data-reduced) may change timing and the movement variables, never the animation itself
    const reducedRules = [...css.matchAll(/([^{}]*(?:data-reduced-motion|data-reduced\]|prefers-reduced-motion)[^{}]*)\{([^{}]*)\}/g)];
    for (const [, selector, body] of reducedRules) assert.doesNotMatch(body, /(^|[;\s])animation(-name)?\s*:/, `${file}: ${selector.trim().slice(0, 90)}`);
    // and every rule inside the system setting's own block (@media (prefers-reduced-motion: reduce) { ... })
    for (const [, inner] of css.matchAll(/@media[^{]*prefers-reduced-motion[^{]*\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g))
      for (const [, selector, body] of inner.matchAll(/([^{}]*)\{([^{}]*)\}/g)) assert.doesNotMatch(body, /(^|[;\s])animation(-name)?\s*:/, `${file}: @media reduce ${selector.trim().slice(0, 80)}`);
  }
  // the app's own blankets (Acira's look, important, and the plain one): nothing moves, nothing is taken away (a removed animation given back replays)
  const frost = fs.readFileSync(path.join(root, 'src/frost-preview.css'), 'utf8'), plain = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8');
  assert.match(frost, /\.app\.style-acira\[data-reduced-motion=true\] \*::after\{transition:none!important;animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important\}/);
  assert.match(plain, /\.app\[data-reduced-motion=true\] \*:after\{transition:none;animation-duration:0s;animation-delay:0s;animation-iteration-count:1\}/);
  for (const [name, text] of [['frost-preview.css', frost], ['styles.css', plain]]) assert.doesNotMatch(text, /\.app(\.style-acira)?\[data-reduced-motion=true\] \*(::?after)?\{[^}]*animation:none/, `${name}: the blanket never takes an animation away`);
  const page = fs.readFileSync(path.join(root, 'src/styles/new-tab-page.css'), 'utf8');
  assert.match(page, /@keyframes nt-image-swap \{ from \{ opacity: 0; transform: scale\(var\(--nt-swap-scale, 1\.008\)\); \}/, 'the picture\'s own swap, its movement a variable');
  assert.match(page, /\.app\[data-reduced-motion='true'\] \.nt-art > img\[data-current\] \{ animation-duration: 80ms; animation-timing-function: linear; --nt-swap-scale: 1; \}/);
  assert.match(page, /\.app\[data-reduced-motion='true'\] \.nt-page \.nt-vapor \{ animation-duration: 90ms; animation-timing-function: linear; animation-delay: 0s; --nt-rise: 0px; --nt-vapor-blur: 0px; \}/);
});
