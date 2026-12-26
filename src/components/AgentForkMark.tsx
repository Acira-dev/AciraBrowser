// SPDX-License-Identifier: AGPL-3.0-only
import { LineIcon } from './LineIcon';
import '../styles/agent-presence.css';

/** Round 101 (spec 105 4.3): the 12 px fork glyph. On the tab of a forked chat it sits right after the title (6 px gap, 64 % ink, before the close button); in the chat lists it sits before the end note, and hovering it
 *  says whose fork the chat is. It is an `aria-hidden` mark: the row's own name carries the meaning for a screen reader through `label`. */
export function AgentForkMark({ className = '', label }: { className?: string; label?: string }) {
  return <span className={`agent-fork-mark ${className}`.trim()} title={label} aria-hidden="true"><LineIcon name="fork" size={12} /></span>;
}
