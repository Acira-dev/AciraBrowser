// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// D2: the saved-file card: what it says, Open / Show in folder, plain-words problems, one card per saved step outside the work-log fold.
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { FileCard, RunFiles, fileSize, openProblem } from './FileCard'
import { RunBlock } from './RunBlock'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'create_document', kind: 'file_write', profile: HOME, summary: 'Saved report.docx', delivery: 'done', ...over } })
const FILE = { name: 'Laptop report.docx', path: 'C:\\Users\\me\\Downloads\\Acira\\Laptop report.docx', format: 'docx' as const, bytes: 24_576, summary: '2 pages, 1 table', folder: 'Acira' }

let invoke: ReturnType<typeof vi.fn>
beforeEach(() => {
  resetRunsForTests()
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

describe('FileCard', () => {
  it('names the file, says what it holds and opens / reveals only the path it was given', async () => {
    render(<FileCard file={FILE} />)
    expect(screen.getByText('Laptop report.docx')).toBeTruthy()
    expect(screen.getByText(/Word document · 2 pages, 1 table · 24 KB · in Acira/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Laptop report.docx' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('files.open', { path: FILE.path }))
    fireEvent.click(screen.getByRole('button', { name: /Show Laptop report.docx in its folder/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('files.reveal', { path: FILE.path }))
  })

  it('says it plainly when the file moved or the click was not a click', async () => {
    invoke.mockRejectedValueOnce(new Error("Error invoking remote method 'acira-agent:files.open': Error: That file is no longer there."))
    render(<FileCard file={FILE} />)
    fireEvent.click(screen.getByRole('button', { name: /^Open/ }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('no longer there'))
    expect(openProblem('no_user_activation: Save files with a click')).toMatch(/Click the button/)
    expect(openProblem('Channel not allowed')).toMatch(/only open files it saved/)
    expect(openProblem('boom')).toMatch(/Open it from the folder/)
  })

  it('formats sizes', () => {
    expect([fileSize(10), fileSize(2048), fileSize(5 * 1024 * 1024)]).toEqual(['10 B', '2 KB', '5.0 MB'])
  })
})

describe('RunFiles', () => {
  it('draws one card per saved step, skips steps that did not go through, and sits outside the folded log', () => {
    ingestEvents([
      { ...b(1), type: 'run.state', state: 'running' },
      step(2, { file: FILE }),
      step(3, { summary: 'Tried again', file: { ...FILE, name: 'Never saved.docx' }, delivery: 'not_sent' }),
      step(4, { tool: 'create_spreadsheet', summary: 'Saved prices.xlsx', file: { name: 'prices.xlsx', path: 'C:\\x\\prices.xlsx', format: 'xlsx', bytes: 9000, summary: '1 sheet, 5 rows' } }),
      { ...b(5), type: 'run.state', state: 'done' },
    ])
    const run = runsStore.get().runs.r1!
    const { container } = render(<RunFiles run={run} />)
    expect([...container.querySelectorAll('[data-testid="file-card"]')].map(c => c.getAttribute('data-format'))).toEqual(['docx', 'xlsx'])
    expect(screen.queryByText('Never saved.docx')).toBeNull()
    const block = render(<RunBlock runId="r1" />)
    expect(block.container.querySelectorAll('.ap-files [data-testid="file-card"]').length).toBe(2)
    expect(block.container.querySelector('.ap-log')?.contains(block.container.querySelector('.ap-file'))).toBeFalsy()
  })

  it('renders nothing when no file was saved', () => {
    ingestEvents([{ ...b(1), type: 'run.state', state: 'running' }, step(2, { tool: 'navigate', kind: 'navigate', summary: 'Opened a page' })])
    const { container } = render(<RunFiles run={runsStore.get().runs.r1!} />)
    expect(container.innerHTML).toBe('')
  })
})
