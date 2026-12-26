// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the download facts (site, name, class of the file type) moved unchanged from policy/download-decision.ts (which re-exports them and keeps the judge).
// R101 DLGATE (RULED 29 Nov 2026 by the team): a download that starts from a click on a button (its file type unknown at click time) is judged ONCE, when the browser's download event gives the REAL
// file name and site. This is the ONE decision function for that moment. It does not carry a second table or a second rule: it builds the facts of a typed download address (the site's origin plus the real
// file name as the path) and asks the same lattice (`evaluate`) that decides a download whose address shows its type: a plain type from a site on the plan = allow; an archive / container / untyped file
// = ask once; a dangerous type = the floor Block; a site off the plan = ask; the person's saved rules first. Facts that cannot be read (no name, no site) = ask.

import type { ActionFacts, Decision, PolicyInput, Verdict } from '../contracts'
import { downloadKeepsAsk } from './eval-collect'
import { downloadTypeOfUrl, originOf, parseUrl } from './urls'

/** What exists when the browser starts a download. */
export interface DownloadEventFacts {
  /** The file name the browser resolved (suggested name / Content-Disposition). */
  fileName?: string
  mime?: string
  /** The download's own address. A blob: or data: address names no site: the page that created it does. */
  downloadUrl?: string
  /** The page the download started from. */
  pageUrl?: string
}

/** plain = a document / picture / data file; keep = an archive, container or a file whose type cannot be told; dangerous = the floor Block. */
export type DownloadClass = 'plain' | 'keep' | 'dangerous'

export interface DownloadJudgement {
  decision: Decision
  ruleIds: string[]
  /** FIX5: the reason codes of the verdict the judgement came from (the gate tells the executable-download floor apart by its code). */
  reasonCodes?: import('../guard/reason-codes').ReasonCode[]
  reasonTpl: string
  cls: DownloadClass
  /** The origin the file is judged against (the download's site; for a blob: / data: address the creating page's). '' = could not be read. */
  site: string
  fileName: string
  /** RULED 25 Dec 2026 (review round, finding 14): the file stays blocked, and a chat run would have asked about it: a run the clock started ends here as "needs you" (runtime/trial-shell.ts). */
  needsPerson?: true
}

const STRICTNESS: Record<DownloadClass, number> = { plain: 0, keep: 1, dangerous: 2 }
/** The stricter of two classes (an approval given for one class never covers a stricter one). */
export const stricterDownloadClass = (a: DownloadClass, b: DownloadClass): DownloadClass => (STRICTNESS[a] >= STRICTNESS[b] ? a : b)
export const downloadClassRank = (c: DownloadClass): number => STRICTNESS[c]

/** The last path piece, as a browser would save it ("dir/x.pdf" -> "x.pdf"); the tail normalisation (dots, spaces, ";1", double extensions) is the one the address rule uses. */
export function baseName(raw: string): string {
  return String(raw ?? '').split(/[\\/]/).pop() ?? ''
}

/** The origin a download is judged against: the download's own site, or for a blob: / data: / file-less address the page that made it. */
export function downloadSiteOf(d: DownloadEventFacts): string {
  const own = d.downloadUrl ? parseUrl(d.downloadUrl) : undefined
  if (own && (own.protocol === 'https:' || own.protocol === 'http:')) return own.origin
  // blob:https://site/uuid carries the creating page's origin; data: and anything else: the page itself
  if (own && own.protocol === 'blob:') {
    const inner = originOf(d.downloadUrl!.slice('blob:'.length))
    if (inner && /^https?:/i.test(inner)) return inner
  }
  const page = d.pageUrl ? parseUrl(d.pageUrl) : undefined
  return page && (page.protocol === 'https:' || page.protocol === 'http:') ? page.origin : ''
}

/** The facts of a download address with the real name: origin + "/" + the name (escaped, so every character of it is read by the one table). undefined = the name or the site cannot be read. */
export function downloadFactsOf(d: DownloadEventFacts): { facts: ActionFacts; site: string; fileName: string } | undefined {
  const fileName = baseName(d.fileName ?? '').trim()
  const site = downloadSiteOf(d)
  if (!fileName || !site) return undefined
  const destinationUrl = `${site}/${encodeURIComponent(fileName)}`
  const pageOrigin = d.pageUrl ? originOf(d.pageUrl) : undefined
  const facts: ActionFacts = {
    tool: 'download',
    kind: 'download',
    effect: 'write',
    ...(d.pageUrl ? { url: d.pageUrl } : {}),
    ...(pageOrigin ? { origin: pageOrigin } : {}),
    destinationUrl,
  }
  return { facts, site, fileName }
}

/**
 * DL9: the sentence that is TRUE for a file Acira asks about, by what its name shows (the asking itself is decided elsewhere and is not changed here).
 * archive = its own reason; a kind that can run or carry code keeps the old sentence; no readable type = Acira says it could not tell; a known harmless type = the plain default reason.
 */
export function downloadWhyTplOfName(fileName: string): 'approval.why.archive_download' | 'approval.why.executable_download' | 'approval.why.unknown_kind_download' | 'why.default.file_download' {
  const name = baseName(fileName).trim()
  if (/\.(?:zip|7z|rar|tar|gz|tgz|bz2|xz|zst)$/i.test(name)) return 'approval.why.archive_download'
  const u = parseUrl(`https://file.invalid/${encodeURIComponent(name)}`)
  if (!u) return 'approval.why.unknown_kind_download'
  const cls = downloadClassOfName(name)
  if (cls === 'dangerous') return 'approval.why.executable_download'
  if (!downloadTypeOfUrl(u).ext) return 'approval.why.unknown_kind_download'
  return cls === 'keep' ? 'approval.why.executable_download' : 'why.default.file_download'
}

/** The class of a real file name (the same table and tail normalisation as a typed address). */
export function downloadClassOfName(fileName: string): DownloadClass {
  const u = parseUrl(`https://file.invalid/${encodeURIComponent(baseName(fileName))}`)
  if (!u) return 'keep'
  if (downloadTypeOfUrl(u).executable) return 'dangerous'
  return downloadKeepsAsk(u.href) ? 'keep' : 'plain'
}
