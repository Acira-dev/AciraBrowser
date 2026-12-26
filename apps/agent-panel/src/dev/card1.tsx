// SPDX-License-Identifier: AGPL-3.0-only
// Dev-only harness (`npm run dev` -> /card1.html?theme=dark&back=1): the "can't be reached" card of a refused start, away and back (CARD1), in a real browser engine. Synthetic data only.
import { createRoot } from 'react-dom/client'
import './allCss'
import { ChatError } from '../chat/ChatError'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { appStore } from '../state/app'
import { setGuardAway } from '../state/guardLink'
import { applyAppearance } from '../ui/tokens'

const q = new URLSearchParams(location.search)
applyAppearance(q.get('theme') === 'dark')
const back = q.get('back') === '1'
setIpcForTests({ available: true, invoke: (async () => ({ away: !back })) as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', settingsLoaded: true }))
setGuardAway(!back)
createRoot(document.getElementById('root')!).render(<div style={{ width: 340, padding: 12 }}><ChatError error={new Error('guard_away_limit: Acira safety server can\'t be reached')} onRetry={() => undefined} /></div>)
