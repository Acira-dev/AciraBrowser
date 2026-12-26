// SPDX-License-Identifier: AGPL-3.0-only
// A feature component that throws must never blank the whole panel (it holds the Stop button and any pending approval).
// Round 101 (UI-11, founder P0 21 Nov): the failed state is laid out like everything else (the pane's 20px text edge, never 0; centred like the empty chat where it fills a pane, inline
// in a card or a row), says it in the person's language (catalog ids pc.failed.*, 13 languages) with the browser's quiet button, and the log carries enough to find the cause:
// the error's name and message, its first three frames and the component stack's first three.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { t, type MessageId } from '@browser/i18n'

interface Props {
  children: ReactNode
  /** What failed, for the log and `data-failed` ("This chat"). */
  label?: string
  /** The words for a whole part that has its own message ("chat", "replay", "activity", "reason", "gallery"); anything else says "This part couldn’t be shown." */
  message?: 'chat' | 'replay' | 'activity' | 'reason' | 'gallery'
  /** It fills a whole pane (the chat, the replay, Activity): placed like the empty state, on the pane's text edge. Without it the note is one line inside a card or a row. */
  fill?: boolean
  /** RULED 14 Dec 2026 (founder: the chat was blank while the task worked): when this value changes, a part that failed is tried again (a later event of the run may carry what it can draw). */
  watch?: unknown
}
interface State { failed: boolean }

/** The first `n` non-empty lines of a stack after `skip` lines ("Error: message" is the first line of an Error's stack). */
export function topFrames(stack: string | undefined, n = 3, skip = 0): string {
  return (stack ?? '').split('\n').slice(skip).map(l => l.trim()).filter(Boolean).slice(0, n).join(' | ')
}

/** What the boundary logs: greppable first words, then the label, the error as "Name: message", "stack: " its top three frames and "components: " the top three components. */
export function failureReport(label: string | undefined, error: unknown, componentStack?: string | null): string[] {
  const e = error as { name?: unknown; message?: unknown; stack?: unknown } | null | undefined
  const name = typeof e?.name === 'string' && e.name ? e.name : 'Error'
  const message = typeof e?.message === 'string' ? e.message : String(error)
  return ['panel component failed', label ?? '', `${name}: ${message}`, `stack: ${topFrames(typeof e?.stack === 'string' ? e.stack : undefined, 3, 1)}`, `components: ${topFrames(componentStack ?? undefined, 3)}`]
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.failed && prev.watch !== this.props.watch) this.setState({ failed: false })
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(...failureReport(this.props.label, error, info.componentStack))
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    const { label, message, fill } = this.props
    const text = t(`pc.failed.${message ?? 'part'}` as MessageId)
    const retry = <button type="button" className="ap-btn acira-button acira-button-quiet ap-failed__retry" onClick={() => this.setState({ failed: false })}>{t('pc.failed.retry' as MessageId)}</button>
    if (fill) return <div className="ap-failed ap-failed--fill" role="note" data-failed={label}><p className="ap-failed__text">{text}</p>{retry}</div>
    return <p className="ap-muted ap-failed" role="note" data-failed={label}><span className="ap-failed__text">{text}</span>{retry}</p>
  }
}
