// SPDX-License-Identifier: AGPL-3.0-only
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { t } from '../i18n';
import type { BrowserAction, BrowserSnapshot } from '../runtime/types';
import type { BrowserMenuIcon } from './BrowserMenu';
import { Clock3, Eye, MessageSquare, PenLine, Pin, Play, Plus, SlidersHorizontal, Square, Trash2 } from './AppIcons';
import { LineIcon } from './LineIcon';
import { MenuNameForm } from './MenuNameForm';
import { ALL_CHATS, chatDo, isLive, openChat, refreshChatsFeed, startNewChat, useChatsFeed, type ChatItem } from '../ui/agentChats';
import { chatMenuGroups, deleteQuestion, renamedTitle, SECTION_CHAT_GROUPS, type ChatAction, type ChatFacts, type ChatGlyph, type SectionChatItem } from '../ui/agentChatMenu';

/** The browser popup sheet's own row helper (App.tsx `Popup`'s `row`): a 30 px `.menu-row` with a 16 px icon, the label and an optional key. */
type MenuRow = (label: string, Icon: BrowserMenuIcon, action: () => void, hint?: string, tip?: string) => ReactNode;

const ForkIcon: BrowserMenuIcon = ({ size = 16 }) => <LineIcon name="fork" size={size}/>;
/** The shared menu's glyph names (ui/agentChatMenu.ts) as the browser's own icons: one meaning, one glyph, wherever a chat is listed. */
const CHAT_MENU_ICONS: Record<Exclude<ChatGlyph, 'archive' | 'activity' | 'export'> | SectionChatItem['glyph'], BrowserMenuIcon> = {
  message: MessageSquare, tab: Plus, pencil: PenLine, fork: ForkIcon, pin: Pin, stop: Square, play: Play, trash: Trash2,
  plus: Plus, list: MessageSquare, clock: Clock3, eyeOff: Eye, sliders: SlidersHorizontal,
};
/** Archive, Show what it did and Export are the agent view's own rows (`facts.panel`): the browser's doors never draw them. */
const iconOf = (glyph: ChatGlyph | SectionChatItem['glyph']): BrowserMenuIcon => (CHAT_MENU_ICONS as Record<string, BrowserMenuIcon | undefined>)[glyph] ?? MessageSquare;
const noop = () => undefined;
/** Settings > Acira > Schedules / Behaviour (the page that holds the chat rows). Loaded when asked: the Settings view brings the whole runtime client with it, which the menu itself does not need. */
const openSettingsAt = async (state: BrowserSnapshot, dispatch: (action: BrowserAction) => void, section: 'Schedules' | 'Behavior') => { (await import('../ui/settingsView')).openSettings(state, dispatch, { section }); };
const rule = (key: string) => <hr key={key} className="acira-menu-sep"/>;

/** What decides which rows this chat gets (ui/agentChatMenu.ts): live from its state, pinned from the person's mark, and whether a replay exists (asked of main once, only for a chat that could have one). */
export function useChatFacts(chat: ChatItem | undefined): ChatFacts {
  const live = !!chat && isLive(chat.kind), id = chat?.chatId, ended = !!chat && !live;
  const [recorded, setRecorded] = useState(false);
  useEffect(() => {
    setRecorded(false);
    if (!id || !ended) return;
    let current = true;
    void chatDo({ chatId: id, action: 'facts' }).then(answer => { if (current) setRecorded(answer.recorded === true); });
    return () => { current = false; };
  }, [id, ended]);
  return { live, pinned: chat?.pinned === true, recorded };
}

/** The ONE right-click menu of a chat (sidebar row, toolbar Chats menu row): Open, Open in new tab | Rename, Fork, Pin | Stop, Watch replay | Delete. Rename asks the person's name in place (or hands it to
 *  the row: `renameInRow`), Delete asks in one sentence what goes and that it cannot be undone. Each action is main's `chatDo`; the lists read again at once. */
