// SPDX-License-Identifier: AGPL-3.0-only
// RP-2: recording for replay is opt-in. Until the person has answered (settings key recordingEnabled is absent) nothing is recorded, and this card asks in plain words, above the composer:
// what is saved, where it stays, what is never saved. [Record runs] turns recording on (effective at once, so the run in front of them is recorded from here). [Not now] asks again once after
// a week; a second [Not now] is final (recording stays off, nothing is asked again) and Settings > Privacy & recording still works.
import { Key } from '@browser/features/agent-ui/Parts'
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { appStore, openSettings, showToast, useApp } from '../../state/app'
import { useBadgeCounts } from '../../state/runs'


import { tr } from '../../ui/tr'
import { useAiName } from '../model/aiIdentity'
export const RECORDING_ASK_AGAIN_MS = 7 * 24 * 60 * 60 * 1000

/** True when the card should be on screen: settings are loaded, the person has not decided, and a "Not now" is not still in force. */
export function recordingUndecided(settings: Record<string, unknown>, settingsLoaded: boolean, now: number = Date.now()): boolean {
  if (!settingsLoaded || typeof settings.recordingEnabled === 'boolean') return false
  const until = Number(settings.recordingPromptSnoozeUntil)
  return !(Number.isFinite(until) && until > now)
}

/** R101 final (QA P1 #5): the answer lives in the stored settings of this profile; every agent view (side panel, chat page, another window) keeps a COPY from when it loaded. A view that was open when the
 *  question was answered elsewhere still held "undecided" and asked again on the next task. Before the question stays on screen it reads the stored answer once (never blocks: the card is already shown, and it
 *  goes away when the store says it was answered or snoozed). Resolves true when it changed what this view knew. */
export async function refreshRecordingAnswer(): Promise<boolean> {
  const keys = ['recordingEnabled', 'recordingPromptSnoozeUntil', 'recordingPromptDeclines'] as const
  const wellFormed = (key: typeof keys[number], value: unknown): boolean => (key === 'recordingEnabled' ? typeof value === 'boolean' : typeof value === 'number' && Number.isFinite(value))
  const before = appStore.get().settings
  const found: Record<string, unknown> = {}
  await Promise.all(keys.map(async key => {
    try { const value = await ipc().invoke<unknown>('settings.get', { key }); if (wellFormed(key, value)) found[key] = value } catch { /* the stored answer could not be read: this view keeps what it has */ }
  }))
  // an answer the person gives in THIS view while the read is on its way wins over the older stored one
  const now = appStore.get().settings
  const apply = Object.fromEntries(Object.entries(found).filter(([key, value]) => now[key] === before[key] && value !== now[key]))
  if (Object.keys(apply).length === 0) return false
  appStore.set(s => ({ ...s, settings: { ...s.settings, ...apply } }))
  return true
}

// R101 final (QA P1 #5): the stored answer is the one truth, every view only a copy of it. A view that answers saves it and tells the others on a BroadcastChannel (the side panel, a chat page
// and the Settings page are different views of one origin, like the Behaviour rows in state/app.ts); each reads the stored answer again, so none keeps asking what another one was just told.
let answerChannel: BroadcastChannel | null | undefined
function answerLine(): BroadcastChannel | null {
  if (answerChannel !== undefined) return answerChannel
  try {
    answerChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('acira-recording-answer') : null
    ;(answerChannel as (BroadcastChannel & { unref?: () => void }) | null)?.unref?.()
  } catch { answerChannel = null }
  return answerChannel
}
/** This view just saved an answer: the other views of the profile read it again at once. */
export function announceRecordingAnswer(): void { try { answerLine()?.postMessage({ type: 'recording-answer' }) } catch { /* no channel: the other views read it when the question next comes up */ } }
/** Follow the answers other views give; returns the unsubscribe. */
export function followRecordingAnswers(): () => void {
  const line = answerLine()
  if (!line) return () => undefined
  const onMessage = (): void => { void refreshRecordingAnswer() }
  line.addEventListener('message', onMessage)
  return () => line.removeEventListener('message', onMessage)
}

async function save(key: string, value: unknown): Promise<void> {
  await ipc().invoke('settings.set', { key, value })
  appStore.set(s => ({ ...s, settings: { ...s.settings, [key]: value } }))
  announceRecordingAnswer()
}

export async function chooseRecording(on: boolean): Promise<boolean> {
  try {
    await save('recordingEnabled', on)
    return true
  } catch {
    showToast(tr("pn.replay.RecordingChoice.couldnTSaveThatChoice"))
    return false
  }
}

/**
 * [Not now]: the first one snoozes the question for a week, the second one ends it (recording off, never asked again). Returns what happened so the card can say it.
 */
