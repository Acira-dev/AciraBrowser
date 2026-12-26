// SPDX-License-Identifier: AGPL-3.0-only
// R101 receipt: the words the read-back of a payment / send looks for, in the 13 languages the product ships (en, ar, de, es, fr, hi, it, ja, ko, pt, ru, tr, zh).
// Three lists, one rule (runtime/answer-inspector.ts): a payment is CONFIRMED only by a confirmation phrase in completed form and only when the same view holds no failure
// and no not-yet wording; a hard failure word makes it FAILED; everything else (unknown wording, unknown language) is "could not tell". Nothing here decides anything about
// what is allowed. The lists were written by the builder and are unreviewed by native speakers; a word that is missing can only ever give the neutral line.

const LB = String.raw`(?<![\p{L}\p{M}\p{N}])` // a word starts here (so "terror" is not "error")
/** after a confirmation phrase: the end of the line or a sentence mark, so "order placed on 2 Nov" and "thank you for your order history" are not confirmations */
const END = String.raw`(?=\s*(?:[.!,;:)"'”’。！，、；：）]|$))`

const build = (latin: readonly string[], free: readonly string[] = [], end = false): RegExp =>
  new RegExp([...latin.map((a) => `${LB}(?:${a})${end ? END : ''}`), ...free.map((a) => `(?:${a})${end ? END : ''}`)].join('|'), 'iu')

// ---- hard failure: the page says the step did not go through ---------------------------------------------------------------------------------------
export const HARD_FAIL = build(
  [
    String.raw`fail(?:ed|ure|s)\b`, String.raw`declin`, String.raw`reject`, String.raw`denied`, String.raw`could not`, String.raw`couldn['’]t`, String.raw`insufficient`, String.raw`try another`,
    String.raw`not (?:been )?(?:sent|processed|placed|completed|approved)`, String.raw`wasn['’]t (?:sent|processed|placed|completed)`, String.raw`didn['’]t go through`, String.raw`unsuccessful`,
    String.raw`başarısız`, String.raw`reddedil`, String.raw`yetersiz`, String.raw`işlenemedi`, String.raw`tamamlanamadı`,
    String.raw`recusad`, String.raw`falh`, String.raw`negad`, String.raw`insuficiente`, String.raw`não foi possível`, String.raw`não concluíd`,
    String.raw`отклонен`, String.raw`отклонён`, String.raw`не удалось`, String.raw`недостаточно`, String.raw`отказ`, String.raw`не прошл`,
    String.raw`विफल`, String.raw`असफल`, String.raw`अस्वीकृत`, String.raw`अपर्याप्त`, String.raw`नहीं हो सका`,
    String.raw`échec`, String.raw`échou`, String.raw`refus`, String.raw`rejet`, String.raw`insuffisant`, String.raw`n['’]a pas pu`,
    String.raw`fehlgeschlagen`, String.raw`abgelehnt`, String.raw`konnte nicht`, String.raw`nicht gesendet`, String.raw`nicht erfolgreich`, String.raw`unzureichend`,
    String.raw`falló`, String.raw`fallid`, String.raw`rechazad`, String.raw`denegad`, String.raw`no se pudo`,
    String.raw`fallit`, String.raw`rifiutat`, String.raw`non riuscit`, String.raw`non è stato possibile`,
    String.raw`فشل`, String.raw`مرفوض`, String.raw`رفض`, String.raw`لم يتم`, String.raw`تعذر`, String.raw`رصيد غير كاف`,
  ],
  [
    '失敗', '拒否', '残高不足', 'できませんでした', '실패', '거절', '거부', '잔액 부족', '처리할 수 없', '할 수 없', '失败', '被拒绝', '拒绝', '余额不足', '未能', '无法', '未成功', '支付失败',
  ],
)

// ---- not yet / cannot tell: the step may still be running, or the page shows a problem that is not a refusal -------------------------------------------
export const NOT_YET = build(
  [
    String.raw`pending`, String.raw`on hold`, String.raw`awaiting`, String.raw`not yet`, String.raw`authori[sz]ation required`, String.raw`3-?d secure`, String.raw`verification required`,
    String.raw`error`, String.raw`invalid`, String.raw`cannot`, String.raw`can['’]t`, String.raw`unable`, String.raw`try again`, String.raw`incomplete`, String.raw`expired`, String.raw`timed out`, String.raw`something went wrong`,
    String.raw`beklemede`, String.raw`hata`, String.raw`geçersiz`, String.raw`yeniden dene`,
    String.raw`pendente`, String.raw`em análise`, String.raw`erro`, String.raw`inválid`, String.raw`tente novamente`,
    String.raw`ожида`, String.raw`ошибк`, String.raw`недействител`, String.raw`повторите`,
    String.raw`लंबित`, String.raw`प्रतीक्षा`, String.raw`त्रुटि`, String.raw`अमान्य`,
    String.raw`en attente`, String.raw`erreur`, String.raw`invalide`, String.raw`impossible`, String.raw`réessayer`, String.raw`authentification requise`,
    String.raw`ausstehend`, String.raw`wartet`, String.raw`in prüfung`, String.raw`fehler`, String.raw`ungültig`, String.raw`erneut versuchen`,
    String.raw`pendiente`, String.raw`en espera`, String.raw`inválid`, String.raw`inténtalo`, String.raw`intenta de nuevo`,
    String.raw`in sospeso`, String.raw`in attesa`, String.raw`errore`, String.raw`non valid`, String.raw`riprova`,
    String.raw`قيد الانتظار`, String.raw`معلق`, String.raw`خطأ`, String.raw`غير صالح`, String.raw`حاول مرة أخرى`,
  ],
  ['保留', '承認待ち', '確認が必要', 'エラー', '無効', '보류', '대기 중', '오류', '유효하지', '待处理', '待處理', '等待', '待支付', '未支付', '未完成', '错误', '錯誤', '无效'],
)

