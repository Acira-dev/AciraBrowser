// SPDX-License-Identifier: AGPL-3.0-only
// R101 P3 (H5): is the document the agent is looking at a page that was loaded over plain http? The answer comes from the browser engine's own state for the committed document
// (Blink's `secureContextType` of the main frame: 'InsecureScheme' = http, not loopback; 'SecureLocalhost' / 'Secure' = fine), never from parsing the address text. The policy layer
// uses it as the fact `pageNotHttps` (fill floors for passwords and cards on an unencrypted page).
import type { PagePort } from './page-port'

export type SecureContextType = 'Secure' | 'SecureLocalhost' | 'InsecureScheme' | 'InsecureAncestor'

/** true = loaded over plain http (not loopback); false = secure or loopback; undefined = the engine could not say (the caller decides; it never guesses from the URL). */
export async function pageNotHttps(page: PagePort): Promise<boolean | undefined> {
  try {
    const { session } = await page.getSession()
    const tree = await session.Page.getFrameTree()
    const kind = tree?.frameTree?.frame?.secureContextType as SecureContextType | undefined
    if (kind === 'InsecureScheme' || kind === 'InsecureAncestor') return true
    if (kind === 'Secure' || kind === 'SecureLocalhost') return false
    return undefined
  } catch {
    return undefined
  }
}
