'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// 17 Dec 2026 (founder; the co-founder's open problem 3): a task that waits for the person while Acira is in front, but the chat is not on screen, says so in ONE notice inside the browser:
// the browser's own toast (src/ui/agentChats.ts questionToast), whose one button opens the question. Its command is `agent.chat.show`: main opens the chat through the one door to a chat
// (agent panel revealRun: its own tab, else the side panel it was asked in, else a new chat page). The notice stays until the question is answered, so a press in the page, which closes
// every other popup and toast host, leaves a toast host that holds one (main.cjs, the page's mouseDown).
const QUESTION_COMMAND='agent.chat.show';
/** A chat id, as the chrome's own door to a chat accepts it (main.cjs acira:agentic-show). */
const CHAT_ID=/^[A-Za-z0-9_-]{1,120}$/;
/** The chat a toast button's command opens, or null when it is not that command or names no valid chat. */
function questionChatId(command){
 return command&&typeof command==='object'&&command.type===QUESTION_COMMAND&&typeof command.chatId==='string'&&CHAT_ID.test(command.chatId)?command.chatId:null;
}
/** Is this overlay the toast host, holding at least one waiting question? */
function holdsQuestion(overlay){
 if(!overlay||typeof overlay!=='object'||overlay.kind!=='toast')return false;
 const rows=overlay.context&&Array.isArray(overlay.context.toasts)?overlay.context.toasts:[];
 return rows.some(row=>Boolean(row&&row.action&&questionChatId(row.action.command)));
}
module.exports={QUESTION_COMMAND,CHAT_ID,questionChatId,holdsQuestion};
