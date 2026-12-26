// The agent's pages and the browser's pages draw the same letters: the house features (cv11, ss03) are set on every element with !important, as src/styles.css does, so a `font:` shorthand cannot drop them.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = __dirname, css = readFileSync(join(here, 'styles.css'), 'utf8');
describe('the house letter shapes in the agent pages', () => {
  it('the features token is the browser\'s (cv11, ss03) and is set on every element with !important', () => {
    expect(css).toMatch(/\*, ::before, ::after \{ font-feature-settings: var\(--font-features\) !important; \}/);
    expect(readFileSync(join(here, '../../../../src/styles.css'), 'utf8')).toMatch(/--font-features:'cv11','ss03'/);
  });
  it('code stays literal', () => { expect(css).toMatch(/code, pre, kbd, samp \{ font-feature-settings: normal !important; \}/); });
  it('no sheet of the panel sets font-feature-settings on an element in a way that a shorthand could leave without it: the every-element rule is the only one that needs to hold (an !important declaration beats any font: shorthand)', () => {
    const sheets: string[] = [];
    const walk = (dir: string) => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const path = join(dir, entry.name); if (entry.isDirectory()) walk(path); else if (entry.name.endsWith('.css')) sheets.push(path); } };
    walk(join(here, '..'));
    expect(sheets.length).toBeGreaterThan(20);
    // a declaration that switches the features off for ordinary text would undo the house letters: only code (normal) and the display tokens may differ
    for (const file of sheets) for (const m of readFileSync(file, 'utf8').matchAll(/font-feature-settings:\s*([^;}]+)/g)) {
      const value = m[1]!.trim();
      if (file.endsWith('ui/styles.css')) continue;
      expect(/var\(--font-features\)|var\(--display-features\)|normal|"tnum"|'tnum'|"zero"|'zero'|"calt"|'calt'|tabular|var\(--[a-z-]*features[a-z-]*\)/.test(value) || value.includes('!important'), `${file}: ${value}`).toBe(true);
    }
  });
});
