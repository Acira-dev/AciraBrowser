#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Verifies an Acira audit export (format acira-audit/1): a file saved from the Audit page, or the folder the continuous writer fills.
//   node verify-audit-export.mjs <file | folder> [more files ...] [--head=<hash>] [--count=<n>]
// Checks, record by record: the line is valid JSON, `n` counts up by one, `prev` is the hash of the record before, `hash` is the sha256 of the record's own JSON without the `hash` key. A saved export
// (it opens with `export.opened`) must also close with `export.closed` and its record count. Across the files of a folder (sorted by name) the first record of each file must continue the one before.
// A single saved file must start at the beginning of its chain (--partial: one daily file out of a folder). --head / --count: the last hash and the last `n` your log collector has seen: a file whose end is earlier than that has had its tail cut off.
// Exit 0: "OK <records> records, head <hash>". Exit 1: "FAIL <file> line <k>: <why>" naming the first bad line. No dependencies; reads files only.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const GENESIS = '0'.repeat(64)
const KEY_ORDER = ['v', 'n', 'at', 't', 'kind', 'group', 'id', 'run', 'chat', 'seq', 'actor', 'approvedBy', 'decision', 'rules', 'site', 'where', 'to', 'what', 'target', 'masked', 'worker', 'model', 'account', 'answer', 'safety', 'detail', 'prev']
const sha = (t) => createHash('sha256').update(t).digest('hex')

/** Verifies the lines of one or more files in order. Returns { ok, records, head, last, file?, line?, why?, warnings }. */
export function verifyLines(files, opts = {}) {
  const warnings = []
  let prev = null
  let n = 0
  let records = 0
  let opened = false
  let closed = false
  let closedCount = -1
  let inside = 0
  const fail = (file, line, why) => ({ ok: false, file, line, why, records, head: prev ?? GENESIS, last: n, warnings })
  for (let fi = 0; fi < files.length; fi++) {
    const { name, text } = files[fi]
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    for (let i = 0; i < lines.length; i++) {
      const line = i + 1
      let rec
      try { rec = JSON.parse(lines[i]) } catch { return fail(name, line, 'not valid JSON (the line was changed or cut)') }
      if (!rec || typeof rec !== 'object' || rec.v !== 1) return fail(name, line, 'not an acira-audit/1 record')
      if (typeof rec.n !== 'number' || typeof rec.prev !== 'string' || typeof rec.hash !== 'string') return fail(name, line, 'missing n, prev or hash')
      if (prev === null) {
        // the first record we see: a whole chain starts at the genesis hash; a later file of a folder whose earlier files were deleted may start anywhere
        if (rec.prev !== GENESIS && opts.anchored) return fail(name, line, 'the file does not start at the beginning of the chain (its first records were cut off)')
        if (rec.prev !== GENESIS) warnings.push(`${name}: the chain starts at record ${rec.n}; the earlier files are not here`)
        else if (rec.n !== 1) return fail(name, line, `the first record must be number 1, found ${rec.n}`)
        n = rec.n - 1
        prev = rec.prev
      }
      if (rec.n !== n + 1) return fail(name, line, `record number ${rec.n} where ${n + 1} was expected (a record was removed or added)`)
      if (rec.prev !== prev) return fail(name, line, 'the link to the record before does not match (a record was removed, added or changed)')
      const ordered = {}
      for (const k of KEY_ORDER) if (rec[k] !== undefined) ordered[k] = rec[k]
      for (const k of Object.keys(rec)) if (k !== 'hash' && !(k in ordered)) return fail(name, line, `unknown key "${k}" (the line was changed)`)
      if (sha(JSON.stringify(ordered)) !== rec.hash) return fail(name, line, 'the content does not match its hash (the line was changed)')
      if (records === 0 && rec.kind === 'export.opened') opened = true
      if (rec.kind === 'export.closed') { closed = true; closedCount = rec.detail?.records ?? -1 }
      else if (opened && !closed && !(records === 0)) inside++
      prev = rec.hash
      n = rec.n
      records++
    }
  }
  if (records === 0) return { ok: false, file: files[0]?.name ?? '', line: 0, why: 'no records', records, head: GENESIS, last: 0, warnings }
  if (opened) {
    if (!closed) return { ok: false, file: files.at(-1).name, line: 0, why: 'the export has no closing record (its end was cut off)', records, head: prev, last: n, warnings }
    if (closedCount !== inside) return { ok: false, file: files.at(-1).name, line: 0, why: `the closing record counts ${closedCount} records but ${inside} are there`, records, head: prev, last: n, warnings }
  }
  if (opts.count !== undefined && n < opts.count) return { ok: false, file: files.at(-1).name, line: 0, why: `the chain ends at record ${n} but record ${opts.count} was seen elsewhere (the end was cut off)`, records, head: prev, last: n, warnings }
  if (opts.head && opts.count !== undefined && n === opts.count && prev !== opts.head) return { ok: false, file: files.at(-1).name, line: 0, why: 'the last hash is not the one that was seen elsewhere', records, head: prev, last: n, warnings }
  return { ok: true, records, head: prev, last: n, warnings }
}

export function collectFiles(inputs) {
  const out = []
  for (const input of inputs) {
    const st = fs.statSync(input)
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(input).filter((x) => /^acira-audit-.*\.ndjson$/.test(x)).sort()) out.push({ name: f, text: fs.readFileSync(path.join(input, f), 'utf8') })
    } else out.push({ name: path.basename(input), text: fs.readFileSync(input, 'utf8') })
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true] }))
  const inputs = args.filter((a) => !a.startsWith('--'))
  if (inputs.length === 0) { console.error('usage: node verify-audit-export.mjs <file | folder> [--head=<hash>] [--count=<n>] [--partial]'); process.exit(2) }
  let files
  try { files = collectFiles(inputs) } catch (e) { console.error(`FAIL cannot read: ${e.message}`); process.exit(2) }
  const anchored = !flags.partial && inputs.every((p) => !fs.statSync(p).isDirectory())
  const r = verifyLines(files, { anchored, head: typeof flags.head === 'string' ? flags.head : undefined, count: flags.count !== undefined ? Number(flags.count) : undefined })
  for (const w of r.warnings) console.log(`note: ${w}`)
  if (r.ok) { console.log(`OK ${r.records} records, head ${r.head}`); process.exit(0) }
  console.log(`FAIL ${r.file}${r.line ? ` line ${r.line}` : ''}: ${r.why}`)
  process.exit(1)
}
