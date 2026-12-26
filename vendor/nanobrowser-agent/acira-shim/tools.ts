// ACIRA SHIM (not an upstream file). Cut from nanobrowser src/agent/tools.ts (Apache-2.0, commit 6c4c0802a3967cb25e82f1249fcd68e79614c75f), lines 144-156: the one constant the vendored
// completion.ts needs (the rest of that module is their tool table). The constant is copied as it is.

/** Page actions that create verification debt. */
export const PAGE_ACTIONS = new Set([
  'click',
  'set',
  'fill_form',
  'type',
  'press',
  'hover',
  'scroll',
  'navigate',
  'handle_dialog',
  'upload',
]);
