import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { DotMatrix } from './DotMatrix';
import { LIGHTS } from '../ui/agentLights';
import type { BrowserAction } from '../runtime/types';
import { useAgentState } from '../features/newtab/AgentNewTabComposer';
import { behaviourNow } from '../features/settings/behaviour';
import { chatNotices, questionToast, questionsToSay, useChatsFeed, type ChatsFeed } from '../ui/agentChats';

/** The chat page's own address: while the person is on it, the page itself says what other chats do (its banner), so no toast. */
const CHAT_PAGE = /^acira:\/\/chat(?:[/?#]|$)/;
/** Whether the agent itself shows its questions now: the chat page is the tab in front (the agent in full screen), or the side panel is open. The browser's notice of a
 *  question is not shown then (22 Dec 2026: "Pay ...? · Open" stood on screen under the same question in the agent); it comes back as before once the person leaves. */
export const agentShowsQuestions = (url: string, side: boolean): boolean => CHAT_PAGE.test(url) || side;
/** After the agent's view is left, a question is said only once it has stayed left this long: moving from full screen to the side panel (the tab in front changes a moment
 *  before the panel counts as open) says nothing. */
export const AWAY_SETTLE_MS = 600;
/** The same chat and the same news are said once within this long (a chat that waits again is a new question: it is always said, and its notice is one row that stays until it is answered). */
const REPEAT_MS = 30_000;

/** The question sign on the notice's plate: the browser's classic dot matrix saying "needs you", in the accent (22 Dec 2026, the co-founder's notes: the round sign is retired). It stands still. */
export const AgentAskSign = () => <DotMatrix preset="needsYou" tone="accent" size={Math.max(20, LIGHTS.size)} lights reducedMotion/>;

/** NTF-1 (audit 99): "something visible says when a background run needs you or finishes, while you are in another chat or on a website". This is the website half: a
 *  quiet toast, in the browser's own toast (so it is drawn in the right place over a website too): `"Compare two laptops" is done`, `... needs your OK`, `... didn't finish`.
 *  It watches the chats feed (the one the sidebar and the toolbar menu read) for a chat that went from live to ended, or that now needs the person.
 *  Not while the chat page or the side panel is in front (they carry the same news in their own banner), not for a chat the person stopped themselves, and never for
 *  what Settings > Acira > Behaviour turns off ("Tell me when a task needs me / finishes"). Nothing is drawn: it only raises toasts.
 *  17 Dec (founder): a chat that needs the person is the question toast (questionToast): one per question, with Open, and it stays until the question is answered (App.tsx useToasts).
 *  It is said whenever the person is away from the agent view while the chat waits (questionsToSay), also when the question came while they were on the chat page and they moved on. */
export function AgentChatNotices({ url, dispatch }: { url: string; dispatch: (action: BrowserAction) => unknown }) {
  const feed = useChatsFeed(), { side } = useAgentState();
  const before = useRef<ChatsFeed | null>(null), said = useRef(new Map<string, number>()), asked = useRef<ReadonlySet<string>>(new Set()), words = useRef(new Map<string, string>());
  const latest = useRef({ url, side, dispatch });
  latest.current = { url, side, dispatch };
  const away = useRef<number | null>(null), [settle, setSettle] = useState(0);
  useEffect(() => {
    const found = chatNotices(before.current, feed);
    before.current = feed.loaded ? feed : before.current;
    const now = latest.current, onAgent = agentShowsQuestions(now.url, now.side);
    // while the agent shows its questions the browser's notices of them are gone (App.tsx useToasts withdraws them) and count as unsaid, so leaving says them again
    if (onAgent) { away.current = null; asked.current = new Set(); words.current.clear(); }
    else if (away.current === null) away.current = Date.now();
    const settled = away.current !== null && Date.now() - away.current >= AWAY_SETTLE_MS;
    const questions = questionsToSay(feed, asked.current, onAgent || !settled || !behaviourNow('behaviour.notifyNeedsMe'));
    asked.current = questions.said;
    for (const chat of questions.say) now.dispatch(questionToast(chat));
    for (const chat of questions.say) words.current.set(chat.chatId, (chat.ask ?? '') + '|' + (chat.wait ?? ''));
    // 21 Dec: its card came on screen after the notice was said (or asks something else now): the same row says the card's words, in place
    if (!onAgent && behaviourNow('behaviour.notifyNeedsMe')) for (const chat of feed.chats) if (chat.kind === 'needs' && questions.said.has(chat.chatId) && !questions.say.includes(chat) && (chat.ask ?? '') + '|' + (chat.wait ?? '') !== (words.current.get(chat.chatId) ?? '|')) { words.current.set(chat.chatId, (chat.ask ?? '') + '|' + (chat.wait ?? '')); now.dispatch(questionToast(chat)); }
    for (const id of [...words.current.keys()]) if (!questions.said.has(id)) words.current.delete(id);
    if (!onAgent && !settled) { const wait = window.setTimeout(() => setSettle(n => n + 1), AWAY_SETTLE_MS - (Date.now() - (away.current ?? Date.now())) + 20); return () => window.clearTimeout(wait); }
    if (!found.length || onAgent) return;
    const stamp = Date.now();
    for (const notice of found) {
      if (notice.kind === 'needs' || !behaviourNow('behaviour.notifyFinished')) continue;
      const key = notice.chatId + ':' + notice.kind;
      if (stamp - (said.current.get(key) ?? 0) < REPEAT_MS) continue;
      said.current.set(key, stamp);
      const id = notice.kind === 'error' ? 'agent.chats.noticeError' : 'agent.chats.noticeDone';
      // 14.10: the glyph says what the news is: one that did not finish is an error (x); only a finished one keeps the check
      const tone = notice.kind === 'error' ? 'error' as const : undefined;
      now.dispatch({ type: 'toast', text: t(id, { title: notice.title }), i18n: { id, params: { title: notice.title } }, ...(tone ? { tone } : {}) });
    }
  }, [feed, url, side, settle]);
  return null;
}