// ---- a send that did not happen yet: a draft, an outbox, a schedule, a queue, a moderation step ---------------------------------------------------------
export const SEND_NOT_YET = build(
  [
    String.raw`drafts?\b`, String.raw`outbox`, String.raw`scheduled`, String.raw`queued`, String.raw`awaiting`, String.raw`pending`, String.raw`moderat`, String.raw`for approval`, String.raw`in review`, String.raw`will be sent`, String.raw`not (?:yet )?(?:been )?(?:sent|published)`,
    String.raw`brouillon`, String.raw`entwurf`, String.raw`borrador`, String.raw`bozza`, String.raw`rascunho`, String.raw`черновик`, String.raw`taslak`, String.raw`مسودة`, String.raw`ड्राफ्ट`,
  ],
  ['下書き', '초안', '草稿'],
)

// ---- confirmation phrases in completed form (each must end its line or sentence) ---------------------------------------------------------------------
const ORDER_ID = String.raw`(?:#\s*[A-Z0-9-]{3,24}\s*)?`
export const PAY_CONFIRMED = build(
  [
    String.raw`thank you for your (?:order|purchase|payment|booking)`, String.raw`thanks for your (?:order|purchase)`,
    String.raw`(?:your )?order\s*${ORDER_ID}(?:has been |was |is )?(?:placed|confirmed|completed?|received)`,
    String.raw`(?:we(?:['’]ve| have)) received your (?:order|payment)`,
    String.raw`your (?:order|payment|booking|purchase) (?:has been |was |is )?(?:placed|confirmed|completed?|received|successful|approved)`,
    String.raw`payment (?:was )?(?:successful|received|complete|completed|confirmed|approved)`, String.raw`booking confirmed`, String.raw`transaction (?:approved|complete|completed|successful)`, String.raw`purchase complete`,
    String.raw`merci pour votre (?:commande|achat)`, String.raw`(?:votre )?commande (?:a bien été |est )?(?:bien )?(?:confirmée|validée|enregistrée|passée|reçue)`, String.raw`paiement (?:réussi|accepté|confirmé|effectué)`, String.raw`nous avons bien reçu votre commande`,
    String.raw`vielen dank für ihre (?:bestellung|zahlung)`, String.raw`vielen dank für ihren einkauf`, String.raw`ihre bestellung (?:ist|wurde) (?:eingegangen|bestätigt|aufgegeben|abgeschlossen)`, String.raw`bestellung (?:bestätigt|aufgegeben|abgeschlossen|eingegangen)`, String.raw`zahlung (?:erfolgreich|eingegangen|bestätigt)`,
    String.raw`gracias por (?:su|tu) (?:pedido|compra|pago)`, String.raw`(?:hemos recibido|recibimos) (?:su|tu) pedido`, String.raw`pedido (?:confirmado|realizado|recibido)`, String.raw`pago (?:exitoso|realizado|confirmado|aprobado)`,
    String.raw`grazie per il tuo (?:ordine|acquisto)`, String.raw`abbiamo ricevuto il tuo ordine`, String.raw`ordine (?:confermato|completato|ricevuto|effettuato)`, String.raw`pagamento (?:riuscito|completato|confermato|approvato)`,
    String.raw`obrigad[oa] pel[ao] sua? (?:compra|encomenda|pedido)`, String.raw`pedido (?:confirmado|realizado|recebido)`, String.raw`pagamento (?:aprovado|confirmado|realizado|efetuado)`,
    String.raw`спасибо за (?:ваш )?заказ`, String.raw`(?:ваш )?заказ (?:оформлен|принят|подтвержд[её]н)`, String.raw`оплата прошла успешно`, String.raw`платеж (?:успешно )?(?:принят|выполнен)`,
    String.raw`siparişiniz (?:alındı|onaylandı|tamamlandı)`, String.raw`ödemeniz (?:başarıyla )?alındı`,
    String.raw`आपका ऑर्डर (?:दे दिया गया है|सफल|कन्फर्म हो गया है)`, String.raw`भुगतान सफल (?:रहा|हुआ)`,
    String.raw`تم استلام (?:طلبك|الطلب)`, String.raw`شكر[اً]? لطلبك`, String.raw`تم تأكيد (?:طلبك|الطلب)`, String.raw`تم الدفع بنجاح`,
  ],
  [
    'ご注文ありがとうございます', 'ご注文が(?:完了|確定)', '注文が(?:完了|確定)しました', 'お?支払いが完了', 'ご購入ありがとうございます', '주문이 (?:완료|접수)', '결제가 완료', '(?:주문|구매)해 주셔서 감사',
    '订单已(?:确认|提交|完成)', '感谢您的(?:订购|购买|订单)', '(?:支付|付款|下单)成功', '訂單已(?:確認|完成)', '感謝您的訂購',
  ],
  true,
)

export const SEND_CONFIRMED = build(
  [
    String.raw`message sent`, String.raw`your (?:message|email|reply) (?:has been|was) (?:sent|posted)`, String.raw`(?:email|mail|reply|invitation|message) (?:sent|delivered|posted)`, String.raw`sent successfully`, String.raw`successfully sent`, String.raw`posted successfully`,
    String.raw`message envoyé`, String.raw`nachricht gesendet`, String.raw`mensaje enviado`, String.raw`messaggio inviato`, String.raw`mensagem enviada`, String.raw`сообщение отправлено`, String.raw`mesajınız gönderildi`, String.raw`संदेश भेज दिया गया`, String.raw`تم إرسال(?: رسالتك)?`,
  ],
  ['送信しました', '送信されました', '메시지가 전송', '已发送', '发送成功', '發送成功'],
  true,
)
