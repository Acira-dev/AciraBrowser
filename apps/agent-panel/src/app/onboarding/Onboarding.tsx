// SPDX-License-Identifier: AGPL-3.0-only
// The panel's first run is ONE step: connect a model. The browser's own first run already welcomed the person, asked which
// way they connect an AI and offered to bring their data, so the panel never shows a second welcome or a second import step
// (live demo, 17 Nov: "users must never set up twice"). With a model already connected the chat shows straight away; a task
// sent from the New Tab meanwhile runs as soon as a model is connected (ChatView, CH-1).
import { ConnectPanel } from '../../features/model/connectHost'
import type { StarterTask } from '../registry'

export function Onboarding(_props: { chatId: string; onStart: (t: StarterTask) => void }) {
  return <ConnectPanel start="entry" layout="fill" />
}
