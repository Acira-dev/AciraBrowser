// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-REC (founder Y): the Sensitive tile stands where a sealed picture would be: the Recordings thumbnail, the replay box, a detail line, the approval card's history.
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Frame } from '../approvals/Frame'
import { SensitiveTile } from './SensitiveTile'

describe('SensitiveTile', () => {
  it('thumb: the lock over "Sensitive", the sentence as tooltip and accessible name, no picture', () => {
    render(<SensitiveTile kind="thumb" />)
    const tile = screen.getByRole('img', { name: 'Sensitive page. Unlock to watch.' })
    expect(tile).toHaveAttribute('title', 'Sensitive page. Unlock to watch.')
    expect(tile).toHaveTextContent('Sensitive')
    expect(tile.querySelector('svg')).not.toBeNull()
    expect(tile.querySelector('img')).toBeNull()
  })

  it('full: the title, the sentence, the site kind, and what the caller puts under it (the Unlock button)', () => {
    render(<SensitiveTile kind="full" label="bank site · After the action · 0:03"><button type="button">Unlock to watch</button></SensitiveTile>)
    expect(screen.getByTestId('sensitive-tile')).toHaveTextContent('Sensitive')
    expect(screen.getByText('Sensitive page. Unlock to watch.')).toBeInTheDocument()
    expect(screen.getByText('bank site · After the action · 0:03')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unlock to watch' })).toBeInTheDocument()
  })

  it('line: one sentence for the detail views and the evidence', () => {
    render(<SensitiveTile kind="line" />)
    expect(screen.getByTestId('sensitive-tile')).toHaveTextContent('Sensitive: unlock in Acira to view')
  })

  it('the approval card of a sensitive page: its sealed picture cannot be fetched once the question is answered, so it says Sensitive, not "could not be captured"', () => {
    render(<Frame runId="r1" seq={4} alt="Screenshot" note="sensitive" />)
    fireEvent.error(screen.getByRole('img', { name: 'Screenshot' }))
    expect(screen.getByTestId('frame-sensitive')).toHaveTextContent('Sensitive: unlock in Acira to view')
    expect(screen.queryByText(/could not be captured/)).toBeNull()
  })
})
