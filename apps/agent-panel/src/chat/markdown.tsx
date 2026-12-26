// SPDX-License-Identifier: AGPL-3.0-only
// Anti-exfiltration markdown: model output is untrusted. No raw HTML, no remote images (rendered as a placeholder, never
// fetched), links are inert buttons that show their real domain and open only on click through acira-agent:open-link.
// Audit 99 (B3): OUT-1 nested lists keep their indent and numbering, OUT-3 code blocks name their language and copy, OUT-4 headings, rules and
// strike-through, OUT-6 the host is shown once, links open in a background tab (Ctrl or Cmd: in front).
import { Check, Copy, ExternalLink } from '@/ui/icons'
import { fadeLine } from '../ui/motion/d-stream' // MOTION-D2 row 12
import { motionAllowed } from '../ui/usePresence'
import '../ui/motion/d-stream.css'
import { Fragment, memo, useState, type ReactNode } from 'react'
import { ipc } from '../ipc/client'
import { stripReordering } from '../ui/safeText'
import { ResultTable } from './ResultTable'
import { isTableStart, parseTable, splitRow, type TableData } from './table'

import { tr, trRich } from '../ui/tr'
/** A list as the answer wrote it: its items, and under an item the lists nested in it (each level indents 20 px with its own marker). */
export interface ListNode { ordered: boolean; /** the number the first item carries ("3." starts at 3) */ start: number; items: Array<{ text: string; children: ListNode[] }> }

export type Block =
  | { type: 'table'; table: TableData }
  | { type: 'p'; text: string }
  | { type: 'h'; level: number; text: string }
  | { type: 'code'; lang: string; text: string }
  | { type: 'ul' | 'ol'; list: ListNode }
  | { type: 'quote'; text: string }
  | { type: 'hr' }

