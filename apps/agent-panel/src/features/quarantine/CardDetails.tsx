// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 QUA-3: "Details" on an escalated quarantine card, in words, opened on the card itself (the Allow / Deny row stays in view):
// what the button is, what was held, and why Acira asked. Rule ids and the measured facts are under "Technical". Every string is a React
// text node built from enums, numbers and the template text main already rendered; nothing here is page or model text.
import { TextButton } from '../../../../../src/features/agent-ui/Parts'
import type { ApprovalRequest } from '@contracts'
import { useState } from 'react'
import { Unfold } from '../../ui/Unfold'
import { stripInvisible } from '../../ui/safeText'
import { describeEffects, heldLines } from './HeldEffects'
import { QuarantineDetails, useCaseDetails } from './QuarantineDetails'
import { qn, triggerWords, whatWords, whyAskedText } from './model'
import { useTr } from '../../ui/tr'
import './quarantine.css'

export function CardDetails({ approval }: { approval: ApprovalRequest }) {
  useTr()
  const { view } = useCaseDetails(approval.caseId ?? '', !!approval.caseId)
  const [tech, setTech] = useState(false)
  const name = typeof approval.values.label === 'string' ? stripInvisible(approval.values.label).slice(0, 60) : typeof approval.values.name === 'string' ? stripInvisible(approval.values.name).slice(0, 60) : ''
  const effects = approval.trial?.heldEffects ?? []
  const held = effects.length > 0 ? describeEffects(effects) : heldLines(approval).lines
  const checked = view?.triggers.length ? triggerWords(view) : whatWords([])
  return (
    <section className="ap-q__words" data-testid="q-card-details" aria-label={qn('details')}>
      <h4 className="ap-q__words-title">{approval.trial ? qn('c.button') : qn('d.checked')}</h4>
      <p>{name ? `“${name}”` : qn('c.unknown')}. {approval.trial ? qn('c.trial') : qn('c.plain')}</p>
      {approval.trial && (
        <>
          <h4 className="ap-q__words-title">{qn('c.held')}</h4>
          {held.length > 0 ? <ul>{held.slice(0, 6).map((l, i) => <li key={i}>{l}</li>)}</ul> : <p>{qn('c.nothing')}</p>}
        </>
      )}
      <h4 className="ap-q__words-title">{qn('c.whyHead')}</h4>
      <p>{view === undefined ? '…' : (whyAskedText(view) ?? qn('why.fallback'))}{view && view.triggers.length > 0 ? ` ${qn('c.noticed', { what: checked })}` : ''}</p>
      {view && (
        <>
          <TextButton aria-expanded={tech} onClick={() => setTech(t => !t)}>{qn('c.tech')}</TextButton>
          <Unfold open={tech}><QuarantineDetails view={view} /></Unfold>
        </>
      )}
    </section>
  )
}
