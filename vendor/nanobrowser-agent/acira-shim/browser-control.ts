// ACIRA SHIM (not an upstream file). Cut from nanobrowser src/browser-control (Apache-2.0, commit 6c4c0802a3967cb25e82f1249fcd68e79614c75f): protocol/results.ts lines 6-9, 12-20, 25-48, 70-91,
// 116-120 and protocol/errors.ts lines 100-108, copied as they are except that the error code is a plain string (their ERROR_CODES table is not brought along); and `quote` from core/text.ts
// lines 50-57 WITHOUT the call to `defuse` (their marker-defusing is not brought along: Acira quotes page words with its own scrub before they reach this code).
// Only the fields the vendored guards.ts, completion.ts and header.ts read are kept on `Result`.

export type ModalKind = 'dialog' | 'file-chooser' | 'confirmation' | 'user-request';

export interface PendingModal {
  kind: ModalKind;
  detail: string;
}

export interface PageState {
  tabId: number;
  url: string;
  title: string;
  rev: number;
  changed: 'none' | 'diff' | 'full';
  snapshot?: string;
}

export type Mechanism = 'pointer' | 'keyboard' | 'insert-text' | 'set-value' | 'select-option' | 'file-input';

export interface ActionReceipt {
  action: string;
  /** For example 'button "Delete" in row "INV-1042 Acme Corp"'. */
  target?: string;
  mechanism: Mechanism;
  dispatched: boolean | 'unknown';
  effect: { verdict: 'changed' | 'unattributable' | 'none'; signals: string[] };
  postcondition?: { status: 'met' | 'unmet' | 'not_checked'; detail?: string };
}

export interface ProtocolError {
  code: string;
  message: string;
  /** Whether any input reached the page's handlers. False means a retry cannot cause a double effect. */
  delivered: boolean | 'unknown';
  hint: string;
  /** Structured facts some codes carry: USER_STEP names its reason and target. */
  details?: unknown;
}

export interface Result<T = unknown> {
  ok: boolean;
  error?: ProtocolError;
  receipt?: ActionReceipt;
  page?: PageState;
  /**
   * The page state that was asked for could not be read after the action. The action's receipt still stands: it
   * says what was dispatched.
   */
  pageError?: ProtocolError;
  pending?: PendingModal[];
  data?: T;
  /** Rendering of all the above for a model. */
  text: string;
}

export interface TabInfo {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
}

export interface TabsData {
  tabs: TabInfo[];
  activeTabId: number | null;
}

/** `«…»`, on one line, at most `max` characters, whitespace collapsed and any `«` or `»` inside removed. */
export function quote(text: string | undefined | null, max = 200): string {
  let t = String(text ?? '')
    .replace(/[«»]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > max) t = `${t.slice(0, max - 1)}…`;
  return `«${t}»`;
}