// R1-WEBLANG: "•" / "◦" / "▪" / "‣" bullets (models that print plain-text lists) and Arabic-Indic / Persian digits ("١." "۲)") are list markers like "-" and "1."
const LI = /^(\s*)([-*+•◦▪‣]|[0-9٠-٩۰-۹]+[.)])\s+(.*)$/
const westernDigits = (marker: string): string => marker.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6f0))
const isNumbered = (marker: string): boolean => /[0-9٠-٩۰-۹]/.test(marker)
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/
const indentOf = (ws: string): number => ws.replace(/\t/g, '    ').length
const newList = (marker: string): ListNode => ({ ordered: isNumbered(marker), start: isNumbered(marker) ? Math.max(0, parseInt(westernDigits(marker), 10) || 1) : 1, items: [] })
const isBlockStart = (line: string): boolean => /^\s*(```|#{1,4}\s|>)/.test(line) || HR.test(line)

/** One list (with its nested lists) starting at lines[i]; stops at the first line that is not part of it. A blank line between items does not end the list. */
function parseList(lines: string[], i: number): { list: ListNode; next: number } {
  const first = LI.exec(lines[i]!)!
  const base = indentOf(first[1]!)
  const root = newList(first[2]!)
  const stack: Array<{ indent: number; list: ListNode }> = [{ indent: base, list: root }]
  let j = i
  while (j < lines.length) {
    const line = lines[j]!
    if (!line.trim()) {
      let k = j + 1
      while (k < lines.length && !lines[k]!.trim()) k++
      const nxt = k < lines.length ? LI.exec(lines[k]!) : null
      if (nxt && indentOf(nxt[1]!) >= base) { j = k; continue }
      break
    }
    const m = LI.exec(line)
    if (m) {
      const ind = indentOf(m[1]!)
      if (ind < base) break
      while (stack.length > 1 && ind < stack[stack.length - 1]!.indent) stack.pop()
      let top = stack[stack.length - 1]!
      if (ind > top.indent) {
        const parent = top.list.items[top.list.items.length - 1]
        if (parent) { const nested = newList(m[2]!); parent.children.push(nested); top = { indent: ind, list: nested }; stack.push(top) }
      } else if (stack.length === 1 && top.list.ordered !== isNumbered(m[2]!)) break // "1." then "-" at the same indent: a new list
      top.list.items.push({ text: m[3]!, children: [] })
      j++
      continue
    }
    // an indented line that is not a marker continues the item above it
    if (/^\s{2,}\S/.test(line) && !isBlockStart(line)) {
      const list = stack[stack.length - 1]!.list
      const item = list.items[list.items.length - 1]
      if (item) item.text += ` ${line.trim()}`
      j++
      continue
    }
    break
  }
  return { list: root, next: j }
}

export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) body.push(lines[i++]!)
      i++ // closing fence (or end of input while streaming)
      out.push({ type: 'code', lang: fence[1] ?? '', text: body.join('\n') })
      continue
    }
    if (!line.trim()) { i++; continue }
    const h = /^(#{1,4})\s+(.*)$/.exec(line)
    if (h) { out.push({ type: 'h', level: h[1]!.length, text: h[2]! }); i++; continue }
    if (HR.test(line) && !LI.test(line)) { out.push({ type: 'hr' }); i++; continue }
    if (LI.test(line)) {
      const { list, next } = parseList(lines, i)
      out.push({ type: list.ordered ? 'ol' : 'ul', list })
      i = next
      continue
    }
    if (isTableStart(lines, i)) {
      const { table, next } = parseTable(lines, i)
      out.push({ type: 'table', table })
      i = next
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) body.push(lines[i++]!.replace(/^\s*>\s?/, ''))
      out.push({ type: 'quote', text: body.join('\n') })
      continue
    }
    const para: string[] = [line]
    i++
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines[i]!) && !LI.test(lines[i]!) && !isTableStart(lines, i)) para.push(lines[i++]!)
    out.push({ type: 'p', text: para.join('\n') })
  }
  return out
}

/** http/https only; anything else (javascript:, data:, file:, acira-agent:) is shown as plain text. */
export function safeUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim())
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null
  } catch {
    return null
  }
}

export interface OpenOptions { /** Ctrl or Cmd was held: open the page in front of the chat */ foreground?: boolean }

/** OUT-6: a link opens in a background tab (the chat stays on screen); Ctrl or Cmd opens it in front. Main decides how it opens it. */
export function openLink(url: string, opts?: OpenOptions): void {
  void ipc().invoke('open-link', { url, ...(opts?.foreground ? { foreground: true } : { background: true }) }).catch(() => undefined)
}

const INLINE_SRC =
  /(`[^`\n]+`)|(!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\))|(\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\))|(\*\*([^*\n]+)\*\*)|(__([^_\n]+)__)|(\*([^*\n]+)\*)|(\b_([^_\n]+)_\b)|(https?:\/\/[^\s<>)\]]+)|(~~([^~\n]+)~~)/g

type Opener = (u: string, o?: OpenOptions) => void

/** The host is shown once, after a link whose own words are not already that address (a link that reads "docs.acira.com" but goes elsewhere still shows where). */
const sayHost = (label: string, host: string): boolean => {
  const bare = (s: string) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
  return !bare(label).startsWith(bare(host))
}

function LinkText({ url, label, plainLabel, onOpen, host = true }: { url: URL; label: ReactNode; plainLabel?: string; onOpen: Opener; host?: boolean }) {
  const showHost = host && (plainLabel === undefined || sayHost(plainLabel, url.hostname))
  return (
    <>
      <button type="button" className="ap-link" dir="auto" title={tr("pn.chat.markdown.opensInANewTab", { href: url.href })} onClick={e => (e.ctrlKey || e.metaKey ? onOpen(url.href, { foreground: true }) : onOpen(url.href))}>{label}<ExternalLink size={12} className="ap-link__ext" aria-hidden="true" /></button>
      {/* a real space, not only a margin: copied or read aloud the address does not stick to the link's last word ("Canal(en.wikipedia.org)") */}
      {showHost && <>{' '}<span className="ap-link__domain" dir="ltr">({url.hostname})</span></>}
    </>
  )
}

