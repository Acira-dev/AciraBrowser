// SPDX-License-Identifier: AGPL-3.0-only
/// <reference types="vitest/config" />
// Panel build: `vite build` writes the panel to desktop/agent/panel/ and, when phone/index.html exists
// (stream V), the phone approval page to desktop/agent/phone/ from the same invocation.
//
// Design (DI-1, 80-design-system.md §15): the panel consumes the browser's own design source through `@browser`
// (src): tokens, CSS and components are imported, never copied. Two browser files are only partly
// wanted (styles.css also lays out the whole browser window; frost-preview.css styles every browser surface), so
// `browserPick()` serves just their shared parts, read from the browser file at build time, as virtual CSS modules.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build as viteBuild, defineConfig, type Alias, type Plugin } from 'vite'
import { dropBrowserShimmer } from './pickFilter'
// the browser's catalogs come without the agent's messages (a file of their own); the panel loads them at start (main.tsx)
import { agentMessagesPlugin } from '../../scripts/agent-messages.mjs'

const root = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(root, '../..')
const browserSrc = path.resolve(repo, 'src')
const panelOut = path.resolve(repo, 'desktop/agent/panel')
const phoneOut = path.resolve(repo, 'desktop/agent/phone')

const alias: Alias[] = [
  { find: '@contracts', replacement: path.resolve(repo, 'packages/agent-core/src/contracts.ts') },
  { find: '@browser', replacement: browserSrc },
  // The browser's fonts.css names its face by the browser's public path; the panel bundles the same file as an asset.
  { find: /^\/fonts\/(InterVariable\.woff2)$/, replacement: path.resolve(repo, 'public/fonts/$1') },
  { find: '@', replacement: path.resolve(root, 'src') },
]

/** Top-level CSS blocks of `css` whose selector is exactly `:root` (the browser's type, space, radius and motion scale). */
function rootBlocks(css: string): string {
  const out: string[] = []
  let depth = 0, start = 0, selector = ''
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]
    if (ch === '/' && css[i + 1] === '*') { const end = css.indexOf('*/', i + 2); i = end < 0 ? css.length : end + 1; if (depth === 0) start = i + 1; continue }
    if (ch === '{') { if (depth === 0) { selector = css.slice(start, i).trim(); start = i } depth++ }
    else if (ch === '}') { depth--; if (depth === 0) { if (selector === ':root') out.push(`:root${css.slice(start, i + 1)}`); start = i + 1 } }
  }
  return out.join('\n')
}

/** The text of `css` from the line holding `from` up to (not including) the line holding `to`; fails the build if the browser moved them. */
function section(css: string, file: string, from: string, to: string): string {
  const a = css.indexOf(from), b = css.indexOf(to, a + 1)
  if (a < 0 || b < 0) throw new Error(`browserPick: markers "${from}" / "${to}" not found in ${file}; update vite.config.ts after the browser change`)
  return css.slice(css.lastIndexOf('\n', a) + 1, css.lastIndexOf('\n', b) + 1)
}

const picks: Record<string, () => string> = {
  // B/styles.css :root token blocks (font, type scale, weights, radii, space, easing, shadows).
  'root-tokens.css': () => rootBlocks(readFileSync(path.join(browserSrc, 'styles.css'), 'utf8')),
  // B/frost-preview.css: the live-text shimmer + agent status language, and the agent tab core (chat, composer, cards,
  // boundaries, status pills, live line). TODO(after B14 lands): split into B/styles/agent.css and import that file.
  'agent.css': () => {
    const file = path.join(browserSrc, 'frost-preview.css'), css = readFileSync(file, 'utf8')
    // the browser's own `.ed-shimmer` is left out: the panel has the product's one shimmer (ShimmerText, B/ui/shimmer.css)
    return dropBrowserShimmer(section(css, file, '/* ElevenLabs ShimmeringText', '/* Local settings respond') +
      section(css, file, '/* Agent tab core · Store identity */', '/* Start page: the full demo'))
  },
}
const pickDir = path.join(root, '.browser-pick')

function browserPick(): Plugin {
  return {
    name: 'acira-browser-pick',
    enforce: 'pre',
    resolveId(id) {
      const m = /^virtual:browser\/(.+\.css)$/.exec(id)
      return m && picks[m[1]] ? path.join(pickDir, m[1]) : null
    },
    load(id) {
      // the dev server hands the id back with forward slashes on Windows (`vite` dev mode 404'd the picks)
      if (!id.replace(/\\/g, '/').startsWith(pickDir.replace(/\\/g, '/'))) return null
      const name = path.basename(id.split('?')[0])
      const read = picks[name]
      if (!read) return null
      this.addWatchFile(path.join(browserSrc, name === 'agent.css' ? 'frost-preview.css' : 'styles.css'))
      return read()
    },
  }
}

/** Builds the phone entry after the panel (it is a separate page with its own outDir). */
function phoneBuild(): Plugin {
  return {
    name: 'acira-phone-build',
    apply: 'build',
    async closeBundle() {
      if (process.env.ACIRA_PHONE_NESTED) return
      const phoneRoot = path.resolve(root, 'phone')
      if (!existsSync(path.join(phoneRoot, 'index.html'))) return
      process.env.ACIRA_PHONE_NESTED = '1'
      try {
        await viteBuild({
          configFile: false,
          root: phoneRoot,
          base: './',
          plugins: [react(), browserPick()],
          resolve: { alias, dedupe: ['react', 'react-dom'] },
          cacheDir: process.env.ACIRA_VITE_CACHE_DIR || undefined,
          build: { outDir: phoneOut, emptyOutDir: true, target: 'esnext', modulePreload: { polyfill: false } },
        })
      } finally {
        delete process.env.ACIRA_PHONE_NESTED
      }
    },
  }
}

/** The published form is the cut form: the panel ships no copy of Acira's default rows (it shows the rows the main process delivers). */
export const PANEL_GUARD_CUT = true

export default defineConfig({
  root,
  base: './',
  define: { __ACIRA_GUARD_CUT__: JSON.stringify(PANEL_GUARD_CUT) }, // CUT4
  // (the cast: scripts/agent-messages.mjs types its plugin from the root vite, this config from the panel's own copy)
  plugins: [agentMessagesPlugin(repo) as unknown as Plugin, browserPick(), react(), phoneBuild()], // CUT7: the swaps of the cut form
  // Browser components import react from their own folder: one copy, the panel's.
  resolve: { alias, dedupe: ['react', 'react-dom'] },
  cacheDir: process.env.ACIRA_VITE_CACHE_DIR || undefined,
  server: { host: '127.0.0.1', port: 5195, strictPort: true, fs: { allow: [repo] } },
  build: {
    outDir: panelOut,
    emptyOutDir: true,
    target: 'esnext',
    sourcemap: false,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    rollupOptions: { input: path.resolve(root, 'index.html') },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test-setup.ts'],
    css: false,
    server: { deps: { inline: [/acira-browser/] } },
  },
})
