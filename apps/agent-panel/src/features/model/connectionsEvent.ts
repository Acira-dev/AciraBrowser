// SPDX-License-Identifier: AGPL-3.0-only
// R101 (D6/C9): one browser-window event for "what is connected changed" (an AI sign-in finished, failed or was cancelled, or an AI was
// signed out, possibly on another surface such as first-run setup). Main tells the panel (shell push `connections`); the panel reloads the
// providers and settings, and every list that keeps its own copy of the sign-in states listens here and reads the one store again.
export const CONNECTIONS_CHANGED = 'acira:connections-changed'

/** Calls `cb` whenever the connections changed elsewhere; returns the unsubscribe. */
export function onConnectionsChanged(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  window.addEventListener(CONNECTIONS_CHANGED, cb)
  return () => window.removeEventListener(CONNECTIONS_CHANGED, cb)
}