/** An address the answer has not finished writing carries this invisible mark inside its scheme (see `unfinished`): it is not an address yet, so it is shown as the plain text it is. */
const NOT_YET = '⁣'
const plain = (t: string): string => (t.includes(NOT_YET) ? t.split(NOT_YET).join('') : t)

/**
 * R101 receipt: the answer is still being written. Only the line being written can be unfinished, and an unfinished piece of markup must read as its own words, not as
 * its raw marks (`[CT-4830](desk-fx.te`, `**Total`, a lone "-" or "1."), and must never be a clickable address: a link whose closing ")" has not arrived is its label in
 * plain text, and an address at the very end is plain text until something follows it. Pure; it only removes marks or adds the invisible NOT_YET mark. The finished answer
 * never goes through here, so its link rules (and what is clickable) are exactly what they were.
 */
export function unfinished(text: string): string {
  const fences = text.split('\n').filter(l => /^\s*```/.test(l)).length
  if (fences % 2 === 1) return text // inside a code block: shown as written
  const nl = text.lastIndexOf('\n')
  const head = text.slice(0, nl + 1)
  let line = text.slice(nl + 1)
  if (/^\s*(?:[-*+•◦▪‣]|[0-9٠-٩۰-۹]+[.)]|#{1,4}|>)\s*$/.test(line)) return head // a list, heading or quote mark with nothing after it yet
  // a table row that is still being written: its closing "|" (or a cell for every column of the header) has not arrived, so it is not a row yet; a lone line of pipes is a header whose separator has not come
  if (/^\s*\|/.test(line)) {
    const before = head.split('\n').slice(0, -1)
    let from = before.length
    while (from > 0 && /^\s*\|/.test(before[from - 1]!)) from--
    const block = before.slice(from)
    if (block.length === 0 || !/\|\s*$/.test(line) || splitRow(line).length < splitRow(block[0]!).length) return head
  }
  // a link or image whose end has not arrived: its label, plain
  line = line.replace(/!?\[([^\]\n]*)(?:\](?:\([^)\n]*)?)?$/, '$1')
  // emphasis opened and not closed: drop the last mark of an odd count
  for (const mark of ['**', '__', '~~']) {
    if ((line.split(mark).length - 1) % 2 === 1) { const i = line.lastIndexOf(mark); line = line.slice(0, i) + line.slice(i + mark.length) }
  }
  if ((line.split('`').length - 1) % 2 === 1) { const i = line.lastIndexOf('`'); line = line.slice(0, i) + line.slice(i + 1) }
  const body = line.replace(/^\s*[*+-]\s+/, '')
  if ([...body.matchAll(/(?<!\*)\*(?!\*)/g)].length % 2 === 1) { const i = line.lastIndexOf('*'); if (i >= line.length - body.length) line = line.slice(0, i) + line.slice(i + 1) }
  // an address at the very end may still be growing: not an address yet
  line = line.replace(/https?:\/\/[^\s<>)\]]*$/, u => u.replace(/^(https?)/, `$1${NOT_YET}`))
  return head + line
}

const textOfNodes =(s: string): string => s.replace(/\*\*|__|`/g, '')

/** `inLink`: the text is the label of a link. A label is plain text (bold, italic, code only): an address, image or second link in it is NOT
 *  made clickable, so one link is exactly one button and the destination shown beside it is the one that opens. */
export function renderInline(text: string, onOpen: Opener, keyBase = 'i', inLink = false): ReactNode[] {
  const nodes: ReactNode[] = []
  let last = 0
  let n = 0
  // A fresh regex per call: renderInline recurses (bold/link text) and a shared global regex would loop forever.
  const re = new RegExp(INLINE_SRC.source, "g")
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) nodes.push(plain(text.slice(last, m.index)))
    const key = `${keyBase}-${n++}`
    if (inLink && (m[2] || m[5] || m[16])) {
      nodes.push(m[2] ? `[image: ${m[3] || 'image'}]` : m[5] ? m[6]! : m[16]!)
      last = m.index + m[0].length
      continue
    }
    if (m[1]) nodes.push(<code key={key} className="ap-code" dir="ltr">{m[1].slice(1, -1)}</code>)
    else if (m[2]) {
      // Remote images are never loaded: a placeholder says so, with the source as a link.
      const u = safeUrl(m[4]!)
      const alt = m[3] || 'image'
      nodes.push(<Fragment key={key}><span className="ap-md__image">{trRich("pn.chat.markdown.imageNotLoadedExternalImages", { alt: alt })}</span>{u ? <>{' '}<LinkText url={u} label={tr("pn.chat.markdown.openImage")} onOpen={onOpen} /></> : null}</Fragment>)
    } else if (m[5]) {
      const u = safeUrl(m[7]!)
      nodes.push(u ? <LinkText key={key} url={u} label={renderInline(m[6]!, onOpen, key, true)} plainLabel={textOfNodes(m[6]!)} onOpen={onOpen} /> : <span key={key}>{m[6]}</span>)
    } else if (m[8] || m[10]) nodes.push(<strong key={key}>{renderInline((m[9] ?? m[11])!, onOpen, key, inLink)}</strong>)
    else if (m[12] || m[14]) nodes.push(<em key={key}>{renderInline((m[13] ?? m[15])!, onOpen, key, inLink)}</em>)
    else if (m[17]) nodes.push(<del key={key}>{renderInline(m[18]!, onOpen, key, inLink)}</del>)
    else if (m[16]) {
      const bare = m[16].replace(/[.,;:!?]+$/, '')
      const u = safeUrl(bare)
      // a bare address IS its own host: shown once, as the link's words
      nodes.push(u ? <LinkText key={key} url={u} host={false} label={u.hostname + (u.pathname.length > 1 ? u.pathname.slice(0, 24) + (u.pathname.length > 24 ? '...' : '') : '')} onOpen={onOpen} /> : <span key={key}>{bare}</span>)
      last = m.index + bare.length
      re.lastIndex = last
      continue
    }
    last = m.index + m[0].length
  }
  if (last < text.length) nodes.push(plain(text.slice(last)))
  return nodes
}

