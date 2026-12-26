// SPDX-License-Identifier: AGPL-3.0-only
// RULED 13 Dec 2026 (REDS3, the team): a plain .mjs script of scripts/ starts with a shebang line. In a CRLF checkout that line ends in CR and a direct import fails to parse ("Invalid or unexpected token").
// The test loads a copy without that first line (the code under test is the same text); it is green in a CRLF and in an LF checkout. No repo-wide line-ending rule.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export async function importScript<T>(file: string): Promise<T> {
  const dir = mkdtempSync(path.join(tmpdir(), 'acira-script-'))
  const copy = path.join(dir, path.basename(file))
  writeFileSync(copy, readFileSync(file, 'utf8').replace(/^#![^\r\n]*\r?\n/, ''))
  return (await import(pathToFileURL(copy).href)) as T
}
