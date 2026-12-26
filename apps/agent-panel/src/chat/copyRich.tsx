// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U1-34): "Copy" on an answer puts BOTH forms on the clipboard: the Markdown as plain text (a code editor, a terminal) and the answer as
// formatted text (a mail or a document pastes a list as a list, not as "- item"). Where the browser cannot write two forms the plain text is still copied.
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Markdown } from './markdown'

/** The answer as HTML, drawn by the same renderer the thread uses, without its controls (a code block's Copy button never reaches the clipboard). */
export function answerHtml(markdown: string): string {
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:640px;pointer-events:none'
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    flushSync(() => root.render(<Markdown text={markdown} onOpenLink={() => undefined} />))
    host.querySelectorAll('button, .ap-codeblock__copy, .ap-codeblock__lang, .ap-sr-only, svg').forEach(n => n.remove())
    host.querySelectorAll('[class]').forEach(n => n.removeAttribute('class'))
    host.querySelectorAll('[style]').forEach(n => n.removeAttribute('style'))
    return host.innerHTML
  } finally {
    root.unmount()
    host.remove()
  }
}

export async function copyAnswer(markdown: string): Promise<void> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem
  if (Item && typeof navigator.clipboard?.write === 'function') {
    try {
      const html = answerHtml(markdown)
      await navigator.clipboard.write([new Item({ 'text/plain': new Blob([markdown], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })])
      return
    } catch { /* fall back to the plain text below */ }
  }
  await navigator.clipboard.writeText(markdown)
}