export function AgentChatRowMenu({ chatId, row, close, renameInRow }: { chatId: string; row: MenuRow; close: () => void; renameInRow?: (chatId: string) => void }) {
  const feed = useChatsFeed();
  const chat = feed.chats.find(item => item.chatId === chatId);
  const facts = useChatFacts(chat);
  const [view, setView] = useState<'menu' | 'rename' | 'confirm'>('menu');
  // the popup's own read of the chats can be older than the sidebar's (a chat that just began is not in it yet): it reads again when it opens, and a chat still missing a moment later is gone
  const [waited, setWaited] = useState(false);
  useEffect(() => { refreshChatsFeed(); const timer = window.setTimeout(() => setWaited(true), 1500); return () => window.clearTimeout(timer); }, []);
  useEffect(() => { if (waited && !chat) close(); }, [waited, chat, close]);
  if (!chat) return null;
  const done = (action: () => void) => () => { action(); close(); };
  const act: Partial<Record<ChatAction, () => void>> = {
    open: done(() => openChat(chatId)),
    openTab: done(() => { void chatDo({ chatId, action: 'openTab' }); }),
    rename: () => { if (renameInRow) { renameInRow(chatId); close(); } else setView('rename'); },
    fork: done(() => { void chatDo({ chatId, action: 'fork' }); }),
    pin: done(() => { void chatDo({ chatId, action: 'pin', pinned: !facts.pinned }); }),
    stop: done(() => { void chatDo({ chatId, action: 'stop' }); }),
    replay: done(() => { void chatDo({ chatId, action: 'replay' }); }),
    delete: () => setView('confirm'),
  };
  if (view === 'rename') {
    return <div className="bm-edit bm-name-form"><MenuNameForm label={t('agent.chats.renameLabel')} initial={chat.title} action={t('bookmarkmenu.rename')} cancel={close}
      submit={name => { const title = renamedTitle(name); if (title && title !== chat.title) void chatDo({ chatId, action: 'rename', title }); close(); }}/></div>;
  }
  if (view === 'confirm') {
    return <form className="menu-form-fields agent-chat-confirm" role="alertdialog" aria-label={t('agent.chats.delete')} onSubmit={event => { event.preventDefault(); void chatDo({ chatId, action: 'delete' }); close(); }}>
      <p className="agent-chat-confirm-text">{t(deleteQuestion(facts.recorded === true))}</p>
      <div className="menu-form-actions"><button type="button" className="acira-button" onClick={() => setView('menu')}>{t('dialog.cancel')}</button><button type="submit" className="acira-button acira-button-primary" autoFocus>{t('agent.chats.deleteGo')}</button></div>
    </form>;
  }
  return <div role="menu" aria-label={chat.title}>{chatMenuGroups(facts).map((group, index) => <Fragment key={index}>{index > 0 && rule('r' + index)}{group.map(item => <Fragment key={item.action}>{row(t(item.label), iconOf(item.glyph), act[item.action] ?? noop, item.keys)}</Fragment>)}</Fragment>)}</div>;
}

/** The Chats section's own right-click menu (the sidebar's Chats header, expanded or in the Mini sidebar's popout): New chat, All chats, Scheduled | Hide chats from the sidebar, Chat settings. */
export function AgentChatsSectionMenu({ state, dispatch, row, close }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; row: MenuRow; close: () => void }) {
  const run = (action: () => void) => () => { action(); close(); };
  const act = {
    new: run(() => { void startNewChat(dispatch); }),
    all: run(() => openChat(ALL_CHATS)),
    scheduled: run(() => { void openSettingsAt(state, dispatch, 'Schedules'); }),
    hide: run(() => { void chatDo({ action: 'hideSection' }); }),
    settings: run(() => { void openSettingsAt(state, dispatch, 'Behavior'); }),
  };
  return <div role="menu" aria-label={t('agent.chats.section')}>{SECTION_CHAT_GROUPS.map((group, index) => <Fragment key={index}>{index > 0 && rule('r' + index)}{group.map(item => <Fragment key={item.action}>{row(t(item.label), iconOf(item.glyph), act[item.action])}</Fragment>)}</Fragment>)}</div>;
}
