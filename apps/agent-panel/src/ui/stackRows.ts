// SPDX-License-Identifier: AGPL-3.0-only
// ALIGN 22 (MOTION-B3): in a narrow panel (300-340 px) the answer buttons of a card never shrink and never leave a ragged second line. When their labels do not fit on ONE line the whole row stacks:
// full width, the same order (DOM order = Tab order: More, Deny, Allow last, so Allow stays the bottom one, nearest the thumb and where the card ends), 8 px apart. Decided from the real widths,
// so a short label in a wide panel stays a row. Only a data attribute is set (`data-stacked`); the look is in premium/design.css.
const ROWS = '.ap-approval .op-review-actions, .ap-dcard .ap-consent__actions, .ap-dcard .ap-card__foot'

/** Does the row, laid out as a row, need more than one line (a button on another line, or a label wider than its button)? */
export function rowOverflows(row: HTMLElement): boolean {
  const kids = Array.from(row.children).filter((c): c is HTMLElement => c instanceof HTMLElement && c.getClientRects().length > 0 && !c.classList.contains('ap-sr-only') && !c.classList.contains('ap-approval__details'))
  if (kids.length < 2) return false
  const top = kids[0]!.offsetTop
  return kids.some(k => Math.abs(k.offsetTop - top) > 2 || k.scrollWidth > k.clientWidth + 1)
}

export function applyStack(row: HTMLElement): boolean {
  row.removeAttribute('data-stacked')
  const stack = rowOverflows(row)
  if (stack) row.setAttribute('data-stacked', '')
  return stack
}

export function installStackRows(root: ParentNode = document): () => void {
  if (typeof ResizeObserver === 'undefined' || typeof document === 'undefined') return () => {}
  const seen = new WeakSet<Element>()
  const ro = new ResizeObserver(entries => { for (const e of entries) applyStack(e.target as HTMLElement) })
  const scan = () => root.querySelectorAll<HTMLElement>(ROWS).forEach(r => { if (!seen.has(r)) { seen.add(r); ro.observe(r); applyStack(r) } })
  const mo = new MutationObserver(() => requestAnimationFrame(scan))
  mo.observe(document.body, { childList: true, subtree: true })
  scan()
  return () => { ro.disconnect(); mo.disconnect() }
}
