// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /dsnb5.html?scene=credits&theme=dark&w=340): the credits meter at 352 of 400 with 48 held and the card that says so, in a real browser engine. Synthetic data only; never part of the production build.
import { createRoot } from 'react-dom/client'
import './allCss'
import { useEffect, useState } from 'react'
import { Composer } from '../chat/Composer'
import { tr } from '../ui/tr'
import { AccountChip } from '../features/account/AccountChip'
import { Tip } from '../tips/Tip'
import { AllowanceMeter } from '../features/account/AllowanceMeter'
import { TaskGateCards } from '../features/account/TaskGateCards'
import { setGateSnapshot } from '../features/account/gate'
import { initialSnapshot } from '../features/account/model'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
setIpcForTests({ available: true, invoke: (async () => ({ ok: true })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined } as unknown as IpcClient)
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', settingsLoaded: true }))
const held = q.get('held') !== '0'
const b = initialSnapshot()
const snapshot = { ...b, account: { ...b.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan: 'free', status: 'active' }, guardCredits: { limit: 400, used: held ? 352 : 400, held: held ? 48 : 0, left: 0, factor: 20, periodStart: Date.UTC(2026, 11, 1), periodEnd: Date.UTC(2027, 0, 1) }, fetchedAt: 1, reachable: true } as ReturnType<typeof initialSnapshot>
setGateSnapshot(snapshot, true)
// scene=titles: the real composer with a run going (its Stop is the button), and a legend that reads the title attributes live from the DOM: a headless browser cannot draw a native tooltip, so the words are listed as the browser would show them
function Titles() {
  const [stop, setStop] = useState('')
  useEffect(() => { setStop(document.querySelector<HTMLButtonElement>('.ap-send--stop')?.title ?? '') }, [])
  return (
    <div className="app ap-app" data-theme={q.get('theme') === 'dark' ? 'dark' : 'light'} data-surface="side" style={{ width: Number(q.get('w') ?? 380), padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <footer className="ap-dock"><Composer value="" onChange={() => undefined} busy onSubmit={() => undefined} onStop={() => undefined} tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} chatId="c1" /></footer>
      <dl style={{ margin: 0, font: '13px/20px var(--font-ui)', color: 'var(--text-1)' }}>
        <dt style={{ color: 'var(--text-3)' }}>Stop (title read from the button)</dt><dd style={{ margin: '0 0 8px' }}>{stop}</dd>
        <dt style={{ color: 'var(--text-3)' }}>Take over</dt><dd style={{ margin: '0 0 8px' }}>{tr('agent.tip.takeOver')}</dd>
        <dt style={{ color: 'var(--text-3)' }}>Go to chat</dt><dd style={{ margin: '0 0 8px' }}>{tr('agent.tip.goToChat')}</dd>
        <dt style={{ color: 'var(--text-3)' }}>Controlled by</dt><dd style={{ margin: 0 }}>{tr('agent.tip.controlled')}</dd>
      </dl>
    </div>
  )
}
// scene=tipstop / tipcredits: the first-use tips on the real controls (the dock's Stop, the account chip)
const TipScene = () => q.get('scene') === 'tipcredits'
  ? <div className="app ap-app" data-theme={q.get('theme') === 'dark' ? 'dark' : 'light'} data-surface="side" style={{ width: Number(q.get('w') ?? 380), height: 200 }}><header className="ap-header"><span style={{ flex: 1 }} /><AccountChip onSignIn={() => undefined} onSettings={() => undefined} /></header></div>
  : <div className="app ap-app" data-theme={q.get('theme') === 'dark' ? 'dark' : 'light'} data-surface="side" style={{ width: Number(q.get('w') ?? 380), height: 200, padding: 16, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}><footer className="ap-dock"><Tip id="stop" relevant task="r1" align="end">{tr('pn.tips.stop')}</Tip><Composer value="" onChange={() => undefined} busy onSubmit={() => undefined} onStop={() => undefined} tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} chatId="c1" /></footer></div>
createRoot(document.getElementById('root')!).render(q.get('scene') === 'titles' ? <Titles /> : q.get('scene')?.startsWith('tip') ? <TipScene /> : (
  <div className="app ap-app" data-theme={q.get('theme') === 'dark' ? 'dark' : 'light'} data-surface="side" style={{ width: Number(q.get('w') ?? 340), padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
    <AllowanceMeter snapshot={snapshot} timeZone="UTC" />
    <TaskGateCards chatId="c1" busy={false} />
  </div>
))
document.body.style.margin = '0'
// the real app sets the browser's tokens on the .app element itself (it exists only after the first render here)
requestAnimationFrame(() => applyAppearance(q.get('theme') === 'dark'))
