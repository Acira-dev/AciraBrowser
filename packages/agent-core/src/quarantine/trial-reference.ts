// SPDX-License-Identifier: AGPL-3.0-only
// Request classification and the secret / card detectors, as ONE import point for the quarantine's callers. The TypeScript engines (trial-protocol.ts, trial-leaks.ts) are the only implementation.
// RULED 10 Dec 2026 by the founder: the tested TypeScript engines are the ones that run. The compiled core (native/guard-core, Rust to WebAssembly) that used to answer the same questions
// behind an environment switch, and its loader (formerly trial-native.ts), left the product: the loader is kept, retired and unused, in packages/agent-core/native/retired/.

export { chunkingShape, keyHits, opaqueBody, panHits, shannonEntropy, urlShape } from './trial-leaks'
export { classifyRequest, isPspHost, isTelemetryUrl, verbEffect } from './trial-protocol'

/** Does this body look like something the deterministic parsers can read (a JSON document or a form-encoded list)? */
export function bodyParsed(text: string | undefined): boolean {
  if (!text) return false
  const t = text.trimStart()
  if (t[0] === '{' || t[0] === '[') {
    try {
      JSON.parse(text)
      return true
    } catch {
      return false
    }
  }
  return /^[\w%.[\]+-]+=[^&\s]*(?:&[\w%.[\]+-]+=[^&\s]*)*$/.test(text.slice(0, 2048))
}
