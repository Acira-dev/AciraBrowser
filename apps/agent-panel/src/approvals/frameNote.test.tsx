// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// AP-4: after a saved card / password fill the approval picture either has the filled fields covered (and says so) or is not shown at all (and says why).
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Frame } from './Frame'

describe('Frame note (AP-4)', () => {
  it('a covered picture says the saved card / password is covered', () => {
    render(<Frame runId="r1" seq={3} alt="Screenshot" note="masked" />)
    expect(screen.getByTestId('frame-masked').textContent).toMatch(/covered/)
    expect(screen.getByAltText('Screenshot')).toBeTruthy()
  })

  it('no picture because a vault fill is on screen says so, instead of the generic line', () => {
    render(<Frame runId="r1" seq={undefined} alt="Screenshot" note="withheld" />)
    expect(screen.getByTestId('frame-withheld').textContent).toMatch(/saved card or password/)
    expect(screen.queryByText(/No picture for this step/)).toBeNull()
  })

  it('U2-04: an ordinary missing picture says nothing (no filler), only a failed capture says so, and the way to the page stays', () => {
    const { container, unmount } = render(<Frame runId="r1" seq={undefined} alt="Screenshot" />)
    expect(container.textContent).toBe('')
    unmount()
    const withLink = render(<Frame runId="r1" seq={undefined} alt="Screenshot" onShowPage={() => undefined} />)
    expect(withLink.container.textContent).toBe('Show the page')
    expect(screen.queryByText(/No picture for this step/)).toBeNull()
    withLink.unmount()
    render(<Frame runId="r1" seq={2} alt="Screenshot" />)
    expect(screen.queryByTestId('frame-masked')).toBeNull()
    expect(screen.queryByTestId('frame-withheld')).toBeNull()
  })
})
