// SPDX-License-Identifier: AGPL-3.0-only
// SENDTWICE1: which buttons count as "sends what was typed" for the rule that the same one is not pressed twice in one go.
import { describe, expect, it } from 'vitest'
import type { ActionFacts } from '../../src/contracts'
import { isSendPress } from '../../src/runtime/effect-limits'

const press = (name: string, role = 'button', kind = 'click'): boolean => isSendPress({ tool: 'act', kind, effect: 'write', tabId: 't1', url: 'https://forum.example/', target: { role, name } } as unknown as ActionFacts)

describe('buttons that send', () => {
  it.each([
    'Send', 'Send (Ctrl-Enter)', 'Reply', 'Comment', 'Post', 'Post reply', 'Publish', 'Submit', 'Envoyer', 'Répondre', 'Commenter', 'Publier', 'Enviar', 'Responder', 'Comentar', 'Publicar', 'Senden', 'Antworten', 'Kommentieren',
    'Veröffentlichen', 'Postar', 'Invia', 'Rispondi', 'Commenta', 'Pubblica', 'إرسال', 'رد', 'تعليق', 'نشر', '发送', '回复', '评论', '发布', '傳送', '回覆', '留言', '發佈', '送信', '返信', 'コメントする', '投稿する', '보내기', '답글', '댓글 등록', '게시',
    'Отправить', 'Ответить', 'Комментировать', 'Опубликовать', 'Gönder', 'Yanıtla', 'Yorum yap', 'Paylaş', 'भेजें', 'जवाब दें', 'टिप्पणी करें', 'पोस्ट करें',
  ])('%s', (name) => expect(press(name)).toBe(true))
  it('Enter on such a button too', () => expect(press('Send', 'button', 'press')).toBe(true))
})
describe('everything else is pressed as often as asked', () => {
  it.each(['Next', 'Show more', 'Add to cart', '+', 'Load more comments', 'Show comments', 'Post options', 'Sort comments', 'Delete comment', 'Edit reply', 'Search', '', 'Read the comment policy before you write here'])('%s', (name) => expect(press(name)).toBe(false))
  it('a box called Comment, and Enter in it', () => {
    expect(press('Comment', 'textbox')).toBe(false)
    expect(press('Comment', 'textbox', 'press')).toBe(false)
  })
})
