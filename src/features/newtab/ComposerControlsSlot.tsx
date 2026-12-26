// SPDX-License-Identifier: AGPL-3.0-only
// The New Tab box's controls (model, posture, attachments, usage ring) are the agent's own interface code: a file of its own, loaded with the agent's messages when the switch is on (settings/agentUi.ts).
// While the agent is off nothing of it is in the page; this stand-in is what the New Tab page draws, and it draws nothing until the file is there (the agent is not "on" for any screen before then).
import type { ComponentProps } from 'react';
import { agentModule } from '../settings/agentUiState';
import type { ComposerControls as Controls } from './ComposerControls';

export type { AttachableTab, ComposerControlsHandle } from './ComposerControls';
export function ComposerControls(props: ComponentProps<typeof Controls>) {
  const module = agentModule('composer');
  return module ? <module.ComposerControls {...props} /> : null;
}
