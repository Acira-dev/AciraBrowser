// SPDX-License-Identifier: AGPL-3.0-only
// Settings > About: version, licence (AGPL-3.0-only) with the licence text, third-party notices (including the BrowserOS-derived agent code), the source-code address of this release,
// and the legal and support pages. The addresses come from the release's public config through main; one that is not set is said to be not set (never a dead link).
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { buildTime, normalizeAbout, normalizeOpen, SOURCE_PLACEHOLDER, FALLBACK_LICENSE, type AboutInfo } from './about'
import { tr, trRich } from '../../ui/tr'
import './about.css'

type Which = 'license' | 'notices' | 'source'

export function AboutSection() {
  const [info, setInfo] = useState<AboutInfo | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')
  const [problem, setProblem] = useState('')

  useEffect(() => {
    let alive = true
    ipc()
      .invoke<unknown>('about.info', {})
      .then((raw) => { if (!alive) return; const a = normalizeAbout(raw); setInfo(a); setState(a ? 'ready' : 'none') })
      .catch(() => { if (alive) setState('none') })
    return () => { alive = false }
  }, [])

  const openLink = (url: string) => { void ipc().invoke('open-link', { url }).catch(() => undefined) }
  const openFile = async (which: Which) => {
    setProblem('')
    try {
      const outcome = normalizeOpen(await ipc().invoke<unknown>('about.openLegal', { which }))
      if (outcome.kind === 'error') setProblem(outcome.message)
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message.slice(0, 200) : tr("pn.about.couldnTOpenThatDocument"))
    }
  }

  if (state === 'loading') return <p className="ab-note">{tr("pn.chats.ScheduledList.loading")}</p>
  const license = info?.license ?? FALLBACK_LICENSE
  const links = info?.links
  const legal = links ? ([[tr("pn.about.AboutSection.termsOfService"), links.terms], [tr("pn.about.AboutSection.privacyPolicy"), links.privacy], [tr("pn.about.AboutSection.refundPolicy"), links.refund], ['Support', links.support]] as const).filter(([, url]) => Boolean(url)) : []

  return (
    <div className="ab" data-testid="about">
      <p className="ab-headline"><strong>{info?.name ?? tr("pn.about.aciraAgentic")}</strong> {info ? `version ${info.version}` : ''}</p>
      {info?.engine && <p className="ab-note">{info.engine}</p>}
      {info?.build && (
        <p className="ab-note" data-testid="build-stamp">
          {[info.build.commit && `Build ${info.build.commit}`, info.build.chromeBuiltAt && tr("pn.about.AboutSection.browserUiBuilt", { chromeBuiltAt: buildTime(info.build.chromeBuiltAt) }), info.build.panelBuiltAt && tr("pn.about.AboutSection.agentUiBuilt", { panelBuiltAt: buildTime(info.build.panelBuiltAt) })].filter(Boolean).join(' · ')}
        </p>
      )}
      {info?.build?.mixed && (
        <p className="ab-note" data-tone="warn" data-testid="build-mixed">
          {trRich("pn.about.AboutSection.thisBuildIsMixedThe", { UI: info.build.mixed === 'browser' ? tr("pn.about.AboutSection.browserUiIsOlderThan") : tr("pn.about.AboutSection.agentUiIsOlderThan") })}</p>
      )}
      {state === 'none' && <p className="ab-note" role="status">{tr("pn.about.AboutSection.theVersionCouldNotBe")}</p>}

      <section className="ab-block" aria-label={tr("pn.about.AboutSection.licence")}>
        <h3 className="ab-h">{tr("pn.about.AboutSection.freeSoftware")}</h3>
        <p className="ab-text">
          {trRich("pn.about.AboutSection.aciraAgenticIsFreeSoftware", { strong: <strong>{license.name}</strong>, id: license.id })}</p>
        <div className="ab-row">
          {info?.files.license && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void openFile('license')}>{tr("pn.about.AboutSection.readTheLicence")}</button>}
          <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => openLink(license.url)}>{tr("pn.about.AboutSection.licenceOnGnuOrg")}</button>
        </div>
      </section>

      <section className="ab-block" aria-label={tr("pn.about.AboutSection.sourceCode")}>
        <h3 className="ab-h">{tr("pn.about.AboutSection.sourceCode")}</h3>
        {links?.source ? (
          <>
            <p className="ab-text">{tr("pn.about.AboutSection.theCompleteSourceCodeOf")}</p>
            <div className="ab-row"><button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => openLink(links.source!)}>{tr("pn.about.AboutSection.openTheSourceCode")}</button></div>
            <p className="ab-note ab-addr">{links.source}</p>
          </>
        ) : (
          <>
            {/* an installed build never tells the customer an address "has not been set": the release check fails the build instead (99 SETP-13) */}
            {!info?.packaged && <p className="ab-text" data-testid="source-placeholder">{SOURCE_PLACEHOLDER}</p>}
            <p className="ab-note">
              {trRich("pn.about.AboutSection.youAreStillEntitledTo", { below: links?.supportEmail ? <>{trRich("pn.about.AboutSection.askForItAtAnd", { strong: <strong>{links.supportEmail}</strong> })}</> : tr("pn.about.AboutSection.theWrittenOfferIsIn") })}</p>
          </>
        )}
        {info?.files.source && <div className="ab-row"><button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void openFile('source')}>{tr("pn.about.AboutSection.readTheSourceOffer")}</button></div>}
      </section>

      <section className="ab-block" aria-label={tr("pn.about.AboutSection.thirdPartyNotices")}>
        <h3 className="ab-h">{tr("pn.about.AboutSection.thirdPartyNotices")}</h3>
        <p className="ab-text">
          {trRich("pn.about.AboutSection.thisProgramIncludesCodeAdapted", { strong: <strong>{tr("pn.about.AboutSection.browseros")}</strong> })}</p>
        <div className="ab-row">{info?.files.notices && <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => void openFile('notices')}>{tr("pn.about.AboutSection.readTheThirdPartyNotices")}</button>}</div>
      </section>

      {(!info?.packaged || legal.length > 0 || Boolean(links?.supportEmail)) && (
      <section className="ab-block" aria-label={tr("pn.about.AboutSection.legalAndSupport")}>
        <h3 className="ab-h">{tr("pn.about.AboutSection.legalAndSupport")}</h3>
        {legal.length === 0 && !links?.supportEmail ? (
          <p className="ab-note" data-testid="legal-none">{tr("pn.about.AboutSection.theTermsPrivacyAndSupport")}</p>
        ) : (
          <ul className="ab-links">
            {legal.map(([label, url]) => <li key={label}><button type="button" className="ab-link" onClick={() => openLink(url!)}>{label}</button></li>)}
            {links?.supportEmail && <li><span className="ab-note">{tr("pn.about.AboutSection.writeTo")} </span><strong>{links.supportEmail}</strong></li>}
          </ul>
        )}
      </section>
      )}

      {problem && <p className="ab-problem" role="alert">{problem}</p>}
    </div>
  )
}
