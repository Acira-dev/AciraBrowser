// SPDX-License-Identifier: AGPL-3.0-only
// TELEM2 (U2): the digest of a report's canonical text (node only: the device names a report by it; the guard server computes its own with WebCrypto from the same text).
import { createHash } from 'node:crypto'
import { encodeReport } from './schema'
import type { DecisionReport } from './vocab'

/** sha256 of the canonical text, hex: what a later signed call can name the report by */
export const reportDigest = (r: DecisionReport): string => createHash('sha256').update(encodeReport(r)).digest('hex')
