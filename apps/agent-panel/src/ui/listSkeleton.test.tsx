// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB8 P14: a list that is still being read shows its shape (bars), says "Loading" to a screen reader, and has nothing to press.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ListSkeleton } from './ListSkeleton'

afterEach(cleanup)

describe('ListSkeleton', () => {
  it('is a busy status that reads "Loading", with one heading bar and a row per row', () => {
    const { container } = render(<ListSkeleton rows={4} />)
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status).toHaveTextContent(/loading/i)
    expect(container.querySelectorAll('.ap-skel__row')).toHaveLength(4)
    expect(container.querySelectorAll('.ap-skel__head .ap-skel__bar')).toHaveLength(1)
  })
  it('the bars are hidden from a screen reader and nothing in it can be focused', () => {
    const { container } = render(<ListSkeleton />)
    for (const row of container.querySelectorAll('.ap-skel__row, .ap-skel__head')) expect(row).toHaveAttribute('aria-hidden', 'true')
    expect(container.querySelectorAll('button, a, input, [tabindex]')).toHaveLength(0)
  })
})
