// Builds the agent's glow window page and the in-page pill's material from the browser's own source (96-native-agent-design.md §4.6-4.7):
//   desktop/agent/glow/glow.js      <- src/agentGlow/glowPage.ts (the page-sized overlay: cursor, input guard, pill, toast; imports the browser's DotMatrix painter)
//   desktop/agent/glow/light.js     <- src/agentGlow/lightPage.ts (the two strip windows of the light; imports the music card's aura kernel, src/ui/nowPlayingAura.ts)
//   desktop/agent/glow/tokens.css   <- the toast card, menu rim and divider tokens of src/styles/transient.css + panels.css, and the accent '--ed-blue' of ui/theme.ts (light, dark)
//   desktop/agent/pill-tokens.json  <- the same tokens for desktop/agent/overlay.cjs (inlined into the page's isolated world: no hex in source)
//   desktop/agent/glow/inter-acira.woff2 <- Inter (OFL, public/fonts) cut to the Latin the pill and toast need (needs Python fontTools; kept when absent)
//   node scripts/build-agent-glow.mjs
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'desktop', 'agent', 'glow')
fs.mkdirSync(out, { recursive: true })

// `react` is aliased to a stub: DotMatrix.tsx imports it for the component, and the glow page only uses its React-free mountMatrix.
await build({ entryPoints: [path.join(root, 'src', 'agentGlow', 'glowPage.ts')], bundle: true, format: 'iife', target: 'chrome130', minify: true, legalComments: 'none', alias: { react: path.join(root, 'src', 'agentGlow', 'react-stub') }, outfile: path.join(out, 'glow.js'), logLevel: 'warning' })
await build({ entryPoints: [path.join(root, 'src', 'agentGlow', 'lightPage.ts')], bundle: true, format: 'iife', target: 'chrome130', minify: true, legalComments: 'none', outfile: path.join(out, 'light.js'), logLevel: 'warning' })

const read = (p) => fs.readFileSync(path.join(root, 'src', p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** The custom properties declared in the first block whose selector list matches `selector` (a regex over the selector text). */
function block(css, selector) {
  const re = /([^{}]+)\{([^{}]*)\}/g
  for (let m; (m = re.exec(css));) {
    if (!selector.test(m[1].trim())) continue
    const vars = {}
    for (const d of m[2].replace(/\/\*[\s\S]*?\*\//g, '').split(';')) { const i = d.indexOf(':'); const k = d.slice(0, i).trim(); if (k.startsWith('--')) vars[k] = d.slice(i + 1).trim() }
    return vars
  }
  throw new Error('No block for ' + selector)
}
const transient = read('styles/transient.css'), panels = read('styles/panels.css')
const pick = (o, keys) => Object.fromEntries(keys.map((k) => { if (!o[k]) throw new Error('Missing token ' + k); return [k, o[k]] }))
const TF = ['--tf-tint', '--tf-a', '--tf-base', '--tf-solid', '--tf-rim', '--tf-rim-top', '--tf-rim-bottom', '--tf-inner']
const tokens = {
  light: {
    ...pick(block(transient, /^\.app,\s*\.fr-yours$/), ['--t-shadow']),
    ...pick(block(transient, /^\.app\[data-theme='light'\]$/), TF),
    ...pick(block(panels, /^\.app,\s*\.fr-yours\[data-tone='light'\]$/), ['--menu-rim', '--menu-line', '--menu-hover', '--menu-surface', '--menu-backdrop']),
  },
  dark: {
    ...pick(block(transient, /^\.app\[data-theme='dark'\]$/), ['--t-shadow']),
    ...pick(block(transient, /^\.app$/), TF),
    ...pick(block(panels, /^\.app\[data-theme='dark'\],\s*\.fr-yours:not\(\[data-tone='light'\]\)$/), ['--menu-rim', '--menu-line', '--menu-hover', '--menu-surface', '--menu-backdrop']),
  },
}
// Text inks: ui/semanticColors.ts ('--text-1' / '--text-2', light; the dark ones are the deep finish's text at 1 and .64).
tokens.light['--glow-text-1'] = 'rgb(0 0 0 / .88)'; tokens.light['--glow-text-2'] = 'rgb(0 0 0 / .61)'
tokens.dark['--glow-text-1'] = 'rgb(255 255 255 / .92)'; tokens.dark['--glow-text-2'] = 'rgb(255 255 255 / .64)'
tokens.light['--glow-ink'] = 'rgb(0 0 0 / .72)'; tokens.dark['--glow-ink'] = 'rgb(0 0 0 / .72)'
tokens.light['--glow-hover'] = tokens.light['--menu-hover']; tokens.dark['--glow-hover'] = tokens.dark['--menu-hover']
tokens.light['--glow-press'] = 'rgb(0 0 0 / .09)'; tokens.dark['--glow-press'] = 'rgb(255 255 255 / .1)'
// The accent: the browser's own '--ed-blue' for its default finish, light and dark (ui/theme.ts themeTokens, evaluated here, never typed), so the pill's
// "Waiting for you" ring and heartbeat and the cursor's fallback take it from tokens. The person's own accent, when main sends one, overrides it on the pill.
{
  const probe = await build({
    stdin: { contents: `import { themeTokens } from './ui/theme'; import { createInitialState } from './runtime/core'; const s = createInitialState().settings; module.exports = [false, true].map((dark) => themeTokens(s, dark)['--ed-blue']);`, resolveDir: path.join(root, 'src'), loader: 'ts', sourcefile: 'accent-probe.ts' },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
  })
  const sandbox = { exports: {} }
  new Function('module', 'exports', 'require', probe.outputFiles[0].text)(sandbox, sandbox.exports, createRequire(import.meta.url))
  const [light, dark] = sandbox.exports
  for (const value of [light, dark]) if (!/^#[0-9a-f]{6}$/i.test(String(value))) throw new Error('No accent from themeTokens: ' + value)
  tokens.light['--ed-blue'] = light; tokens.dark['--ed-blue'] = dark
}
const decl = (o) => Object.entries(o).map(([k, v]) => `${k}:${v}`).join(';')
fs.writeFileSync(path.join(out, 'tokens.css'), `/* Generated by scripts/build-agent-glow.mjs from src/styles/transient.css and panels.css. Do not edit. */\n:root,:root[data-theme=light]{${decl(tokens.light)}}\n:root[data-theme=dark]{${decl(tokens.dark)}}\n`)

// Inter for the glow window and the in-page pill: the Latin they need, all weights (a variable cut). Python fontTools; the committed cut stays when it is missing.
const font = path.join(out, 'inter-acira.woff2')
try {
  execFileSync('python', ['-m', 'fontTools.subset', path.join(root, 'public', 'fonts', 'InterVariable.woff2'), '--unicodes=U+0020-007E,U+00A0-00FF,U+2018-201D,U+2013-2014,U+2026,U+00B7,U+2022', '--layout-features=kern,liga,calt,cv11,ss03', '--flavor=woff2', '--output-file=' + font], { stdio: 'pipe' })
} catch (error) { if (!fs.existsSync(font)) console.warn('Inter cut not made (Python fontTools missing):', error.message.split('\n')[0]) }
const pill = { tokens, font: fs.existsSync(font) ? fs.readFileSync(font).toString('base64') : '' }
fs.writeFileSync(path.join(root, 'desktop', 'agent', 'pill-tokens.json'), JSON.stringify(pill))
console.log('agent glow built:', ['glow.js', 'light.js', 'tokens.css', 'inter-acira.woff2'].map((f) => f + ' ' + (fs.existsSync(path.join(out, f)) ? fs.statSync(path.join(out, f)).size : 0)).join(', '))
