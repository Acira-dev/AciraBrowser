// SPDX-License-Identifier: AGPL-3.0-only
// Standalone build of the phone page (same settings as the phone build inside apps/agent-panel/vite.config.ts) into
// desktop/agent/phone/, which desktop/agent/phone-server.cjs serves under /p/. Use it when only the phone page changed:
//   cd apps/agent-panel && node phone/build.mjs
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(here, '../../../desktop/agent/phone')

await build({
  configFile: false,
  root: here,
  base: './',
  logLevel: 'info',
  build: { outDir: out, emptyOutDir: true, target: 'es2020', modulePreload: { polyfill: false }, assetsInlineLimit: 0 },
})
