// SPDX-License-Identifier: AGPL-3.0-or-later
// The text of the vendored page scripts (vendor/skyvern-dom, AGPL-3.0, see its README and PATCH.md) as the page will run them. No behaviour lives here: the files are imported as text
// (vitest and scripts/build.mjs both understand `?raw`) and wrapped the way Skyvern wraps its own script.

import domScript from '../../../../vendor/skyvern-dom/skyvern/webeye/scraper/domUtils.js?raw'
import loadingProbeScript from '../../../../vendor/skyvern-dom/skyvern/webeye/utils/loadingIndicatorProbe.js?raw'

/** Skyvern's `_JS_TOP_LEVEL_DECL_RE` (skyvern/webeye/utils/page.py): the names a script declares at column 0. */
const TOP_LEVEL_DECL = /^(?:async\s+function|function|class|let|const|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm

/**
 * Skyvern's `_wrap_js_in_isolated_scope`: a string script run through an indirect eval hoists its top-level declarations into the global scope and throws when the site already holds a
 * global lexical binding of the same name. The script is wrapped in an arrow function and its names are exported with property writes, which never collide.
 */
export function wrapInIsolatedScope(script: string): string {
  const names = [...new Set([...script.matchAll(TOP_LEVEL_DECL)].map((m) => m[1]!))].sort()
  const exports = names.map((name) => `if (typeof ${name} !== "undefined") globalThis.${name} = ${name};`).join('\n')
  return `(() => {\n${script}\n${exports}\n})();`
}

/** The expression that installs the vendored DOM script into one execution context. */
export const DOM_PROBE_INSTALL = wrapInIsolatedScope(domScript)

/** The vendored loading-indicator probe, as an expression that runs it once and returns its descriptor (or null). */
export const LOADING_INDICATOR_EXPRESSION = `(${loadingProbeScript})()`
