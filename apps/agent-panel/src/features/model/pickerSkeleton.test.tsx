// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A4 row 15 (model list): while the models are being read the picker shows skeleton rows in the list's own row height, only after ~150 ms; the status line stays for screen readers; an error shows at once, never over bars.
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker } from './ModelPicker'

afterEach(() => { vi.useRealTimers() })
describe('model picker loading', () => {
  it('bars after the delay, aria-hidden, aria-busy on the wrapper; none on a fast load', () => {
    vi.useFakeTimers()
    const { container, rerender } = render(<ModelPicker label="Model" models={[]} value="" onChange={() => undefined} loading />)
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
    act(() => { vi.advanceTimersByTime(200) })
    expect(screen.getByTestId('list-skeleton')).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.getByRole('status')).toBeInTheDocument()
    rerender(<ModelPicker label="Model" models={[{ id: 'a', name: 'Alpha' }] as never} value="" onChange={() => undefined} />)
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
  })
  it('an error shows its words at once and no bars', () => {
    render(<ModelPicker label="Model" models={[]} value="" onChange={() => undefined} error="Could not read the models." />)
    expect(screen.getByText('Could not read the models.')).toBeInTheDocument()
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
  })
})