/** OUT-3: the language at the top left, Copy at the top right (on hover and focus; always on touch), "Copied" for 1.5 s. */
function CodeBlock({ lang, text, noCopy }: { lang: string; text: string; /** P1: the engine found a command in this answer (or the answer is not final yet): no one-click copy */ noCopy?: boolean }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { setCopied(false) }
  }
  return (
    <div className="ap-codeblock" dir="ltr" data-lang={lang || undefined} data-nocopy={noCopy || undefined}>
      {lang && <span className="ap-codeblock__lang">{lang}</span>}
      {!noCopy && <button type="button" className="ap-codeblock__copy" data-copied={copied || undefined} onClick={() => void copy()} aria-label={copied ? tr("error.copied") : tr("pn.chat.markdown.copyCode")}>
        {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}{copied ? tr("error.copied") : tr("error.copy")}
      </button>}
      <pre className="ap-pre"><code>{text}</code></pre>
    </div>
  )
}

function ListView({ list, keyBase, onOpen, fade }: { list: ListNode; keyBase: string; onOpen: Opener; /** the answer is being written and this list is its last block: the newest words of its last item fade in */ fade?: boolean }) {
  const items = list.items.map((it, j) => {
    const lastItem = fade === true && j === list.items.length - 1
    const inline = renderInline(it.text, onOpen, `${keyBase}-${j}`)
    return (
    <li key={j}>
      {lastItem && it.children.length === 0 ? fadeLine(inline, `${keyBase}-${j}`) : inline}
      {it.children.map((c, k) => <ListView key={k} list={c} keyBase={`${keyBase}-${j}-${k}`} onOpen={onOpen} fade={lastItem && k === it.children.length - 1} />)}
    </li>
    )
  })
  return list.ordered ? <ol dir="auto" start={list.start !== 1 ? list.start : undefined}>{items}</ol> : <ul dir="auto">{items}</ul>
}

/**
 * P1: `noCopy` is 'all' while the answer is still being written (the engine has not looked at it yet) and, once it is final, the command lines the engine found in it
 * (runtime/answer-inspector.ts): a code block that holds one has no Copy button. The text stays selectable.
 */
