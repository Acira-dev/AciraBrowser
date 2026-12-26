// SPDX-License-Identifier: AGPL-3.0-only
import type { BrowserSnapshot, TabSession } from '../../runtime/types';
import { PageGround } from '../settings/look/PageGround';

/* The ground of Acira's chat page (acira://chat; the trusted agent view lies over the page area with a transparent background, desktop/agent/panel.cjs, and draws the conversation).
 * FULLCHAT-GLASS (the founder on try 33, 23 Dec: the side chat was glass, the full chat a solid sheet): the full chat lies on the browser's one ground, PageGround, as Settings, History and the
 * New Tab do: one ground for every page of ours, whatever it paints (the person's gradient, theme picture, profile picture or colour, soft; the plain ground for Matte, Glossy, a private
 * window and less transparency). Nothing of its own, nothing interactive; it never holds chat content. The hand-off layer (boxGlide.ts) lives in the PAGE PANE, so this ground replacing
 * the New Tab while it animates does not touch it. */
export function AgentChatGround({ state, tab }: { state: BrowserSnapshot; tab: TabSession }) {
  return <div className="agent-chat-ground sx-on-ground sx-on-ground--fill" aria-hidden="true">
    <PageGround state={state} profileId={tab.browserProfileId || state.activeBrowserProfileId} />
  </div>;
}
