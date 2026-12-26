// SPDX-License-Identifier: AGPL-3.0-only
// The panel's door to the product's one text shimmer. The component and its stylesheet live in the browser tree
// (src/ui/ShimmerText.tsx, shimmer.css) because the shared Connect component is mounted in the browser's setup
// too. Panel code imports it from here; it never draws its own shimmer (shimmer.guard.test.ts).
export { ShimmerText, SHIMMER_CYCLE_MS, type ShimmerTextProps } from '@browser/ui/ShimmerText'
