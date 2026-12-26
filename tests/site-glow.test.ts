import test from 'node:test';
import assert from 'node:assert/strict';
import { fromOklch, contrast } from '../src/ui/colorMath';
import { frameReadability, type SiteTintBase } from '../src/ui/siteTint';
import { glowColour, glowPeak, glowRowFrom, isBrandColour, rowReads, siteGlowColors, DESK_MIDDLE, LIGHT_DOWN_MOST, LIGHT_LEAST, LIGHT_LEAST_FIELD, LIGHT_STEP, ROW_SHARE, ROW_WANT, ROW_WANT_PRESSED, SITE_GLOW_LEVELS, SITE_GLOW_STRENGTH, type GlowRow } from '../src/ui/siteGlow';
import { studyFinish, themeTokens } from '../src/ui/theme';
import fs from 'node:fs';
import { createInitialState } from '../src/runtime/core';
import { palettePreference } from '../src/runtime/appearancePalettes';
import { appearancePalettes } from '../src/runtime/appearancePalettes';

function baseOf(preset: string, dark: boolean): SiteTintBase {
  const p = appearancePalettes.find(item => item.name === preset)!, f = studyFinish({ colorPreset: p.name, browserTint: p.tint, accentColor: p.accent }, dark);
  const hex = '#' + f['--sidebar-rgb'].split(' ').map(n => Number(n).toString(16).padStart(2, '0')).join('');
  return { dark: f['--sidebar-tone'] === 'dark', frame: hex, ink: f['--sidebar-ink'], muted: f['--sidebar-muted'], accent: f['--chrome-accent'], marker: f['--sidebar-selection-marker'] };
}
const BASES = appearancePalettes.flatMap(p => [false, true].map(dark => ({ name: `${p.name}/${dark ? 'dark' : 'light'}`, base: baseOf(p.name, dark) })));
const SWEEP: string[] = [];
for (const L of [.3, .5, .7, .9]) for (const C of [.03, .08, .16, .3]) for (let h = 0; h < 360; h += 30) SWEEP.push(fromOklch(L, C, h * Math.PI / 180));
const SAMPLES = ['#FF0033', '#1ED760', '#FF4500', '#0000FF', '#FFD60A', '#00FFFF', '#FF3EA5', '#00E000'];

test('the glow at its peak keeps AA for ink and secondary ink, and 3:1 for the accent and marker, on every finish and colour', () => {
  let n = 0, gated = 0, none = 0, weakest = 99;
  for (const { name, base } of BASES) for (const color of [...SAMPLES, ...SWEEP]) for (const strength of [0, .5, 1]) {
    const g = siteGlowColors({ color, strength }, base); n++;
    if (g.note === 'none') { none++; continue; }
    if (g.note === 'gated') gated++;
    const r = frameReadability(base, g.peak, base.ink, base.muted, base.dark);
    assert.ok(r.ink >= 4.5 && r.muted >= 4.5 && r.marksOk, `${name} ${color} ${strength}: ink ${r.ink.toFixed(2)} muted ${r.muted.toFixed(2)} on peak ${g.peak}`);
    weakest = Math.min(weakest, r.muted);
    assert.ok(g.opacity >= .12 && g.opacity <= .55, 'opacity stays in the range from the New Tab\'s own .12 to .55');
  }
  console.log(`glow AA sweep: ${n} combinations, ${gated} gated, ${none} with no glow (no hue or strength 0), weakest secondary ink at the peak ${weakest.toFixed(2)}:1`);
});

test('the peak is the strongest pixel: screen in dark, normal in light, never past the finish\'s band', () => {
  const base = BASES.find(b => b.name === 'Porcelain/dark')!.base, light = BASES.find(b => b.name === 'Porcelain/light')!.base;
  const d = siteGlowColors({ color: '#FF0033', strength: 1 }, base), l = siteGlowColors({ color: '#FF0033', strength: 1 }, light);
  assert.ok(contrast(d.peak, base.frame) < 3 && contrast(l.peak, light.frame) < 2.2, 'a wash, not a fill');
  assert.equal(glowPeak('#000000', '#ffffff', .5, true), '#808080');
  assert.equal(glowPeak('#ffffff', '#000000', .5, false), '#808080');
});

