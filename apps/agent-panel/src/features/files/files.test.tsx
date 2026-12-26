// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Files (D2): shows the folder in use, chooses one through the shell's folder dialog, goes back to the default, and says plainly why not.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CANONICAL_SECTIONS } from '../../app/registry'
import { setIpcForTests } from '../../ipc/client'
import { feature, FilesSettings, folderProblem } from './index'

const DEFAULT = { path: 'C:\\Users\\me\\Downloads\\Acira', isDefault: true, overridden: false, defaultPath: 'C:\\Users\\me\\Downloads\\Acira' }
let invoke: ReturnType<typeof vi.fn>
const make = (impl: (name: string, payload?: any) => unknown) => {
  invoke = vi.fn(async (name: string, payload?: any) => impl(name, payload))
  setIpcForTests({ invoke: invoke as never })
}
beforeEach(() => make(name => (name === 'files.folder' ? DEFAULT : { canceled: true })))
afterEach(() => setIpcForTests(undefined))

describe('Settings > Files', () => {
  it('is a registered settings section, in the canonical list', () => {
    expect(feature.settings).toMatchObject({ id: 'files', title: 'Files' })
    expect(CANONICAL_SECTIONS.map(s => s.id)).toContain('files')
  })

  it('shows the default folder and offers Choose folder (Use the default is off while it is the default)', async () => {
    render(<FilesSettings />)
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe(DEFAULT.path))
    expect(screen.getByText(/the default: the Acira folder inside your Downloads/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /Use the default/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /Choose folder/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('Choose folder asks the shell (never sends a path) and shows what it stored; a closed dialog changes nothing', async () => {
    render(<FilesSettings />)
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe(DEFAULT.path))
    fireEvent.click(screen.getByRole('button', { name: /Choose folder/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('files.chooseFolder', {}))
    expect(screen.getByTestId('files-folder').textContent).toBe(DEFAULT.path) // canceled
    make(name => (name === 'files.folder' ? DEFAULT : { ok: true, path: 'D:\\Reports', isDefault: false, overridden: false, defaultPath: DEFAULT.path }))
    fireEvent.click(screen.getByRole('button', { name: /Choose folder/ }))
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe('D:\\Reports'))
    expect((screen.getByRole('button', { name: /Use the default/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('Use the default sends reset and shows the default again', async () => {
    make(name => (name === 'files.folder' ? { ...DEFAULT, path: 'D:\\Reports', isDefault: false } : { ok: true, ...DEFAULT }))
    render(<FilesSettings />)
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe('D:\\Reports'))
    fireEvent.click(screen.getByRole('button', { name: /Use the default/ }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('files.chooseFolder', { reset: true }))
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe(DEFAULT.path))
  })

  it('a folder fixed by the environment is shown and cannot be changed', async () => {
    make(() => ({ ...DEFAULT, path: 'E:\\Fixed', isDefault: false, overridden: true }))
    render(<FilesSettings />)
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe('E:\\Fixed'))
    expect((screen.getByRole('button', { name: /Choose folder/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /Use the default/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText(/set by your computer’s settings/).length).toBeGreaterThan(0)
  })

  it('says plainly why a choice failed', async () => {
    make(name => {
      if (name === 'files.folder') return DEFAULT
      throw new Error("Error invoking remote method 'acira-agent:files.chooseFolder': Error: Acira cannot write to that folder. Choose another one.")
    })
    render(<FilesSettings />)
    await waitFor(() => expect(screen.getByTestId('files-folder').textContent).toBe(DEFAULT.path))
    fireEvent.click(screen.getByRole('button', { name: /Choose folder/ }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Acira cannot write to that folder. Choose another one.'))
    expect(folderProblem('no_user_activation: Save files with a click')).toMatch(/Click the button/)
    expect(folderProblem('Channel not allowed')).toMatch(/cannot change the folder/)
    expect(folderProblem('boom')).toBe("Couldn’t change the folder.")
  })
})
