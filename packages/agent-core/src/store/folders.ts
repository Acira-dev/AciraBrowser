// SPDX-License-Identifier: AGPL-3.0-only
// The names of the folders the agent keeps beside its database: attached files per chat (<dir>/uploads/<chat>/), long results per run (<dir>/run-outputs/<run>/). One place, so that whoever deletes a chat
// or a profile finds exactly the folders the runtime made.

export const UPLOADS = 'uploads'
export const RUN_OUTPUTS = 'run-outputs'

/** A chat's id (or a file's name) as one folder or file name: it cannot climb out of its folder or hold anything odd. */
export function safeSegment(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return String(raw ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_').slice(0, 100)
}

/** A run's id as the name of its folder of long results. */
export const outputsSegment = (runId: string): string => runId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 80) || 'run'
