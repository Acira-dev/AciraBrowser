// SPDX-License-Identifier: AGPL-3.0-only
// How tools present a snapshot to the model: compacted, token-budgeted, with `more`/`expand` continuation (see
// cdp/snapshot/{compact,view}.ts). Shared by snapshot, navigate and tabs(open).

import type { PageSession } from '../cdp/page-sessions'
import {
  buildSnapshotView,
  clampBudget,
  openHandle,
  type SnapshotMode,
  takeChunk,
} from '../cdp/snapshot/view'
import { CdpToolError } from '../cdp/errors'
import { viewHeader } from '../cdp/observer/page-geometry'
import type { PagePosition } from '../cdp/observer/page-geometry'

/** Budget of the snapshot that navigate / tabs(open) append to their result (the snapshot tool defaults to 8000). */
/** Defaults when the run's model window is unknown; with one the budgets come from budgets.ts (a share of the window). */
export const NAVIGATE_SNAPSHOT_TOKENS = 5_000
export const OPEN_TAB_SNAPSHOT_TOKENS = 3_000

export interface PresentedSnapshot {
  text: string
  stats: {
    mode: SnapshotMode
    fullTokens: number
    compactTokens: number
    shownTokens: number
    lines: string
    done: boolean
  }
}

/** A just-taken snapshot: build the view, store it on the page, return the first chunk. */
export function presentFreshSnapshot(
  page: PageSession,
  snapshot: { text: string; url: string; position?: PagePosition; coveredControls?: number },
  opts: { mode?: SnapshotMode; maxTokens?: number } = {},
): PresentedSnapshot {
  const mode = opts.mode ?? 'compact'
  const view = buildSnapshotView(snapshot.text, mode, snapshot.url, page.observer.commits, viewHeader(snapshot))
  page.snapshotView = view
  const chunk = takeChunk(view, clampBudget(opts.maxTokens))
  return {
    text: chunk.text,
    stats: {
      mode,
      fullTokens: view.fullTokens,
      compactTokens: view.compactTokens,
      shownTokens: chunk.shownTokens,
      lines: `${chunk.from}-${chunk.to}/${chunk.total}`,
      done: chunk.done,
    },
  }
}

/** Continue the stored view (`more`) or open a collapsed run (`expand`). Throws invalid_args when there is nothing to continue. */
export function presentContinuation(
  page: PageSession,
  opts: { more?: boolean; expand?: string; maxTokens?: number },
): PresentedSnapshot {
  const view = page.snapshotView
  if (!view) {
    throw new CdpToolError('invalid_args', 'There is no earlier snapshot of this tab to continue. Call snapshot first.')
  }
  if (opts.expand) {
    if (!openHandle(view, opts.expand)) {
      throw new CdpToolError(
        'invalid_args',
        `Unknown collapsed run "${opts.expand}". Handles come from the [expand=cN] lines of the latest snapshot.`,
      )
    }
  } else if (view.cursor.next >= view.cursor.lines.length) {
    throw new CdpToolError('invalid_args', 'That was the end of the snapshot: nothing more to show.')
  }
  const chunk = takeChunk(view, clampBudget(opts.maxTokens))
  const moved = page.observer.commits !== view.seq
  // Campaign final2 RS-2: shown alone, an opened run read like the top of the page and the model called its first item "the first book".
  const body = opts.expand ? `[Opened collapsed run ${opts.expand}: these items continue the list after the ones shown before them in the snapshot; they are not the start of the list.]\n${chunk.text}` : chunk.text
  return {
    text: moved ? `${body}\n[The page was read again since this snapshot (an action's diff): line positions and collapsed runs may be out of date; take a new snapshot if unsure.]` : body,
    stats: {
      mode: view.mode,
      fullTokens: view.fullTokens,
      compactTokens: view.compactTokens,
      shownTokens: chunk.shownTokens,
      lines: `${chunk.from}-${chunk.to}/${chunk.total}`,
      done: chunk.done,
    },
  }
}
