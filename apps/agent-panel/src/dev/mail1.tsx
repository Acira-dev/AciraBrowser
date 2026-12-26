// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /mail1.html?theme=dark&long=1): the account chip's menu with the person's own full address (MAIL1), a normal and a very long one. Synthetic data only (example.com).
import { createRoot } from 'react-dom/client'
import './allCss'
import { useEffect } from 'react'
import { AccountChip } from '../features/account/AccountChip'
import { setGateSnapshot } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
const email = q.get('long') === '1' ? 'a.very.long.address.for.a.person.with.a.long.name@a-subdomain.example.com' : 'jordan.avery@example.com'
const b = initialSnapshot()
setGateSnapshot({ ...b, account: { ...b.account, signedIn: true, userId: 'u1', email, emailMasked: 'j***@example.com', name: 'Jordan Avery', plan: 'free', status: 'active' } }, true)
function Page() {
  useEffect(() => { setTimeout(() => document.querySelector<HTMLButtonElement>('[data-testid="account-chip"]')?.click(), 50) }, [])
  return <div style={{ width: 340, padding: 12, display: 'flex', justifyContent: 'flex-end' }}><AccountChip onSignIn={() => undefined} onSettings={() => undefined} /></div>
}
createRoot(document.getElementById('root')!).render(<Page />)
