// SPDX-License-Identifier: AGPL-3.0-only
// The model catalogue's cache file (catalog.ts reads it at start, writes it after a refresh). Plain public data (model names, windows,
// list prices): nothing secret. Writes are atomic (temp file + rename) and never throw; a missing or damaged file is simply "no cache".

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CatalogCache } from './catalog'

export function fileCatalogCache(file: string): CatalogCache {
  return {
    read(): string | undefined {
      try {
        return readFileSync(file, 'utf8')
      } catch {
        return undefined
      }
    },
    write(text: string): void {
      try {
        mkdirSync(dirname(file), { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        writeFileSync(tmp, text, 'utf8')
        renameSync(tmp, file)
      } catch {
        /* the cache is an optimisation */
      }
    },
  }
}
