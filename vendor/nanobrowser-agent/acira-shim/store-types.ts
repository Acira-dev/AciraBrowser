// ACIRA SHIM (not an upstream file). Cut from nanobrowser src/store/types.ts (Apache-2.0, commit 6c4c0802a3967cb25e82f1249fcd68e79614c75f), lines 5, 184-203: the four declarations the
// vendored agent files need (the rest of that module is their conversation store and is not brought along). The declarations are copied as they are.

export type PermissionMode = 'ask' | 'auto';

export interface GuardState {
  /** Recent calls as "tool args → outcome" signatures, newest last. */
  recent: string[];
  /** Effect-less actions per target. */
  noEffect: Record<string, number>;
  errorsInRow: number;
  /** Plain-text endings after a mutation, and refusals of done(success) in a row. */
  plainEndings: number;
  doneRefusals: number;
}

export const EMPTY_GUARDS: GuardState = { recent: [], noEffect: {}, errorsInRow: 0, plainEndings: 0, doneRefusals: 0 };

export interface DebtItem {
  toolCallId: string;
  tabId: number;
  state: 'open' | 'unverifiable';
  /** For the refusal and the final answer: what the action was. */
  label: string;
}
