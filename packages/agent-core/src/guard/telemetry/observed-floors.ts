// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the device's floors (guard/floors.ts; a cut build has guard/cut/floors.cut.ts under the same path), each wrapped so the observer sees what the floor did to the answer. The wrapper hands back EXACTLY
// what the floor returned (the same object: method-table.ts accepts an answer only when the wrapper returns the very object it was given), so no verdict, question or timing changes. calls.ts imports these three.
import { floorCaseFor as caseFloor, floorEgressFor as egressFloor, floorStepFor as stepFloor } from '../floors'
import { observedFloor } from './observer'

export const floorStepFor: typeof stepFloor = (c, rec, answer, strictest) => observedFloor('step', answer, stepFloor(c, rec, answer, strictest))
export const floorCaseFor: typeof caseFloor = (c, features, answer) => observedFloor('case', answer, caseFloor(c, features, answer))
export const floorEgressFor: typeof egressFloor = (c, features, answer, strictest) => observedFloor('egress', answer, egressFloor(c, features, answer, strictest))