test('colour source follows researcher A\'s accent order, on his measured values', () => {
  // YouTube: favicon #ff0033, theme-color #ffffff (a white page)
  assert.deepEqual(glowColour({ favicon: '#ff0033', themeColor: '#ffffff', edge: '#ffffff' }), { color: '#ff0033', from: 'favicon' });
  // Reddit: theme-color #000000 (wrong over a white page) must lose to the favicon's #ff4500
  assert.deepEqual(glowColour({ favicon: '#ff4500', themeColor: '#000000', edge: '#ffffff' }), { color: '#ff4500', from: 'favicon' });
  // Spotify: favicon #1ed760 over a black top edge
  assert.deepEqual(glowColour({ favicon: '#1ed760', edge: '#000000' }), { color: '#1ed760', from: 'favicon' });
  // Wikipedia, Notion (white tiles), GitHub (near-black favicon, near-black theme-color): no glow, not black
  assert.deepEqual(glowColour({ favicon: '#fefefe', edge: '#ffffff' }), {});
  assert.deepEqual(glowColour({ favicon: '#ffffff', edge: '#ffffff' }), {});
  assert.deepEqual(glowColour({ favicon: '#171515', themeColor: '#1e2327', edge: '#ffffff' }), {});
  // the team's order (theme-color, edge, favicon) agrees where theme-color is a brand colour and differs where it is not
  assert.deepEqual(glowColour({ favicon: '#ff4500', themeColor: '#000000' }, 'surface-first'), { color: '#ff4500', from: 'favicon' });
  assert.deepEqual(glowColour({ favicon: '#1db954', themeColor: '#ffd60a' }, 'surface-first'), { color: '#ffd60a', from: 'themeColor' });
  assert.equal(isBrandColour('#808080'), false); assert.equal(isBrandColour('#101010'), false); assert.equal(isBrandColour('#ff0000'), true);
});
test('levels', () => assert.ok(SITE_GLOW_LEVELS.soft < SITE_GLOW_LEVELS.rich && SITE_GLOW_LEVELS.rich <= .55));

// THE ROW ALONG THE TOP (Beta 15, build 38). With the tabs along the top the wash's middle lies on the toolbar row: the open tab's surface, the address box's fill on it, "Review"'s
// plate on the box. Read in the app on a page of a strong colour, Site color on Rich: "Review" 4.20:1 pressed on Burgundy in Light on Matte; nothing short at Soft, nor with the
// tabs in the sidebar. The gate counts that row now, and turns the light DOWN before it takes colour out; a light that reads is left to the digit.
const settings = createInitialState().settings;
const own = (c: string, material: string) => ({ colourSource: 'own', colorPreset: 'Own', browserTint: c, accentColor: c, ownColours: [c], frameGradient: [], frameMaterial: material });
const ROWS: [string, Record<string, unknown>][] = [
  ['stock, Glass 64', {}], ['stock, Glass 40', { glassOpacity: 40 }], ['stock, Matte', { frameMaterial: 'matte' }], ['stock, Glossy', { frameMaterial: 'glossy' }],
  ...appearancePalettes.flatMap(p => [[`${p.name}, Glass 64`, { ...palettePreference(p) }], [`${p.name}, Matte`, { ...palettePreference(p), frameMaterial: 'matte' }]] as [string, Record<string, unknown>][]),
  ...['#5b6ee1', '#ff00aa', '#a5bd75', '#ffff00', '#0055ff', '#39ff14'].flatMap(c => [[`own ${c}, Glass`, own(c, 'glass')], [`own ${c}, Matte`, own(c, 'matte')], [`own ${c}, Glossy`, own(c, 'glossy')]] as [string, Record<string, unknown>][]),
];
const wears = (look: Record<string, unknown>, dark: boolean) => { const t = themeTokens({ ...settings, ...look } as never, dark) as Record<string, string>, hexOf = (v: string) => '#' + v.split(' ').map(n => Number(n).toString(16).padStart(2, '0')).join('');
  return { t, row: glowRowFrom(name => t[name] ?? ''), base: { dark: t['--sidebar-tone'] === 'dark', frame: hexOf(t['--sidebar-rgb']), ink: t['--sidebar-ink'], muted: t['--sidebar-muted'], accent: t['--chrome-accent'], marker: t['--sidebar-selection-marker'] } as SiteTintBase }; };
