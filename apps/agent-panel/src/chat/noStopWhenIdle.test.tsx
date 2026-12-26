// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// LEFT2 item 1 (REAL2 A4: "New Tab chat signed out ... a Stop square in the composer"): a Stop control exists only while a run of THIS chat runs. With no run (signed out, idle, queued only)
// the composer's one button is Send (data-mode=send, disabled on an empty draft), there is no Stop button and no `ap-stop`; the stop glyph inside the Send key is the hidden half of the
// Send/Stop change (keys.css hides it in send mode), and the sign-in screen has no composer at all.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Composer } from './Composer'
import { composerStops } from './ChatView'

const props = { value: '', onChange: () => undefined, onSubmit: () => undefined, onStop: () => undefined, tabs: [], attached: [], onToggleTab: () => undefined, skills: [], onPickSkill: () => undefined, onClearTag: () => undefined, onClearSkill: () => undefined }
describe('no Stop without a run', () => {
  it('idle composer: Send only, no Stop button, in send mode', () => {
    const { container } = render(<Composer {...props} busy={false} />)
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(container.querySelector('.ap-stop')).toBeNull()
    const main = container.querySelector<HTMLButtonElement>('.au-send')!
    expect(main.dataset.mode).toBe('send')
    expect(main.disabled).toBe(true)
  })
  it('only a live run state stops the composer: none, finished, error and the plan card waiting do not', () => {
    for (const s of [undefined, 'done', 'error', 'stopped', 'awaiting_rules', 'idle']) expect(composerStops(s)).toBe(false)
    for (const s of ['planning', 'running', 'quarantined', 'awaiting_approval', 'user_control', 'stopping']) expect(composerStops(s)).toBe(true)
  })
  it('a run of the chat that is running shows Stop (the control the rule is about)', () => {
    render(<Composer {...props} busy />)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
  })
})
