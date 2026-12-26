// R3-76: the ink of the shortcut labels follows the painting behind them (src/features/newtab/labelInk.ts, pure parts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LABEL_BAR, LABEL_SHADE_MAX, SCRIM_STOPS, coverPlacement, groundOf, inkContrast, inkFromColor, labelLook, labelShade, luminance, pickInk, scrimLeaves, shadedContrast, type Pixel } from '../src/features/newtab/labelInk';

test('luminance is the WCAG relative luminance', () => {
  assert.equal(luminance(0, 0, 0), 0);
  assert.ok(Math.abs(luminance(255, 255, 255) - 1) < 1e-9);
  assert.ok(Math.abs(luminance(255, 0, 0) - 0.2126) < 1e-4);
});

test('pale ground takes near-black ink, dark ground white ink, and both reach 4.5:1 on their own', () => {
  for (const [name, ground, ink] of [['pale cream', 0.62, 'dark'], ['near white', 0.9, 'dark'], ['dark wood', 0.04, 'light'], ['black', 0, 'light']] as const) {
    assert.equal(pickInk({ dark: ground, light: ground }), ink, name);
    const c = inkContrast({ dark: ground, light: ground });
    assert.ok(c[ink] >= 4.5, `${name}: ${c[ink].toFixed(1)}`);
  }
});

test('a mixed ground is judged by its worst case: the lightest tenth for white ink, the darkest tenth for dark ink', () => {
  const half = [...Array(50).fill(0.02), ...Array(50).fill(0.7)];
  const ground = groundOf(half);
  assert.ok(ground.dark <= 0.02 && ground.light >= 0.7);
  const c = inkContrast(ground);
  assert.ok(c.light < 2 && c.dark < 2, 'neither ink is clean on a split ground, so the label keeps the dark default and its glow');
  assert.equal(pickInk({ dark: 0.5, light: 0.5 }), 'dark');
});

test('object-fit: cover placement follows object-position', () => {
  const box = { width: 1000, height: 500 }, natural = { width: 2000, height: 2000 };
  const centre = coverPlacement(box, natural, '50% 50%');
  assert.equal(centre.scale, 0.5);
  assert.equal(centre.x + 0, 0);
  assert.equal(centre.y, -250);
  assert.equal(coverPlacement(box, natural, '50% 0%').y + 0, 0);
  assert.equal(coverPlacement(box, natural, '50% 100%').y, -500);
  assert.equal(coverPlacement(box, natural, undefined).y, -250);
});

test('a catalog average color is enough when the pixels cannot be read', () => {
  assert.equal(inkFromColor('#d2ca99'), 'dark');
  assert.equal(inkFromColor('#2d2a1d'), 'light');
  assert.equal(inkFromColor('rgb(1 2 3)'), undefined);
  assert.equal(inkFromColor(undefined), undefined);
});

const css = readFileSync(new URL('../src/styles/new-tab-page.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
test('EVERY WORD READABLE: the ground is read under the page\'s own scrim, stop by stop', () => {
  const scrim = /--nt-scrim: linear-gradient\(([^;]+)\);/.exec(css)![1]!;
  assert.deepEqual([...scrim.matchAll(/rgb\(0 0 0 \/ ([.\d]+)\)(?: (\d+)%)?/g)].map((m, i, all) => [m[2] ? Number(m[2]) / 100 : i === all.length - 1 ? 1 : 0, Number(m[1])]), SCRIM_STOPS.map(s => [...s]));
  assert.equal(scrimLeaves(0), .7); assert.equal(+scrimLeaves(.5).toFixed(3), .9); assert.equal(+scrimLeaves(1).toFixed(3), .62); assert.equal(+scrimLeaves(.19).toFixed(3), .8);
});
test('EVERY WORD READABLE: on any one colour behind it a tile\'s name reads 4.5:1 without its glow, and has a shade only where neither ink reads by itself', () => {
  let shaded = 0, most = 0;
  for (let r = 0; r <= 255; r += 17) for (let g = 0; g <= 255; g += 17) for (let b = 0; b <= 255; b += 17) {
    const px: Pixel[] = [[r, g, b]], first = pickInk({ dark: luminance(r, g, b), light: luminance(r, g, b) }), look = labelLook(px, first);
    assert.ok(shadedContrast(px[0]!, look.ink, look.shade) >= 4.5, `${r} ${g} ${b}: ${look.ink} ${look.shade}`);
    if (look.shade) { shaded++; most = Math.max(most, look.shade); assert.ok(shadedContrast(px[0]!, first, 0) < LABEL_BAR); } else if (!labelShade(px, first)) assert.equal(look.ink, first, 'the ink stays where it reads');
  }
  assert.ok(shaded > 0 && most <= .25, `an even ground needs little: ${shaded} colours, at most ${most}`);
});
test('EVERY WORD READABLE: a busy ground is judged by its flecks, and the shade is the least that serves them', () => {
  const rain: Pixel[] = [...Array(94).fill([40, 44, 60]), ...Array(6).fill([190, 196, 214])], calm: Pixel[] = Array(100).fill([40, 44, 60]);
  assert.equal(labelShade(calm, 'light'), 0); const shade = labelShade(rain, 'light'); assert.ok(shade > .2 && shade <= LABEL_SHADE_MAX, String(shade));
  assert.ok(shadedContrast([190, 196, 214], 'light', shade) >= LABEL_BAR && shadedContrast([190, 196, 214], 'light', shade - .02) < LABEL_BAR); assert.equal(labelShade([], 'light'), 0);
  assert.equal(labelLook([...Array(50).fill([230, 220, 200]), ...Array(50).fill([200, 190, 170])], 'dark').shade, 0);
});
test('the shade lies behind the words only: no box and no line, out of the label\'s own clip, gone where the system draws its own colours', () => {
  const rule = /\.nt-tile\[data-shade\]::before \{([^}]*)\}/.exec(css)![1]!;
  assert.match(rule, /mask: linear-gradient\(90deg, transparent/); assert.match(rule, /mask-composite: intersect/); assert.match(rule, /pointer-events: none/); assert.match(rule, /z-index: -1/); assert.doesNotMatch(rule, /border|box-shadow|border-radius|outline/);
  assert.match(css, /@media \(forced-colors: active\) \{ [^{]*\.nt-tile\[data-shade\]::before \{ display: none; \} \}/);
});
