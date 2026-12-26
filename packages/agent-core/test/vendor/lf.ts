// SPDX-License-Identifier: AGPL-3.0-only
// RULED 13 Dec 2026 (REDS3, the team): the vendor pins (SHA256 / byte counts in PROVENANCE.json) are of the UPSTREAM bytes, which use LF line ends. A Windows checkout (core.autocrlf=true) stores the same
// files with CRLF, so the raw bytes differ while the content does not. These helpers read a vendored file with CRLF turned back into LF, so the pin is still a pin of the upstream content; a real change of a
// byte still changes the hash (test/vendor/lf-pin.test.ts proves it). Binary files (a NUL byte) are returned untouched. No repo-wide line-ending rule is involved.
import { readFileSync } from 'node:fs'

export function lfBytes(b: Buffer): Buffer {
  if (b.includes(0)) return b
  const out = Buffer.allocUnsafe(b.length)
  let n = 0
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0x0d && b[i + 1] === 0x0a) continue
    out[n++] = b[i]!
  }
  return out.subarray(0, n)
}
export const readLfBytes = (file: string): Buffer => lfBytes(readFileSync(file))
export const readLf = (file: string): string => readLfBytes(file).toString('utf8')
