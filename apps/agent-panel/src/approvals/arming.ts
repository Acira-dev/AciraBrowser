// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react'

/** A key that answers is inert this long after its card came: a stray Enter meant for the message box, or the second half of a double press on the question before it, answers nothing. */
export const ARM_MS = 300

/** True once `asked` (the question, and which keys it shows) has stood for ARM_MS. Another question, or other keys in the same place, start it again. The one arming of every card. */
export function useArmed(asked: string): boolean {
  const [armed, setArmed] = useState<string>()
  useEffect(() => {
    const t = setTimeout(() => setArmed(asked), ARM_MS)
    return () => clearTimeout(t)
  }, [asked])
  return armed === asked
}
