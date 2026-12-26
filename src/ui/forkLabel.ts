// SPDX-License-Identifier: AGPL-3.0-only
import { t } from '../i18n';

/** Round 101 (spec 105 4.3): what hovering the fork glyph of a chat row says: "Fork of {title}". The chat it was forked from may be deleted or not listed any more; then the row only says it is a forked chat. */
export const forkLabel = (chats: readonly { chatId: string; title: string }[], parentId: string): string => {
  const parent = chats.find(chat => chat.chatId === parentId);
  return parent ? t('agent.chats.forkOf', { title: parent.title }) : t('agent.chats.forkOfGone');
};
