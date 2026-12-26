// SPDX-License-Identifier: AGPL-3.0-only
// For the tests: "What it may do" is one press away from the plan; this presses it.
import { fireEvent, screen, within } from '@testing-library/react'
export const openMay = (): void => { openChange(); const b = screen.queryByTestId('card-options-toggle'); if (b) fireEvent.click(b) }
/** 22 Dec 2026: the plan's first look is its steps, "Change it" and "Run"; this presses "Change it" (the plan that can be changed: "Add a step", the facts, "What it may do", "Not now"). */
export const openChange = (): void => { for (const b of screen.queryAllByTestId('card-change')) fireEvent.click(b) }
/** The Allow / Ask / Block of one row, by the name of its kind of action. */
export const choiceOf = (name: RegExp | string) => within(screen.getByRole('radiogroup', { name }))
