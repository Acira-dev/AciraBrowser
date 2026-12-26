'use strict';
// Build-time CSS transforms (vite reads this file):
// 1. a :has() on <html>, <body> or .app becomes a test of an attribute the interface mirrors on <html> (scripts/postcss-root-has.cjs, src/ui/rootMirror.ts);
// 2. rightmost :is() lists become plain selectors with the same specificity, so Blink can bucket them (scripts/postcss-flatten-is.cjs).
// 0. (14.9, first) every rule for the system's Reduce motion stands aside once the person has picked Premium or Fast over it (scripts/postcss-system-motion.cjs).
module.exports = { plugins: [require('./scripts/postcss-system-motion.cjs')(), require('./scripts/postcss-root-has.cjs')(), require('./scripts/postcss-flatten-is.cjs')()] };