export async function declineRecording(settings: Record<string, unknown>, now: number = Date.now()): Promise<'later' | 'never' | false> {
  const declines = Number(settings.recordingPromptDeclines) || 0
  try {
    if (declines >= 1) {
      await save('recordingPromptDeclines', declines + 1)
      await save('recordingEnabled', false)
      return 'never'
    }
    await save('recordingPromptDeclines', 1)
    await save('recordingPromptSnoozeUntil', now + RECORDING_ASK_AGAIN_MS)
    return 'later'
  } catch {
    showToast(tr("pn.replay.RecordingChoice.couldnTSaveThatChoice"))
    return false
  }
}

let confirmedAt = 0 // when the question was last read as still open (W-GLIDE e)
const CONFIRM_KEEP_MS = 30_000
/** Is the question up (or about to be)? The message box lies its own key flat while the card has keys. */
export function useRecordingAsking(noModel: boolean): boolean {
  const settings = useApp(s => s.settings)
  const loaded = useApp(s => s.settingsLoaded)
  const live = useBadgeCounts().running > 0
  return !noModel && !live && recordingUndecided(settings, loaded)
}
export function RecordingChoice({ noModel }: { noModel: boolean }) {
  const settings = useApp(s => s.settings)
  const ai = useAiName()
  const [busy, setBusy] = useState(false)
  // THR-8: one notice at a time. While a task runs the coach line has the floor; the question waits until nothing is running (and was already
  // answered in setup when recordingEnabled is set: recordingUndecided is then false).
  const asking = useRecordingAsking(noModel)
  // once per time the question comes up: is it really still open? (an answer given in another view of this profile, or in first-run setup, which this view's copy of the settings never saw.)
  // The card waits for that read: a card drawn first and taken back a moment later was "the question comes back" to the person. A stored answer that cannot be read lets the card stand.
  // R101 W-GLIDE (e): a card that was confirmed a moment ago (the chat it sat in was swapped for a new one: "New chat" mounts a new Dock) starts confirmed; the read still runs and takes it back if the answer changed. Without this the card came in a frame AFTER the empty chat and pushed the composer 58px down.
  const [confirmed, setConfirmed] = useState(() => asking && Date.now() - confirmedAt < CONFIRM_KEEP_MS)
  useEffect(() => {
    if (!asking) { confirmedAt = 0; setConfirmed(false); return }
    let live = true
    void refreshRecordingAnswer().finally(() => { confirmedAt = Date.now(); if (live) setConfirmed(true) })
    return () => { live = false }
  }, [asking])
  useEffect(() => followRecordingAnswers(), [])
  if (!asking) return null
  // DSNB3 09 (RULED 14 Dec 2026, the team; the browser line's real-app pass): right after sign-in the Dock is mounted fresh, the card waited for its read and came in a frame AFTER the empty chat, which then jumped up. The space is
  // reserved from the first paint: while the read is on its way the card is laid out but not seen or reachable (hidden, inert, out of the accessibility tree); it shows in place when the read says the question is still open,
  // and goes away (the one case that moves the layout) only when the answer turns out to have been given elsewhere.
  const hold = !confirmed
  const second = (Number(settings.recordingPromptDeclines) || 0) >= 1
  const pick = async (on: boolean) => {
    setBusy(true)
    const ok = await chooseRecording(on)
    setBusy(false)
    // 90 §1: no toast over the composer; the empty chat says it once, quietly (ChatView EmptyState)
  }
  const notNow = async () => {
    setBusy(true)
    const out = await declineRecording(settings)
    setBusy(false)
    if (out === 'later') showToast(tr("pn.replay.RecordingChoice.okAciraAsksOnceMore"))
    else if (out === 'never') showToast(tr("pn.replay.RecordingChoice.okTasksWonTBe"))
  }
  return (
    <section className="ap-recchoice au-ask" aria-label={hold ? undefined : tr("pn.replay.RecordingChoice.keepARecordForReplay")} data-testid={hold ? 'recording-choice-hold' : 'recording-choice'} aria-hidden={hold || undefined} inert={hold || undefined} style={hold ? { visibility: 'hidden' } : undefined}>
      <h3 className="au-ask__title">{ai ? tr("setup.ready.recordQuestionAi", { ai }) : tr("setup.ready.recordQuestion")}</h3>
      {/* R101 W-UX: one calm line (it was four): the rest (banking and health sites hidden, 14-day deletion) is one click away in More options */}
      <p className="ap-recchoice__note">{tr("pn.replay.RecordingChoice.itStaysOnThisComputer")} <button type="button" className="au-link" onClick={() => openSettings('privacy')}>{tr("pn.app.moreOptions")}</button></p>
      <div className="au-keys">
        <Key disabled={busy} aria-label={second ? tr("pn.replay.RecordingChoice.notNowAndDoNot") : tr("pn.replay.RecordingChoice.notNowAskMeAgain")} onClick={() => void notNow()}>{second ? tr('pn.replay.clarity.dontAskAgain') : tr("rating.notNow")}</Key>
        <Key kind="main" disabled={busy} onClick={() => void pick(true)}>{tr("setup.ready.recordTitle")}</Key>
      </div>
    </section>
  )
}