/** whether the row reads with the wash at `light`: the box's row gets ROW_SHARE.box of it, the open tab's name ROW_SHARE.tab */
const readsAt = (row: GlowRow, g2: string, light: number, dark: boolean) => rowReads(row, glowPeak(row.frame, g2, light * ROW_SHARE.box, dark), glowPeak(row.frame, g2, light * ROW_SHARE.tab, dark));

test('with the tabs along the top the gate counts the row the wash lies on (the open tab\'s name on its surface, the address box\'s fill, "Review"\'s plate): the light is turned down, never further than the words need and never by more than 15 points, its colour is not touched and it is never switched off for the row; a light that reads is left to the digit', () => {
  let n = 0, same = 0, down = 0, floor = 0, most = 0, mostWhere = '', soft = 0, field = 0; const levels = ['soft', 'rich'] as const;
  for (const [name, look] of ROWS) for (const dark of [true, false]) { const { row, base } = wears(look, dark); assert.ok(row, `${name}: the row is read off the look's tokens`);
    for (const level of levels) for (const color of SAMPLES) { const strength = SITE_GLOW_STRENGTH[level], was = siteGlowColors({ color, strength }, base), now = siteGlowColors({ color, strength, row }, base), key = `${name}, ${dark ? 'Dark' : 'Light'}, ${level}, ${color}`; n++;
      if (!was.opacity) { assert.deepEqual(now, was, `${key}: no light before, none now`); continue; }
      if (readsAt(row!, was.g2, was.opacity, base.dark)) { assert.deepEqual(now, was, `${key}: the words read in the light as it was: byte for byte`); same++; continue; }
      // the words did not read: less light, the same colours, no less than it takes, never more than 15 points less, never off
      // (on a field of your own colours, Glossy, down to Soft's own 30 %: the words go before the light, and Rich is never under Soft)
      const least = Math.max(LIGHT_LEAST, Math.min(Math.round((was.opacity - LIGHT_DOWN_MOST) * 100) / 100, row!.field ? LIGHT_LEAST_FIELD : 1)); down++; if (level === 'soft') soft++; if (row!.field) field++;
      assert.equal(now.note, 'gated'); assert.ok(now.opacity < was.opacity && now.opacity >= least - 1e-9, `${key}: ${was.opacity} to ${now.opacity}, never under ${least}`); assert.deepEqual([now.g1, now.g2, now.g3], [was.g1, was.g2, was.g3], `${key}: no colour taken out`);
      if (now.opacity > least + 1e-9) { assert.ok(readsAt(row!, now.g2, now.opacity, base.dark), `${key}: the words read at ${now.opacity}`); assert.ok(!readsAt(row!, now.g2, Math.round((now.opacity + LIGHT_STEP) * 100) / 100, base.dark), `${key}: one step more light would not read`); } else floor++;
      if (level === 'rich') { assert.ok(now.opacity >= (row!.field ? LIGHT_LEAST_FIELD : .4) - 1e-9, `${key}: Rich never under ${row!.field ? '30 % on a field of own colours' : '40 %'} (${now.opacity})`); assert.equal(!!row!.field, /^own .*Glossy$/.test(name), `${name}: only your own colours on Glossy have the field on top`); }
      if (was.opacity - now.opacity > most) { most = was.opacity - now.opacity; mostWhere = `${key}: ${was.opacity} to ${now.opacity}`; } }
  }
  console.log(`glow row sweep: ${n} cases; the light as it was in ${same}, turned down in ${down} (${soft} of them on Soft, ${field} on a field of own colours; ${floor} down to the least the gate goes); turned down the most: ${mostWhere}`);
  assert.ok(same > down, 'most looks keep their light'); assert.ok(down > 0, 'and some needed less');
  assert.deepEqual([{ ...ROW_SHARE }, ROW_WANT, ROW_WANT_PRESSED, LIGHT_STEP, LIGHT_LEAST, LIGHT_DOWN_MOST, LIGHT_LEAST_FIELD], [{ tab: .9, box: .65 }, 4.9, 4.6, .02, .12, .15, .3]); assert.deepEqual({ ...DESK_MIDDLE }, { dark: '#545454', light: '#b8b8b8' });
});

