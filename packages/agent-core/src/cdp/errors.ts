// SPDX-License-Identifier: AGPL-3.0-only
// Typed errors thrown by the CDP layer; src/tools maps them onto contracts.ToolErr.

import type { ToolErrorCode } from '../contracts'

export class CdpToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'CdpToolError'
  }
}

/** Thrown by write gates when the run was aborted (Stop) before the next CDP write. */
export class AbortedError extends Error {
  constructor() {
    super('Aborted before the next CDP write')
    this.name = 'AbortedError'
  }
}

/**
 * Called immediately before each CDP dispatch group; throws AbortedError when the run was stopped.
 * 'write' (default) marks an effectful dispatch (input events, file selection, focus); 'check' is an
 * abort check only, used before benign preparation like scrolling so a later failure still counts as not sent.
 */
export type WriteGate = (kind?: 'write' | 'check') => void

export function isCdpToolError(error: unknown): error is CdpToolError {
  return error instanceof CdpToolError
}
