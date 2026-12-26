// SPDX-License-Identifier: AGPL-3.0-only
// 17 Dec (founder): ONE copy for a message, whoever shows it. The small Copy icon under the person's message and under the agent's answer, and the "Copy message" / "Copy answer" row of
// the right-click menu, are the same thing: the message's whole text (a message cut short with "Show more" is still copied whole), the answer written the way the engine allows (a command it
// flagged is left out and the person is told), and a write the clipboard refuses is said, never swallowed.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Check, Copy } from '@/ui/icons'
import { showToast } from '../state/app'
import { tr } from '../ui/tr'
import { copyAnswer } from './copyRich'
import { withoutFlagged } from './flagged'

/** The person's own words: plain text, exactly as typed (never read back as Markdown). */
export async function copyPlain(text: string): Promise<void> {
  if (typeof navigator.clipboard?.writeText !== 'function') throw new Error('no clipboard')
  await navigator.clipboard.writeText(text)
}

/** FIX-3: the agent's answer, without a command the engine found in it and could not tie to the person (and the person is told how many were left out). */
export async function copyAnswerChecked(answer: string, commands: readonly string[] | undefined): Promise<void> {
  const { text, removed } = withoutFlagged(answer, commands)
  await copyAnswer(text)
  if (removed > 0) showToast(tr('ap.copiedWithout', { n: removed }))
}

/** Said when the clipboard refuses a copy. */
export const copyFailed = (): void => showToast(tr('pn.app.copyFailed'))

// What the right-click menu copies for a message it was opened on: the bubble tells it (a message that cannot be copied yet, an answer the engine has not checked, tells nothing).
const copiers = new WeakMap<Element, () => (() => Promise<void>) | undefined>()
export function useBubbleCopy(ref: RefObject<HTMLElement | null>, copy: (() => Promise<void>) | undefined): void {
  const latest = useRef(copy)
  latest.current = copy
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    copiers.set(el, () => latest.current)
    return () => { copiers.delete(el) }
  }, [ref])
}
export const copierOf = (bubble: Element): (() => Promise<void>) | undefined => copiers.get(bubble)?.()

/** The icon under a message: the browser's quiet action button (icon only, named for a screen reader), with a short "Copied" state. */
export function MessageCopy({ label, onCopy }: { label: string; onCopy: () => Promise<void> }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const press = async () => {
    try {
      await onCopy()
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch { setCopied(false); copyFailed() }
  }
  return (
    <>
      <button type="button" className="at-msg-action at-msg-action--icon" aria-label={label} title={copied ? tr('error.copied') : label} data-copied={copied || undefined} onClick={() => { void press() }}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
      <span className="ap-sr-only" role="status">{copied ? tr('error.copied') : ''}</span>
    </>
  )
}
