// SPDX-License-Identifier: AGPL-3.0-only
// Terms / Privacy / Refund / Support in the account surfaces. The links come from the release's public config (legalTermsUrl, legalPrivacyUrl,
// legalRefundUrl, supportEmail, supportUrl) through account.info; a build without them shows none of this (a development build has nothing to link).
// Links open only on click, through the same safe path as every other panel link (acira-agent:open-link, web addresses only).
import { useId, useState } from 'react'
import { openLink } from '../../chat/markdown'
import { needsConsent, type LegalLinksView } from './model'
import { tr, trRich } from '../../ui/tr'
import './account.css'

function LinkButton({ href, children }: { href: string; children: string }) {
  let host = ''
  try { host = new URL(href).host } catch { /* shown without a host */ }
  return <button type="button" className="ap-acc-link" title={host || undefined} onClick={() => openLink(href)}>{children}</button>
}

/** "I agree to the Terms and Privacy Policy": required before an e-mail is sent or Upgrade is pressed. Renders nothing when the build has no legal links. */
export function ConsentBox({ legal, checked, onChange, disabled }: { legal: LegalLinksView; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId()
  if (!needsConsent(legal)) return null
  return (
    <label className="ap-acc-consent" htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span>
        {trRich("pn.account.legal.iAgreeToTheAnd", { Terms: legal.terms ? <LinkButton href={legal.terms}>{tr("pn.account.legal.terms")}</LinkButton> : tr("pn.account.legal.terms"), Policy: legal.privacy ? <LinkButton href={legal.privacy}>{tr("pn.account.legal.privacyPolicy")}</LinkButton> : tr("pn.account.legal.privacyPolicy") })}</span>
    </label>
  )
}

/** The quiet row at the bottom of Plan & usage and Help: Terms, Privacy, Refunds, Support. Empty (null) when the build has no links. */
export function LegalFooter({ legal }: { legal: LegalLinksView }) {
  const [copied, setCopied] = useState(false)
  const items: Array<{ label: string; href: string }> = []
  if (legal.terms) items.push({ label: tr("pn.account.legal.terms"), href: legal.terms })
  if (legal.privacy) items.push({ label: tr("section.privacy"), href: legal.privacy })
  if (legal.refund) items.push({ label: tr("pn.account.legal.refunds"), href: legal.refund })
  if (legal.support) items.push({ label: tr("pn.account.legal.support2"), href: legal.support })
  if (items.length === 0 && !legal.supportEmail) return null
  const copy = async () => {
    try { await navigator.clipboard.writeText(legal.supportEmail ?? ''); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* the address is on screen: select it */ }
  }
  return (
    <nav className="ap-acc-legal" aria-label={tr("pn.about.AboutSection.legalAndSupport")}>
      {items.map(i => <LinkButton key={i.label} href={i.href}>{i.label}</LinkButton>)}
      {legal.supportEmail && (
        <span className="ap-acc-legal__mail">
          {trRich("pn.account.legal.support", { span: <span className="ap-acc-legal__addr">{legal.supportEmail}</span>, button: <button type="button" className="ap-acc-link" onClick={() => void copy()}>{copied ? tr("error.copied") : tr("error.copy")}</button> })}</span>
      )}
    </nav>
  )
}
