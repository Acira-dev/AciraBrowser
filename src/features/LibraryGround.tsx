// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from 'react';
import type { BrowserSnapshot } from '../runtime/types';
import { PageGround } from './settings/look/PageGround';

/** REVIEW H30: one ground in one browser. Downloads, Bookmarks and Rewind lie on PageGround as History does (sx-on-ground: the library page paints nothing of its own behind the words).
 *  Beta 15: for everyone, whatever the agent's switch says (the look follows the browser, ui/AgentGroupColors.tsx). */
export function LibraryGround({ state, children }: { state: BrowserSnapshot; children: ReactNode }) {
  return <div className="sx-on-ground sx-on-ground--fill"><PageGround state={state} />{children}</div>;
}
