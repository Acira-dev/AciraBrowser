// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 NTF-1 / CHTP-1: what the agent view says about OTHER chats while the person is somewhere else in it.
//  - a chat that ends (done, or didn't finish) while another chat is on screen leaves one quiet row in the banner at the top of the page: `"Compare two laptops" is done · Open`,
//    which goes by itself after 8 seconds (the chat stays in the Continue strip, the sidebar's Chats section and the toolbar menu) and when its chat is opened;
//  - the list of chats learns about a chat the moment its run starts (title from the first message, cleaned), so a "needs your OK" row can always open the right chat.
// A chat the person stopped themselves is not announced, and replaying history never is (a run is announced only when this view saw it live).
import { appStore, loadChats } from '../state/app'
import { isTerminal, runsStore, type RunView } from '../state/runs'
import { createStore } from '../state/store'
import { endedAs } from '../run/endState'

/** How long a "done" or "didn't finish" row stays (milliseconds). */
export const NOTICE_MS = 8000
/** The list is read again this long after a run starts or ends (one read for a burst of events). */
const RELOAD_MS = 300

export interface ChatNotice { id: string; chatId: string; /** RULED 25 Dec 2026 (R3): 'needs' = it stopped at a step that needs the person, 'limit' = it reached a limit: neither is "done" */ kind: 'done' | 'error' | 'needs' | 'limit'; at: number }
export const noticesStore = createStore<{ list: ChatNotice[] }>({ list: [] })

export const dismissNotice = (id: string): void => noticesStore.set(s => ({ list: s.list.filter(n => n.id !== id) }))
const timers = new Map<string, ReturnType<typeof setTimeout>>()
function add(notice: ChatNotice): void {
  noticesStore.set(s => ({ list: [...s.list.filter(n => n.chatId !== notice.chatId), notice].slice(-3) }))
  clearTimeout(timers.get(notice.id))
  timers.set(notice.id, setTimeout(() => { timers.delete(notice.id); dismissNotice(notice.id) }, NOTICE_MS))
}

/** The state of each run when this view last looked: a notice needs a run that was seen LIVE and is now over. */
const seen = new Map<string, RunView['state']>()
let reload: ReturnType<typeof setTimeout> | undefined
const reloadSoon = (): void => { clearTimeout(reload); reload = setTimeout(() => { void loadChats() }, RELOAD_MS) }

/** Looks at the runs once (the store changed). Exported for the tests. */
export function checkRuns(runs: Record<string, RunView> = runsStore.get().runs, current: string = appStore.get().chatId, known: ReadonlySet<string> = new Set(appStore.get().chats.map(c => c.id))): void {
  let learn = false
  for (const run of Object.values(runs)) {
    const before = seen.get(run.runId)
    seen.set(run.runId, run.state)
    if (before === undefined) { if (!isTerminal(run.state) && !known.has(run.chatId)) learn = true; continue } // first sight: never announced as news
    if (before === run.state) continue
    if (!isTerminal(before) && isTerminal(run.state)) {
      learn = true
      const ended = endedAs(run)
      if (run.chatId !== current && (ended || run.state === 'done' || run.state === 'error' || run.state === 'interrupted')) add({ id: run.runId, chatId: run.chatId, kind: ended === 'needs_you' ? 'needs' : ended === 'limit' ? 'limit' : run.state === 'done' ? 'done' : 'error' /* 'away' (review round, finding 11): it did not finish */, at: Date.now() })
    }
  }
  if (learn) reloadSoon()
}

/** Starts watching (once per view); returns the stop function. */
export function installChatNotices(): () => void {
  const offRuns = runsStore.subscribe(() => checkRuns())
  // opening a chat answers its notice
  const offApp = appStore.subscribe(() => { const id = appStore.get().chatId; const list = noticesStore.get().list; if (list.some(n => n.chatId === id)) noticesStore.set(s => ({ list: s.list.filter(n => n.chatId !== id) })) })
  checkRuns()
  return () => { offRuns(); offApp(); for (const t of timers.values()) clearTimeout(t); timers.clear(); clearTimeout(reload) }
}

export function resetNoticesForTests(): void {
  seen.clear(); for (const t of timers.values()) clearTimeout(t); timers.clear(); clearTimeout(reload)
  noticesStore.set(() => ({ list: [] }))
}
