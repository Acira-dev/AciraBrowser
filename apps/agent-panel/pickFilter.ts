// SPDX-License-Identifier: AGPL-3.0-only
// Filters for the browser CSS the panel build picks (vite.config.ts `browserPick`). Kept apart from the config so a test can run them.

/** What the browser's own text shimmer is made of (frost-preview.css, from acirabrowser.com): the class, its two keyframes and its colour properties. */
const BROWSER_SHIMMER = /ed-shimmer|ed-text-shimmer|ed-text-fade|--base-color|--shimmer-color/

/** The top-level statements of `css`: `selector { … }` blocks (any depth inside) and `@x …;` lines, each with the comments before it. */
export function topLevelBlocks(css: string): string[] {
  const out: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]
    if (ch === '/' && css[i + 1] === '*') { const end = css.indexOf('*/', i + 2); i = end < 0 ? css.length : end + 1; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) { out.push(css.slice(start, i + 1)); start = i + 1 } }
    else if (ch === ';' && depth === 0) { out.push(css.slice(start, i + 1)); start = i + 1 }
  }
  if (start < css.length) out.push(css.slice(start))
  return out
}

/**
 * `css` without every rule that draws or animates the browser's `.ed-shimmer` (also inside @media / @supports / @container wrappers).
 * The panel has the product's one shimmer (ShimmerText, src/ui/shimmer.css); the browser's copy stays in the browser's
 * own stylesheet, untouched, and is simply not served to the panel.
 */
export function dropBrowserShimmer(css: string): string {
  return topLevelBlocks(css).map(block => {
    const open = block.indexOf('{')
    if (open < 0) return block
    const head = block.slice(0, open)
    if (/@(media|supports|container)\b/.test(head.replace(/\/\*[\s\S]*?\*\//g, ''))) {
      const inner = dropBrowserShimmer(block.slice(open + 1, block.lastIndexOf('}')))
      return inner.includes('{') ? `${head}{${inner}}` : ''
    }
    return BROWSER_SHIMMER.test(block) ? '' : block
  }).join('')
}
