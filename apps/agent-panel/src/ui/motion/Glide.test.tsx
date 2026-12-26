// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Glide, travels } from './Glide'

afterEach(cleanup)
describe('Glide', () => {
  it('says how far each part has to travel; what did not move stands still, what is new comes in', () => {
    const got = travels(new Map([['a', 0], ['b', 44], ['c', 88]]), new Map([['a', 0], ['c', 44], ['b', 132], ['d', 176]]))
    expect([...got]).toEqual([['c', 44], ['b', -88], ['d', 'new']])
  })
  it('keeps the keyboard in the row that is drawn anew in another group', () => {
    const Two = ({ down }: { down: boolean }) => {
      const row = <li data-glide="r"><button type="button">Row</button></li>
      return <Glide watch={String(down)}><ul key="one">{down ? null : row}</ul><ul key="two">{down ? row : null}</ul></Glide>
    }
    const { rerender } = render(<Two down={false} />)
    screen.getByRole('button').focus()
    rerender(<Two down />)
    expect(screen.getByRole('button')).toHaveFocus()
  })
})
