// SPDX-License-Identifier: AGPL-3.0-only
// R101 W8: the ONE definition of the right-click / "…" menu of a chat, and of the Chats section's own menu. Every place that lists chats draws these rows, in this order, with these
// words: the sidebar's Chats section, the Acira toolbar button's Chats menu (both in the browser's own interface), and the chat page's chats column, the side panel's Chats menu and
// "All chats" (all in the agent view, which reads this file through the `@browser` alias). Each place only maps a row's `action` to what it can do there and a `glyph` name to its icon
// set; the words, the order, which rows exist for which chat, and the delete sentence cannot drift apart. Pure: no React, no IPC.
import type { MessageId } from '../i18n';

/** What a chat row's menu can do. `activity`, `export` and `archive` need the agent view's own screens (the run's activity sheet, the evidence file, the All chats marks): they are drawn only where `facts.panel` says so. */
export type ChatAction = 'open' | 'openTab' | 'rename' | 'fork' | 'pin' | 'archive' | 'stop' | 'replay' | 'activity' | 'export' | 'delete';
/** The icon of each row, by name (the browser maps them to AppIcons, the agent view to its own line icons: one meaning, one glyph). */
export type ChatGlyph = 'message' | 'tab' | 'pencil' | 'fork' | 'pin' | 'archive' | 'stop' | 'play' | 'activity' | 'export' | 'trash';

/** What decides which rows a chat gets. `live`: a run of this chat works or waits for the person. `recorded`: a run of it saved a replay. `panel`: asked inside the agent view. */
export interface ChatFacts { live: boolean; pinned?: boolean; archived?: boolean; readOnly?: boolean; recorded?: boolean; panel?: boolean; /** it has a run whose activity and evidence can be shown */ ran?: boolean }

export interface ChatMenuItem {
  action: ChatAction;
  label: MessageId;
  glyph: ChatGlyph;
  /** The row's shortcut, shown at its end (only keys the lists really handle). */
  keys?: string;
}

/** The keys a focused chat row takes (the lists bind them; the menu shows them). The menu key and Shift+F10 open the menu itself. */
export const CHAT_ROW_KEYS = Object.freeze({ rename: 'F2' });
/** The sidebar's Chats section listens for this (a menu drawn in the popup renderer asks the sidebar of its window, ui/sidebarSections.ts requestSidebar): the row of that chat becomes its name field. */
export const RENAME_CHAT_EVENT = 'acira-rename-chat';

/** The rows, grouped: Open, Open in new tab | Rename, Fork, Pin, Archive | Stop, Watch replay, Show what it did, Export | Delete. A group with no rows for this chat is left out, and so is its divider. */
export function chatMenuGroups(facts: ChatFacts): ChatMenuItem[][] {
  const row = (item: ChatMenuItem, show = true): ChatMenuItem[] => (show ? [item] : []);
  const groups: ChatMenuItem[][] = [
    [
      { action: 'open', label: 'agent.chats.open', glyph: 'message' },
      { action: 'openTab', label: 'bookmarkmenu.openInNewTab', glyph: 'tab' },
    ],
    [
      { action: 'rename', label: 'bookmarkmenu.rename', glyph: 'pencil', keys: CHAT_ROW_KEYS.rename },
      ...row({ action: 'fork', label: 'agent.chats.fork', glyph: 'fork' }, !facts.readOnly),
      ...row({ action: 'pin', label: facts.pinned ? 'agent.chats.unpin' : 'agent.chats.pin', glyph: 'pin' }, !facts.live && !facts.readOnly),
      ...row({ action: 'archive', label: facts.archived ? 'agent.chats.unarchive' : 'agent.chats.archive', glyph: 'archive' }, !!facts.panel && !facts.live),
    ],
    [
      ...row({ action: 'stop', label: 'app.stop', glyph: 'stop' }, facts.live),
      ...row({ action: 'replay', label: 'agent.chats.replay', glyph: 'play' }, !facts.live && !!facts.recorded && !facts.readOnly),
      ...row({ action: 'activity', label: 'agent.chats.activity', glyph: 'activity' }, !!facts.panel && !facts.readOnly),
      ...row({ action: 'export', label: 'agent.chats.export', glyph: 'export' }, !!facts.panel && !facts.live && !!facts.ran),
    ],
    [
      ...(facts.live ? [] : [{ action: 'delete', label: 'agent.chats.delete', glyph: 'trash' } as ChatMenuItem]),
    ],
  ];
  return groups.filter(group => group.length > 0);
}

/** The one sentence the delete confirmation says: what goes, and that it cannot be undone (not where an Undo follows, `undo`: the agent view's own lists). It names the recording only when this chat has one. */
export const deleteQuestion = (recorded: boolean, undo = false): MessageId => (undo ? (recorded ? 'agent.chats.deleteAskRecordedUndo' : 'agent.chats.deleteAskUndo') : recorded ? 'agent.chats.deleteAskRecorded' : 'agent.chats.deleteAsk');

/** What a chat's title becomes when renamed (the core's own rule: one line, at most 120 characters); empty means "keep the old name". */
export const renamedTitle = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 120);

// ── the Chats section's own menu (right-click on its header; the same rows are the "…" of nothing else) ──
export type SectionChatAction = 'new' | 'all' | 'scheduled' | 'hide' | 'settings';
export interface SectionChatItem { action: SectionChatAction; label: MessageId; glyph: 'plus' | 'list' | 'clock' | 'eyeOff' | 'sliders' }

/** New chat, All chats, Scheduled | Hide chats from the sidebar, Chat settings. */
export const SECTION_CHAT_GROUPS: readonly (readonly SectionChatItem[])[] = Object.freeze([
  Object.freeze([
    { action: 'new', label: 'agent.chats.newChat', glyph: 'plus' } as SectionChatItem,
    { action: 'all', label: 'agent.chats.allChats', glyph: 'list' } as SectionChatItem,
    { action: 'scheduled', label: 'agent.chats.scheduled', glyph: 'clock' } as SectionChatItem,
  ]),
  Object.freeze([
    { action: 'hide', label: 'agent.chats.hideSection', glyph: 'eyeOff' } as SectionChatItem,
    { action: 'settings', label: 'agent.chats.settings', glyph: 'sliders' } as SectionChatItem,
  ]),
]);

/** A menu ref for a chat row (`node:chat.<id>`: main accepts word characters, dots and dashes in a menu ref, and a chat id is `chat_<letters and digits>` or a UUID). */
export const CHAT_REF = 'node:chat.';
export const chatRef = (chatId: string): string => CHAT_REF + chatId;
export const chatOfRef = (ref: string): string | null => (ref.startsWith(CHAT_REF) && /^[\w.-]{1,120}$/.test(ref.slice(CHAT_REF.length)) ? ref.slice(CHAT_REF.length) : null);
