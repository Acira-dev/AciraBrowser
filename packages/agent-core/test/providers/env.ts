// SPDX-License-Identifier: AGPL-3.0-only
// Tiny .env.local loader for live smoke tests. Reads <repo root>/.env.local if present and sets
// variables that are not already in process.env. Never logs file contents or values.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

let loaded = false

export function loadEnvLocal(): void {
  if (loaded) return
  loaded = true
  const here = path.dirname(fileURLToPath(import.meta.url))
  const file = path.resolve(here, '../../../../.env.local')
  if (!existsSync(file)) return
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).replace(/^export\s+/, '').trim()
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (process.env[key] === undefined) process.env[key] = value
  }
}

/** Reads an env var by the first name that is set. Returns undefined if none (never prints values). */
export function envKey(...names: string[]): string | undefined {
  loadEnvLocal()
  for (const n of names) {
    const v = process.env[n]
    if (v && v.trim()) return v.trim()
  }
  return undefined
}
