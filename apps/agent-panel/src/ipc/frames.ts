// SPDX-License-Identifier: AGPL-3.0-only
// Frame (screenshot) URLs. Real frames are served by protocol.cjs; the dev mock swaps the resolver for data: URLs.
type Resolver = (runId: string, seq: number) => string

let resolver: Resolver = (runId, seq) => `acira-agent://frames/${encodeURIComponent(runId)}/${Math.max(0, Math.floor(seq))}.jpg`

export const frameUrl = (runId: string, seq: number): string => resolver(runId, seq)
export const setFrameResolver = (fn: Resolver): void => { resolver = fn }
