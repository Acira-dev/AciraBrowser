// SPDX-License-Identifier: AGPL-3.0-only
// STOP HIDDEN (review, C10): something outside the box asks the composer to open one of its sheets ("Choose another AI" opens "Your AI"),
// instead of pressing the model key by script or stopping the task first. The composer that is on screen listens; with none, nothing happens.
export type ComposerSheet = 'plus' | 'mode' | 'ai' | 'page'
const listeners = new Set<(sheet: ComposerSheet) => void>()
export function openComposerSheet(sheet: ComposerSheet): void { for (const f of listeners) f(sheet) }
export function onComposerSheetRequest(f: (sheet: ComposerSheet) => void): () => void { listeners.add(f); return () => { listeners.delete(f) } }
