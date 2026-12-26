'use strict';
/**
 * 14.9 (tester on Windows, 10 Dec: "the animation seems to locked at none because i have them turned off in windows can it be ungrouped from that"):
 * the operating system's Reduce motion is a DEFAULT for Acira's Animation setting. Once the person picks Premium or Fast, the interface sets
 * `data-system-motion="ignored"` on its document root (App.tsx; src/runtime/motion.ts systemMotionIgnored), and every stylesheet rule written for the
 * system's preference stands aside. There are about ninety of them across the interface's stylesheets; rather than rewrite each by hand, the build adds
 * the root's condition to them, so a new one written the usual way follows the pick as well:
 *   @media (prefers-reduced-motion: reduce) { X {...} }       ->  @media (prefers-reduced-motion: reduce) { :root:not([data-system-motion=ignored]) X {...} }
 *   @media (prefers-reduced-motion: no-preference) { X {...} } ->  kept, and the same rules again under (prefers-reduced-motion: reduce) for :root[data-system-motion=ignored]
 * A selector that starts at the root (`:root…`, `html…`, `::view-transition…`) takes the condition on the root itself. Keyframes are left as they are.
 * Without the attribute (a profile that never picked, or that picked None) every rule matches exactly what it matched before. The sources are not changed.
 * Runs before root-has and flatten-is (postcss.config.cjs), so their rewriting sees the conditioned selectors.
 */
const REDUCE = /prefers-reduced-motion\s*:\s*reduce/i, CALM = /prefers-reduced-motion\s*:\s*no-preference/i;
const IGNORED = '[data-system-motion=ignored]', FOLLOWED = `:not(${IGNORED})`;

/** One selector with the root's condition: on the root itself when the selector starts there, else as an ancestor. */
function rootCondition(selector, condition) {
  const s = selector.trim();
  const at = s.match(/^(:root|html)(?![\w-])/i);
  if (at) return at[1] + condition + s.slice(at[1].length);
  if (s.startsWith('::')) return ':root' + condition + s;
  return ':root' + condition + ' ' + s;
}

function conditionRules(atRule, condition) {
  atRule.walkRules(rule => {
    for (let parent = rule.parent; parent && parent !== atRule; parent = parent.parent) if (parent.type === 'atrule' && /keyframes$/i.test(parent.name)) return;
    rule.selectors = rule.selectors.map(selector => rootCondition(selector, condition));
  });
}

/** The PostCSS plugin: one pass over the sheet, so the rules it adds are not visited again. */
function systemMotion() {
  return {
    postcssPlugin: 'system-motion',
    Once(root) {
      const reduce = [], calm = [];
      root.walkAtRules('media', at => { if (REDUCE.test(at.params)) reduce.push(at); else if (CALM.test(at.params)) calm.push(at); });
      for (const at of reduce) conditionRules(at, FOLLOWED);
      for (const at of calm) {
        const picked = at.clone({ params: at.params.replace(CALM, 'prefers-reduced-motion: reduce') });
        conditionRules(picked, IGNORED);
        at.after(picked);
      }
    },
  };
}
systemMotion.postcss = true;
module.exports = systemMotion;
module.exports.rootCondition = rootCondition;
module.exports.IGNORED = IGNORED;