test('the looks read in the app (25 Dec, a page of a strong colour, tabs along the top): Rich is turned down a little where "Review" fell short, and stays Rich; Soft and the looks that read are as they were', () => {
  const at = (look: Record<string, unknown>, dark: boolean, level: 'soft' | 'rich') => { const { row, base } = wears(look, dark); return [siteGlowColors({ color: '#ffcc00', strength: SITE_GLOW_STRENGTH[level] }, base).opacity, siteGlowColors({ color: '#ffcc00', strength: SITE_GLOW_STRENGTH[level], row }, base).opacity]; };
  const burgundy = { ...palettePreference(appearancePalettes.find(p => p.name === 'Burgundy')!), frameMaterial: 'matte' };
  // Burgundy in Light on Matte: 4.77 / 4.41 / 4.20 at Rich in the app with the light at 55 %, 5.19 / 4.72 / 4.47 at 45 %: a little less light is enough (the pointer's 4.5)
  { const [was, now] = at(burgundy, false, 'rich'); assert.equal(was, .55); assert.ok(now < was && now >= .4 && now > SITE_GLOW_LEVELS.soft + .09, `Rich on Burgundy in Light on Matte: ${now}`); }
  { const [was, now] = at(burgundy, false, 'soft'); assert.equal(now, was, 'Soft read there (5.80 / 5.31 / 5.01 in the app)'); assert.ok(Math.abs(was - .3) < .001); }
  // stock Dark on Matte read 6.10 / 5.50 / 5.18 at Rich: untouched. On Glass the toolbar is taken over a middling bright desktop now (the app read 4.34 pressed there with the
  // light at 55 %, and 4.40 for the open tab's name at 40 %): turned down, never under 40 %
  assert.deepEqual(at({ frameMaterial: 'matte' }, true, 'rich'), [.55, .55]); { const [was, now] = at({}, true, 'rich'); assert.ok(was === .55 && now < was && now >= .4, `stock Dark on Glass at 64 %: ${now}`); assert.equal(wears({}, true).row!.frame, '#262728'); }
  // with your own colours the top of the frame is midway between the toolbar's colour and the field's first colour (seen on #a5bd75 on Glossy)
  { const { t, row } = wears(own('#a5bd75', 'glossy'), true); assert.match(t['--frame-caption'], /^#[\da-f]{6}$/i); assert.notEqual(row!.frame, '#' + t['--toolbar-rgb'].split(' ').map(n => Number(n).toString(16).padStart(2, '0')).join('')); assert.equal(row!.field, true);
    // and there the words go before the light: Rich may go under 40 %, never under Soft's 30 %, and never under what Soft itself is turned to
    const [was, now] = at(own('#a5bd75', 'glossy'), true, 'rich'), [, soft] = at(own('#a5bd75', 'glossy'), true, 'soft'); assert.ok(was === .55 && now < .4 && now >= LIGHT_LEAST_FIELD && now >= soft, `Rich on #a5bd75 on Glossy: ${now}, Soft ${soft}`); assert.equal(wears(own('#a5bd75', 'matte'), true).row!.field, undefined); } { const [was, now] = at({ frameMaterial: 'matte' }, true, 'soft'); assert.equal(now, was); }
  // the row as the gate takes it, stock Dark on Matte: the toolbar's colour and ink, the tab's 10 % white, the box's two fills, the open tab's name, "Review"'s three plates of the look's accent ink under white
  assert.deepEqual(wears({ frameMaterial: 'matte' }, true).row, { frame: '#0f1012', ink: '#ffffff', surface: ['#ffffff', .1], fills: [['#ffffff', .07], ['#ffffff', .09]], tab: '#ffffff', chip: { ink: '#ffffff', tint: '#d3e1ff', shares: [.06, .09, .12] } });
  // only with the tabs along the top: with them in the sidebar the row is bare, the engine hands the gate no row, and nothing changes there
  const engine = fs.readFileSync(new URL('../src/ui/siteGlowEngine.ts', import.meta.url), 'utf8');
  assert.ok(engine.includes("const rowNow = (): GlowRow | undefined => { const node = app(), rootBox = document.querySelector('.browser-root'); return node && rootBox && !rootBox.matches('.side-tabs, .mode-compact, .mode-focus') ? glowRowFrom(name => node.style.getPropertyValue(name)) : undefined; };"));
  // and the row is part of what the light was reckoned for: the same page with the tabs moved to the top, or back, is reckoned again (the layout was in no key: the full light
  // stayed over the row until the page's colour changed). Nothing else calls the engine when only the layout changes, so it watches the layout's own class
  assert.ok(engine.includes("const baseKeyOf = (base: SiteTintBase, row: GlowRow | undefined) => base.frame + base.dark + (row ? '|' + JSON.stringify(row) : '');")); assert.ok(engine.includes('row = rowNow();') && engine.includes('const baseKey = baseKeyOf(base, row);'));
  assert.ok(engine.indexOf('const baseKey = ') > engine.indexOf('row = rowNow();') && engine.indexOf('const baseKey = ') < engine.indexOf('if (key === lastKey && baseKey === lastBase)'), 'the row is read before the engine decides that nothing changed');
  // THE LIGHT GOES WITH THE LAYOUT'S OWN MOVE. Every other change waits for a layout switch to end; held back like them, the new strength came in ONE frame about half a second
  // after the layout changed (filmed, 25 Dec). The one case, the same page colour, level and frame with only the row coming or going, is put on at once inside the switch's own
  // update, so the picture of the new layout has it and the switch's crossfade carries the light from the old strength to the new; nothing else is let through, and never while
  // another change is waiting
  assert.ok(engine.includes('if (switching() && (waiting !== null || !onlyTheRowMoves(input))) { waiting = { input, options }; whenSteady(); return; }'));
  assert.match(engine, /function onlyTheRowMoves\(input: SiteGlowInput\): boolean \{\n  if \(!painted \|\| input\.blocked \|\| input\.level === 'off' \|\| !input\.color \|\| input\.color\.toLowerCase\(\) \+ '\|' \+ input\.level !== lastKey\) return false;\n  const base = readBase\(\); if \(!base\) return false;\n  return lastBase\.split\('\|'\)\[0\] === base\.frame \+ base\.dark && baseKeyOf\(base, rowNow\(\)\) !== lastBase;\n\}/);
  // inside the switch it takes the path a finish change takes: the same colour, so at once and without a fade of its own (a fade would be frozen in the picture)
  assert.ok(engine.includes('const sameColour = key === lastKey;') && engine.includes('const instant = options.instant || sameColour || reducedMotion();'));
  // the switch is one crossfade of the whole frame, and the glow's layers have no name of their own in it: they are in the frame's picture
  { const transient = fs.readFileSync(new URL('../src/styles/transient.css', import.meta.url), 'utf8'), glow = fs.readFileSync(new URL('../src/styles/site-glow.css', import.meta.url), 'utf8');
    assert.match(transient, /:root\[data-mode-switch\]::view-transition-old\(root\),\n:root\[data-mode-switch\]::view-transition-new\(root\),\n:root\[data-mode-switch\]::view-transition-group\(\*\) \{\n  animation-duration: calc\(240ms \* var\(--motion-scale, 1\)\);/); assert.doesNotMatch(glow, /view-transition-name/); }
  assert.ok(engine.includes("layoutWatch = new MutationObserver(() => { if (lastInput) syncSiteGlow(lastInput); }); layoutWatch.observe(rootBox, { attributes: true, attributeFilter: ['class'] });"));
  { const { row, base } = wears(burgundy, false), side = siteGlowColors({ color: '#ffcc00', strength: SITE_GLOW_STRENGTH.rich }, base), top = siteGlowColors({ color: '#ffcc00', strength: SITE_GLOW_STRENGTH.rich, row }, base);
    assert.ok(side.opacity === .55 && top.opacity < side.opacity, 'one page, one colour, the layout alone: the two answers differ, so the layout has to be in the key'); }
  assert.match(engine, /const edge = request && colors && colors\.opacity > 0 \? glowColorsFor\(\{ color: request\.color, strength: SITE_EDGE_STRENGTH\[/, 'the sidebar\'s edge light is asked for without the row');
  assert.match(fs.readFileSync(new URL('../src/styles/site-glow.css', import.meta.url), 'utf8'), /\.st-glow\[data-band=top\] \{\n  top: 0; height: 210px;\n  background: radial-gradient\(ellipse 50% 170px at 70% 30px, var\(--g2, transparent\) 0%/);
});
