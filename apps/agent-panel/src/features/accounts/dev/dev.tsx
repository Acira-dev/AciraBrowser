// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only gallery: the consent card in its states, the badge, and Settings > Account access, on a scripted IPC stub.
import type { Grant, GrantRequest, ProfileRef } from '@contracts'
import { createRoot } from 'react-dom/client'
import { setIpcForTests, type IpcClient } from '../../../ipc/client'
import '../../../ui/styles.css'
import { installDesignVariables } from '../../../ui/tokens'
import { AccountsSettings } from '../AccountsSettings'
import { AddAccountCard } from '../AddAccountCard'
import { ConsentCard } from '../ConsentCard'
import { NEW_ACCOUNT_PREFIX, type GrantList } from '../model'
import { ProfileBadge } from '../ProfileBadge'

installDesignVariables()

const home: ProfileRef = { profileId: 'p-a', label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com', color: '#4285f4' }
const work: ProfileRef = { profileId: 'p-b', label: 'B', name: 'Work', home: false, emailMasked: 'ran...@gmail.com', color: '#0f9d58' }
const request = (o: Partial<GrantRequest> = {}): GrantRequest => ({
  requestId: 'grq-1', runId: 'r1', target: work, sites: ['https://mail.google.com', 'https://accounts.google.com'], ops: ['read', 'interact', 'commit'], flows: [], inUserRequest: true, source: 'agent', ...o,
})
const grant = (o: Partial<Grant> = {}): Grant => ({
  id: 'g1', revision: 1, createdAt: Date.now() - 600_000, expiresAt: Date.now() + 3_000_000, scope: 'task', runId: 'r1', home, target: work, sites: ['https://mail.google.com'], ops: ['read', 'interact', 'commit'], flows: [{ from: 'p-b', to: 'p-a', sites: [] }], maxTabs: 3, createdVia: 'consent_card', digest: 'd', ...o,
})
const list: GrantList = {
  pending: [],
  profiles: [
    { profileId: 'p-a', name: 'Personal', email: 'test123@gmail.com', emailMasked: 'tes...@gmail.com', color: '#4285f4', isActive: true },
    { profileId: 'p-b', name: 'Work', email: 'randomdude@gmail.com', emailMasked: 'ran...@gmail.com', color: '#0f9d58', isActive: false },
  ],
  multiAccount: [{ profileId: 'p-a', profileName: 'Personal', origin: 'https://multi.localhost', accounts: ['ali...@multi.test', 'b...@multi.test'] }],
  grants: [
    { grant: grant({ id: 'g-active' }), state: 'active' },
    { grant: grant({ id: 'g-saved', scope: 'saved', runId: undefined, expiresAt: Date.now() + 20 * 3_600_000, sites: ['https://*.example.com'], ops: ['read', 'login_fill'], flows: [] }), state: 'active' },
    { grant: grant({ id: 'g-old', revokedAt: Date.now() - 1000 }), state: 'revoked' },
    { grant: grant({ id: 'g-exp', expiresAt: Date.now() - 1000 }), state: 'expired' },
  ],
}
const stub: IpcClient = {
  available: true,
  invoke: (async (name: string) => (name === 'grants.list' ? list : name === 'rules.list' ? { rules: [{ id: 'r-1', revision: 1, layer: 'user', scope: 'website', origin: 'https://mail.google.com', actionClass: 'send_message', decision: 'block', profileId: 'p-b', locked: false, source: 'user', createdAt: 1 }] } : { ok: true, decision: 'allowed' })) as IpcClient['invoke'],
  onChunk: () => () => undefined,
  onEvent: () => () => undefined,
  onShell: () => () => undefined,
}
setIpcForTests(stub)

function Gallery() {
  return (
    <div style={{ maxWidth: 440, margin: '0 auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <h3>Consent card (asked by the user’s own words)</h3>
      <ConsentCard request={request()} home={home} homeEmail="test123@gmail.com" targetEmail="randomdude@gmail.com" provider={{ kind: 'anthropic', model: 'Claude Sonnet' }} autoFocus={false} />
      <h3>Consent card (model-raised, not in the request)</h3>
      <ConsentCard request={request({ requestId: 'grq-2', inUserRequest: false, ops: ['read'] })} home={home} homeEmail="test123@gmail.com" targetEmail="randomdude@gmail.com" provider={{ kind: 'ollama', model: 'llama3' }} autoFocus={false} />
      <h3>Add-account card (the user named an account no profile holds)</h3>
      <AddAccountCard request={{ ...request({ requestId: 'grq-5' }), target: { profileId: NEW_ACCOUNT_PREFIX + 'x', label: '?', name: 'ran...@gmail.com', emailMasked: 'ran...@gmail.com', home: false }, source: 'proposal' }} offer={{ email: 'randomdude@gmail.com', suggestedName: 'Randomdude', candidates: [{ profileId: 'p-w', name: 'Work' }] }} home={home} autoFocus={false} />
      <AddAccountCard request={{ ...request({ requestId: 'grq-6' }), target: { profileId: NEW_ACCOUNT_PREFIX + 'y', label: '?', name: 'ran...@gmail.com', emailMasked: 'ran...@gmail.com', home: false } }} offer={{ email: 'randomdude@gmail.com', suggestedName: 'Randomdude', candidates: [] }} state="sign_in" />
      <h3>Answered records</h3>
      <ConsentCard request={request({ requestId: 'grq-3' })} status="allowed" />
      <ConsentCard request={request({ requestId: 'grq-4' })} status="denied" />
      <h3>Badge</h3>
      <div className="ap-row">
        <ProfileBadge profile={home} />
        <ProfileBadge profile={work} />
        <ProfileBadge profile={home} size="md" />
        <ProfileBadge profile={work} size="md" />
      </div>
      <h3>Settings &gt; Account access</h3>
      <AccountsSettings />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Gallery />)
