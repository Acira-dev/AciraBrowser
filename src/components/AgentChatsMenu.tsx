import { Fragment, useState, type ReactNode, type SyntheticEvent } from 'react';
import { t } from '../i18n';
import { Ellipsis, MessageSquare, Plus, SquareStack, Square } from './AppIcons';
import { SubmenuBack, type BrowserMenuIcon } from './BrowserMenu';
import { AgentChatRowMenu } from './AgentChatRowMenu';
import { AgentTabLights } from './AgentTabLights';
import { AgentChatMark } from './AgentChatMark';
import { AgentForkMark } from './AgentForkMark';
import { forkLabel } from '../ui/forkLabel';
import { useAgentState } from '../features/newtab/AgentNewTabComposer';
import { ALL_CHATS, CHAT_DOORS_UI, chatWhen, chatsBridge, isUnread, listedChats, openChat, startNewChat, useChatsFeed, type ChatItem } from '../ui/agentChats';
import type { BrowserAction } from '../runtime/types';
import '../styles/agent-chats.css';

/** The browser popup sheet's own row helper (App.tsx `Popup`'s `row`): a 30 px `.menu-row` with a 16 px icon, the label and an optional key. */
type MenuRow = (label: string, Icon: BrowserMenuIcon, action: () => void, hint?: string, tip?: string) => ReactNode;

/** The state mark in a row's 16 px icon slot (round 101, S-25: no empty gutter): the agent's own lights for a live chat (loader = working, accent heartbeat = needs you), the agent's mark at rest (lights out for a chat that stopped) in every other row, so every title starts on one edge. */
const NeedsMark: BrowserMenuIcon = () => <i className="menu-icon agent-chat-mark" aria-hidden="true"><AgentTabLights state="needs"/></i>;
const RunningMark: BrowserMenuIcon = () => <i className="menu-icon agent-chat-mark" aria-hidden="true"><AgentTabLights state="working"/></i>;
const RestMark: BrowserMenuIcon = () => <i className="menu-icon agent-chat-mark" data-idle aria-hidden="true"><AgentChatMark kind="done"/></i>;
const OffMark: BrowserMenuIcon = () => <i className="menu-icon agent-chat-mark" data-idle aria-hidden="true"><AgentChatMark kind="stopped"/></i>;
const MARKS: Record<ChatItem['kind'], BrowserMenuIcon> = { needs: NeedsMark, running: RunningMark, done: RestMark, stopped: OffMark, error: OffMark, interrupted: OffMark };

/** The note at a row's end: a status word when the state is not plain Done (CHTP-5), else when the chat was last active; a live chat is said by its group. */
const wordOf = (item: ChatItem): string => item.kind === 'stopped' ? t('agent.chats.stopped') : item.kind === 'error' ? t('agent.chats.didntFinish') : item.kind === 'interrupted' ? t('agent.chats.interrupted') : item.kind === 'done' ? chatWhen(item.at) : '';

/** The Acira toolbar button's menu (audit 99 §26.3; right-click or long-press, a left click keeps its job; 'toolbar-context' node `agent-chats`, the same pattern as the
 *  presence menu): Needs you (with a count) · Running · the most recent chats, THE divider, All chats · New chat, and "Stop all tasks" only while a task runs. It is the one
 *  door every layout shares, so it never depends on the sidebar. Rows are the popup sheet's own (30 px, the 16 px icon slot, the label with its ellipsis). */
export function AgentChatsMenu({ row, close, dispatch }: { row: MenuRow; close: () => void; dispatch: (action: BrowserAction) => void }) {
  const feed = useChatsFeed(), { liveTotal } = useAgentState();
  const { needs, running, recent } = listedChats(feed.chats, CHAT_DOORS_UI.menuRecent);
  const stopAll = typeof chatsBridge()?.stopAll === 'function' && liveTotal > 0;
  const go = (chatId: string) => () => { close(); openChat(chatId); };
  // R101 W8: a row's own menu (right-click, the menu key, Shift+F10 or its "…"): the shared chat menu (ui/agentChatMenu.ts), in place of the list, with the back row on top as the bookmarks' folders do
  const [acting, setActing] = useState<string | null>(null);
  const actingChat = acting ? feed.chats.find(item => item.chatId === acting) : undefined;
  if (acting && actingChat) return <>
    <SubmenuBack title={actingChat.title} onBack={() => setActing(null)}/><hr className="acira-menu-sep"/>
    <AgentChatRowMenu chatId={acting} row={row} close={close}/>
  </>;
  const chat = (item: ChatItem) => {
    const word = wordOf(item), Mark = MARKS[item.kind];
    const act = (event: SyntheticEvent) => { event.preventDefault(); event.stopPropagation(); setActing(item.chatId); };
    return <button key={item.chatId} type="button" className="menu-row agent-chat-row" data-kind={item.kind} data-unread={isUnread(item) || undefined} title={word ? `${item.title} · ${word}` : item.title} aria-haspopup="menu" onClick={go(item.chatId)} onContextMenu={act} onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) act(event); }}><Mark size={16}/><span>{item.title}</span>{item.forkOf && <AgentForkMark label={forkLabel(feed.chats, item.forkOf)}/>}{isUnread(item) ? <i className="agent-chat-unread" aria-hidden="true"/> : word && <span className="agent-chat-note">{word}</span>}<span className="agent-chat-more" role="presentation" title={t('rewind.moreActions')} onClick={act}><Ellipsis size={14}/></span></button>;
  };
  const group = (key: string, label: string, list: ChatItem[], count?: number) => list.length === 0 ? null
    : <Fragment key={key}><div className="menu-heading agent-chats-heading" role="presentation"><span>{label}</span>{count !== undefined && <small className="agent-chats-count">{count}</small>}</div>{list.map(chat)}</Fragment>;
  const anyChats = needs.length + running.length + recent.length > 0;
  return <>
    {group('needs', t('agent.chats.needsYou'), needs, needs.length)}
    {group('running', t('agent.chats.running'), running)}
    {group('recent', t('agent.chats.recent'), recent)}
    {anyChats && <hr/>}
    {anyChats && row(t('agent.chats.allChats'), MessageSquare, () => { close(); openChat(ALL_CHATS); }) /* UX pass FA (U1-36): no list to open until a chat exists */}
    {row(t('agent.chats.newChat'), Plus, () => { close(); void startNewChat(dispatch); })}
    {stopAll && <><hr/>{row(t('agent.presence.stopAll'), liveTotal > 1 ? SquareStack : Square, () => { close(); void chatsBridge()?.stopAll?.(); }, 'Ctrl Shift .')}</>}
  </>;
}