function MarkdownView({ text, onOpenLink = openLink, noCopy, streaming, fade, cut }: { /** MOTION-D2: force the tail fade on or off (default: on while streaming where motion plays) */ fade?: boolean; /** DSNB13g (REAL57): the words were cut off (Stop, an error): the end reads as the streaming view showed it (a half-written link is its label, a half row is not shown), nothing fades */ cut?: boolean; text: string; onOpenLink?: Opener; noCopy?: 'all' | readonly string[]; /** the answer is still being written: its unfinished last line is shown as plain words (see `unfinished`) */ streaming?: boolean }) {
  const blocks = parseBlocks(streaming || cut ? unfinished(stripReordering(text)) : stripReordering(text))
  // MOTION-D2 row 12: only while the answer is being written, and only where the browser animates (jsdom / reduced motion: no wrapping at all); `fade` forces it for tests
  const fadeOn = fade ?? (streaming === true && motionAllowed())
  // LAG-CHAT (24 Dec): a finished block is drawn once. While an answer streams only its last block changes, so only that one renders again
  // (before, every token re-rendered every block: a finished table measured itself again with forced layouts, and the cost grew with the answer)
  return (
    <div className="ap-md">
      {blocks.map((b, i) => <MdBlock key={`b${i}`} k={`b${i}`} b={b} sig={JSON.stringify(b)} fade={fadeOn && i === blocks.length - 1} onOpenLink={onOpenLink} noCopy={noCopy} />)}
    </div>
  )
}

const sameNoCopy = (a: 'all' | readonly string[] | undefined, b: 'all' | readonly string[] | undefined): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]))
/** Build 36 (c): an answer whose words have not changed is not read again. When the thread re-renders (Run pressed on a plan card, a step arriving, a menu opening) every finished message used to be
 *  parsed and compared block by block again, a cost that grew with the length of the chat; now only a message whose words, state or copy rule changed is. */
export const Markdown = memo(MarkdownView, (a, b) => a.text === b.text && a.streaming === b.streaming && a.cut === b.cut && a.fade === b.fade && a.onOpenLink === b.onOpenLink && sameNoCopy(a.noCopy, b.noCopy))

type MdBlockProps = { k: string; b: Block; sig: string; fade: boolean; onOpenLink: Opener; noCopy?: 'all' | readonly string[] }
const MdBlock = memo(function MdBlock({ k: key, b, fade: fadeOn, onOpenLink, noCopy }: MdBlockProps) {
  switch (b.type) {
    case 'table': return <ResultTable table={b.table} renderCell={(src, k, plain) => renderInline(src, onOpenLink, `${key}-${k}`, plain)} />
    case 'code': return <CodeBlock lang={b.lang} text={b.text} noCopy={noCopy === 'all' || (Array.isArray(noCopy) && noCopy.some(c => c.length > 0 && b.text.includes(c)))} />
    case 'h': return <p dir="auto" className={`ap-md__h ap-md__h${b.level}`} role="heading" aria-level={Math.min(6, b.level + 2)}>{renderInline(b.text, onOpenLink, key)}</p>
    case 'ul': case 'ol': return <ListView list={b.list} keyBase={key} onOpen={onOpenLink} fade={fadeOn} />
    case 'quote': return <blockquote dir="auto">{renderInline(b.text, onOpenLink, key)}</blockquote>
    case 'hr': return <hr className="ap-md__rule" />
    default: return (
      <p dir="auto">
        {b.text.split('\n').map((ln, j, arr) => (
          <Fragment key={j}>{fadeOn && j === arr.length - 1 ? fadeLine(renderInline(ln, onOpenLink, `${key}-${j}`), `${key}-${j}`) : renderInline(ln, onOpenLink, `${key}-${j}`)}{j < arr.length - 1 ? <br /> : null}</Fragment>
        ))}
      </p>
    )
  }
}, (a, b) => a.sig === b.sig && a.fade === b.fade && a.onOpenLink === b.onOpenLink && a.noCopy === b.noCopy && a.k === b.k)
