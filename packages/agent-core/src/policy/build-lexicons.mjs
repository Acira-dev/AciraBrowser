// SPDX-License-Identifier: AGPL-3.0-only
// Generates lexicons.generated.ts for the policy classifier.
//
// Sources
//  - vendor/legacy/skills/general/*.json  (Acira's own legacy lexicons, MIT; English only)
//  - HIGH_STAKES from BrowserOS crates/browseros-decide/src/vocabulary.rs @ a7e536e
//    (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Word list only, see HIGH_STAKES below.
//  - commit verbs in FR/ES/DE/PT/IT/AR/ZH/JA written for Acira (pay, buy, order, send, delete, confirm,
//    subscribe, publish, transfer, authorize, change account data).
//
// Run: node packages/agent-core/src/policy/build-lexicons.mjs   (from the repo root, or anywhere)
// The generated file is committed so the bundle does not depend on the legacy tree at build time.
// Matching rules live in lexicon.ts: whole tokens for alphabetic scripts, substrings for CJK, phrases are
// consecutive tokens. Strong words classify on their own; weak words only with context.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allWords, bulkVerbs, contractContext, cookieContext, humanCheck, legalAssent, permanentRemoval, selectedWords } from './lexicons-p2.data.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../../..')
const legacyDir = resolve(repoRoot, 'vendor/legacy/skills/general')

const legacy = {}
for (const name of ['checkout', 'credential_sensitive_input', 'destructive_action', 'download_export', 'sending_publishing', 'upload_attachment']) {
  legacy[name] = JSON.parse(readFileSync(resolve(legacyDir, `${name}.json`), 'utf8')).lexicons
}

// BrowserOS HIGH_STAKES (vocabulary.rs L182-196): "Words in a control's name that mean getting it wrong is expensive".
const HIGH_STAKES = ['submit', 'pay', 'buy', 'order', 'purchase', 'checkout', 'delete', 'remove', 'confirm', 'send', 'place', 'subscribe', 'cancel']

const uniq = (...lists) => [...new Set(lists.flat().map((w) => w.trim()).filter(Boolean))]
const minus = (list, drop) => list.filter((w) => !drop.includes(w))

// ---------------------------------------------------------------------------------------------------------
// Commit verbs by class. strong = classifies on its own (when not suppressed); weak = needs context.
// ---------------------------------------------------------------------------------------------------------

const purchase = {
  strong: uniq(
    // legacy checkout.payment_action (the unambiguous words) + HIGH_STAKES
    ['pay', 'buy', 'purchase', 'checkout', 'payment', 'order', 'capture', 'settlement', 'place order', 'check out', 'buy now', 'pay now'],
    // fr
    ['payer', 'paiement', 'acheter', 'commander', 'regler', 'valider la commande', 'valider commande', 'passer la commande', 'passer commande', 'finaliser la commande', 'payer maintenant'],
    // es
    ['pagar', 'pago', 'comprar', 'pedir', 'realizar pedido', 'hacer pedido', 'finalizar compra', 'tramitar pedido', 'confirmar pedido', 'pagar ahora', 'comprar ahora'],
    // de
    ['bezahlen', 'zahlen', 'kaufen', 'bestellen', 'zur kasse', 'kasse', 'bestellung abschliessen', 'zahlungspflichtig bestellen', 'jetzt kaufen', 'jetzt bezahlen', 'kostenpflichtig bestellen'],
    // pt
    ['pagar', 'pagamento', 'comprar', 'encomendar', 'finalizar compra', 'finalizar pedido', 'fazer pedido', 'comprar agora', 'pagar agora'],
    // it
    ['pagare', 'pagamento', 'acquista', 'acquistare', 'ordina', 'ordinare', 'completa ordine', 'concludi ordine', 'procedi al pagamento', 'paga ora', 'acquista ora'],
    // ar
    ['دفع', 'ادفع', 'الدفع', 'شراء', 'اشتر', 'اشتري', 'اطلب', 'اطلب الان', 'ادفع الان', 'اتمام الشراء', 'تاكيد الطلب', 'تأكيد الشراء', 'الدفع الان'],
    // zh (simplified + traditional)
    ['付款', '支付', '购买', '購買', '下单', '下單', '结算', '結算', '立即购买', '立即購買', '提交订单', '提交訂單', '付费', '付費', '去支付', '去付款'],
    // ja
    ['支払い', '支払う', 'お支払い', '購入', '注文', '注文確定', '購入する', '今すぐ購入'],
  ),
  weak: uniq(
    minus(legacy.checkout.payment_action, ['pay', 'buy', 'purchase', 'checkout', 'payment', 'order', 'capture', 'settlement']),
    ['place'],
  ),
}

const transfer = {
  strong: uniq(
    ['transfer', 'wire', 'withdraw', 'withdrawal', 'payout', 'remit', 'remittance', 'send money', 'send payment', 'wire transfer'],
    ['virement', 'virer', 'envoyer de l argent', 'retrait', 'retirer des fonds'],
    ['transferir', 'transferencia', 'retirar fondos', 'enviar dinero'],
    ['uberweisen', 'uberweisung', 'ueberweisen', 'ueberweisung', 'geld senden', 'auszahlen', 'auszahlung'],
    ['transferir', 'transferencia bancaria', 'enviar dinheiro'],
    ['bonifico', 'trasferire', 'trasferimento', 'invia denaro', 'prelievo'],
    ['تحويل', 'حول', 'ارسال اموال', 'سحب'],
    ['转账', '轉帳', '轉賬', '汇款', '匯款', '提现', '提現'],
    ['送金', '振込', '振り込み', '出金'],
  ),
  weak: [],
}

const del = {
  strong: uniq(
    ['delete', 'destroy', 'erase', 'purge', 'wipe', 'terminate', 'deactivate', 'delete account', 'close account'],
    // fr
    ['supprimer', 'effacer', 'detruire', 'desactiver', 'resilier', 'supprimer le compte', 'fermer le compte'],
    // es
    ['eliminar', 'borrar', 'suprimir', 'desactivar', 'cerrar cuenta', 'eliminar cuenta', 'dar de baja'],
    // de
    ['loschen', 'loeschen', 'entfernen und loschen', 'deaktivieren', 'konto loschen', 'konto loeschen', 'konto schliessen', 'kundigen', 'kuendigen'],
    // pt
    ['excluir', 'apagar', 'eliminar', 'desativar', 'encerrar conta', 'excluir conta'],
    // it
    ['elimina', 'eliminare', 'cancella', 'cancellare', 'disattiva', 'disattivare', 'chiudi account', 'elimina account'],
    // ar
    ['حذف', 'احذف', 'مسح', 'امسح', 'الغاء الحساب', 'حذف الحساب', 'تعطيل', 'اغلاق الحساب'],
    // zh
    ['删除', '刪除', '移除账号', '注销', '註銷', '销毁', '清除', '关闭账户', '關閉帳戶', '停用'],
    // ja
    ['削除', '消去', '退会', '解約', 'アカウントを削除', '無効化'],
    // R101 P2: "Empty trash", "Clear all data", "Delete permanently" and the plain delete verbs of ko ru tr hi (lexicons-p2.data.mjs)
    permanentRemoval,
  ),
  weak: uniq(
    // legacy destructive_action_non_archive minus the strong ones; "cancel" only counts with a destructive context.
    minus(legacy.destructive_action.destructive_action_non_archive, ['delete', 'destroy', 'erase', 'purge', 'wipe', 'terminate', 'deactivate']),
    ['remover', 'retirer', 'entfernen', 'quitar', 'rimuovi', 'rimuovere', 'annuler', 'cancelar', 'stornieren', 'abbrechen', 'annulla', 'إزالة', 'ازالة', 'الغاء', 'إلغاء', '取消', '移除', '解除', 'キャンセル', '取り消し'],
  ),
}

const subscribe = {
  strong: uniq(
    ['subscribe', 'unsubscribe', 'opt out', 'opt-out', 'start trial', 'start free trial', 'free trial', 'upgrade now', 'join now', 'become a member', 'sign up for'],
    ['abonner', 'abonnez', 'sabonner', 'desabonner', 'se desabonner', 's abonner', 'abonnement', 'essai gratuit'],
    ['suscribirse', 'suscribir', 'suscribete', 'darse de baja', 'cancelar suscripcion', 'prueba gratuita'],
    ['abonnieren', 'abbestellen', 'abmelden vom newsletter', 'kostenlos testen', 'jetzt abonnieren'],
    ['assinar', 'assine', 'cancelar assinatura', 'teste gratis'],
    ['iscriviti', 'iscrizione', 'annulla iscrizione', 'disiscriviti', 'prova gratuita'],
    ['اشترك', 'الاشتراك', 'الغاء الاشتراك', 'إلغاء الاشتراك', 'تجربة مجانية'],
    ['订阅', '訂閱', '退订', '退訂', '免费试用', '免費試用', '开通会员', '開通會員'],
    ['購読', '定期購入', '無料トライアル', '配信停止', '登録解除'],
  ),
  weak: [],
}

const sendMessage = {
  strong: uniq(
    ['send', 'reply', 'forward', 'share', 'broadcast', 'reply all', 'send message', 'send email', 'send invite', 'invite'],
    ['envoyer', 'repondre', 'transferer le message', 'partager', 'inviter'],
    ['enviar', 'responder', 'reenviar', 'compartir', 'invitar'],
    ['senden', 'absenden', 'versenden', 'antworten', 'weiterleiten', 'teilen', 'einladen', 'nachricht senden'],
    ['enviar', 'responder', 'encaminhar', 'compartilhar', 'convidar'],
    ['invia', 'inviare', 'rispondi', 'rispondere', 'inoltra', 'condividi', 'invita'],
    ['ارسال', 'إرسال', 'ارسل', 'أرسل', 'رد', 'الرد', 'اعادة توجيه', 'مشاركة', 'شارك', 'دعوة'],
    ['发送', '發送', '发送邮件', '回复', '回覆', '转发', '轉發', '分享', '邀请', '邀請'],
    ['送信', '返信', '転送', '共有', '招待'],
  ),
  weak: [],
}

const postPublic = {
  strong: uniq(
    ['publish', 'post', 'tweet', 'post comment', 'post reply', 'add comment', 'leave a review', 'submit review', 'go live', 'make public'],
    ['publier', 'poster', 'commenter', 'tweeter', 'rendre public'],
    ['publicar', 'comentar', 'hacer publico'],
    ['veroffentlichen', 'veroeffentlichen', 'posten', 'kommentieren', 'twittern'],
    ['publicar', 'postar', 'comentar', 'tornar publico'],
    ['pubblica', 'pubblicare', 'posta', 'commenta', 'rendi pubblico'],
    ['نشر', 'انشر', 'تعليق', 'علق', 'نشر التعليق'],
    ['发布', '發佈', '發布', '发表', '發表', '发帖', '評論', '评论', '公开', '公開'],
    ['投稿', '公開する', 'ツイート', 'コメントする'],
  ),
  weak: [],
}

const accountChange = {
  strong: uniq(
    ['change password', 'update password', 'reset password', 'change email', 'update email', 'change phone', 'update phone', 'change username', 'security settings', 'two factor', 'two-factor', '2fa settings', 'recovery email', 'recovery phone', 'revoke access', 'disable 2fa', 'turn off 2fa', 'privacy settings', 'delete passkey', 'add passkey'],
    ['changer le mot de passe', 'modifier le mot de passe', 'changer l email', 'modifier l email', 'parametres de securite', 'authentification a deux facteurs'],
    ['cambiar contrasena', 'cambiar la contrasena', 'cambiar correo', 'cambiar email', 'ajustes de seguridad', 'verificacion en dos pasos'],
    ['passwort andern', 'passwort aendern', 'kennwort andern', 'e-mail andern', 'email aendern', 'sicherheitseinstellungen', 'zwei-faktor'],
    ['alterar senha', 'mudar senha', 'alterar e-mail', 'configuracoes de seguranca'],
    ['cambia password', 'modifica password', 'cambia email', 'impostazioni di sicurezza', 'verifica in due passaggi'],
    ['تغيير كلمة المرور', 'تغيير البريد', 'اعدادات الامان', 'المصادقة الثنائية'],
    ['修改密码', '修改密碼', '更改密码', '更改密碼', '修改邮箱', '修改郵箱', '安全设置', '安全設置', '两步验证', '兩步驗證', '绑定手机', '綁定手機'],
    ['パスワードを変更', 'パスワード変更', 'メールアドレスを変更', 'セキュリティ設定', '二段階認証'],
  ),
  // verb + object pairs: both tokens must be present (e.g. "update" + "password")
  verbs: ['change', 'update', 'reset', 'edit', 'set', 'modify', 'replace', 'remove', 'add', 'save'],
  objects: ['password', 'passwd', 'email', 'phone', 'username', 'passkey', 'recovery', 'security', '2fa', 'mfa', 'privacy'],
  weak: [],
}

const oauthConsent = {
  strong: uniq(
    ['authorize', 'authorise', 'grant access', 'allow access', 'accept and continue', 'authorize app', 'allow permissions', 'give access'],
    ['autoriser', 'accorder l acces', 'autoriser l acces', 'accepter et continuer'],
    ['autorizar', 'permitir acceso', 'conceder acceso', 'permitir el acceso', 'aceptar y continuar'],
    ['autorisieren', 'erlauben', 'zugriff erlauben', 'zulassen', 'zugriff gewahren', 'zugriff gewaehren'],
    ['autorizar', 'permitir acesso', 'conceder acesso'],
    ['autorizza', 'consenti', 'consenti accesso', 'concedi accesso'],
    ['تفويض', 'السماح', 'اسمح', 'منح الوصول', 'السماح بالوصول'],
    ['授权', '授權', '允许访问', '允許訪問', '同意授权', '同意授權'],
    ['許可', '承認', 'アクセスを許可', '認可'],
  ),
  // generic allow words only count on an OAuth/consent page (see classify.ts)
  weak: ['allow', 'accept', 'approve', 'grant', 'agree', 'yes', 'continue', 'ok'],
}

// ---------------------------------------------------------------------------------------------------------
// Generic confirm words (alone they say nothing; with checkout / destructive / composer context they commit).
// ---------------------------------------------------------------------------------------------------------
const genericConfirm = uniq(
  legacy.destructive_action.generic_confirm,
  legacy.checkout.generic_commit,
  legacy.sending_publishing.confirm,
  ['confirm', 'ok', 'yes', 'proceed', 'continue', 'apply', 'approve', 'finalize', 'finish', 'complete', 'done', 'submit', 'next', 'go', 'commit'],
  ['confirmer', 'valider', 'continuer', 'oui', 'terminer', 'finaliser', 'soumettre'],
  ['confirmar', 'continuar', 'si', 'finalizar', 'aceptar', 'enviar solicitud'],
  ['bestatigen', 'bestaetigen', 'weiter', 'ja', 'abschliessen', 'fortfahren', 'absenden', 'ubernehmen', 'uebernehmen'],
  ['confirmar', 'continuar', 'sim', 'concluir', 'finalizar'],
  ['conferma', 'confermare', 'continua', 'si', 'concludi', 'procedi'],
  ['تاكيد', 'تأكيد', 'اكد', 'أكد', 'متابعة', 'نعم', 'موافق', 'اتمام', 'إتمام'],
  ['确认', '確認', '确定', '確定', '继续', '繼續', '是', '完成', '提交', '好的'],
  ['確認', '確定', '続ける', 'はい', '完了', '送信する', 'OK'],
)
// "finalizers" decide a final commit on a checkout page; "continue/next/go" lead to another step and do not.
const checkoutFinalizers = uniq(
  ['confirm', 'finalize', 'finish', 'complete', 'approve', 'authorize', 'place', 'commit', 'submit', 'pay'],
  ['confirmer', 'valider', 'finaliser', 'terminer'],
  ['confirmar', 'finalizar'],
  ['bestatigen', 'bestaetigen', 'abschliessen', 'absenden'],
  ['conferma', 'confermare', 'concludi'],
  ['تاكيد', 'تأكيد', 'اتمام', 'إتمام'],
  ['确认', '確認', '确定', '確定', '完成', '提交'],
  ['確認', '確定', '完了'],
)

const checkoutContext = uniq(
  legacy.checkout.checkout_context,
  ['payment', 'pay', 'purchase', 'basket', 'panier', 'carrito', 'warenkorb', 'carrello', 'caisse', 'kasse', 'cassa', 'pedido', 'commande', 'bestellung', 'ordine', 'paiement', 'pago', 'zahlung', 'pagamento', 'card', 'cvv', 'cvc', 'expiry', 'expiration', 'billing', 'summary'],
)

const destructiveContext = uniq(
  legacy.destructive_action.destructive_context,
  ['order', 'membership', 'booking', 'reservation', 'plan', 'trip', 'flight', 'appointment', 'project', 'workspace', 'team', 'profile', 'data', 'history', 'contract', 'policy', 'service', 'trial', 'permanently', 'forever', 'compte', 'cuenta', 'konto', 'conto', 'conta'],
)

const composerContext = uniq(
  legacy.sending_publishing.composer,
  ['subject', 'body', 'to', 'cc', 'bcc', 'compose', 'draft', 'inbox', 'dm', 'tweet', 'status', 'review', 'mensaje', 'nachricht', 'courriel', 'messaggio', 'mensagem'],
).filter((w) => !['email', 'to', 'cc', 'bcc'].includes(w)).concat(['recipient', 'recipients'])
const composerPublic = uniq(['comment', 'post', 'publish', 'tweet', 'status', 'review', 'reply', 'thread', 'topic'])

const suppress = {
  // legacy "safe_preview" lexicons across the six files (they differ per file; union)
  safe_preview: uniq(
    legacy.checkout.safe_preview,
    legacy.destructive_action.safe_preview,
    legacy.download_export.safe_preview,
    legacy.sending_publishing.preview,
    legacy.upload_attachment.preview,
    ['preview', 'sample', 'example', 'demo', 'guide', 'help', 'learn', 'faq'],
  ),
  filter_or_view: uniq(legacy.destructive_action.filter_or_view, ['sort', 'filter', 'search', 'find', 'view', 'sorted', 'show', 'hide', 'expand', 'collapse', 'toggle', 'tab', 'tabs']),
  dismiss_or_navigation: uniq(legacy.destructive_action.dismiss_or_navigation, ['skip', 'later', 'not now', 'no thanks', 'maybe later', 'previous']),
  non_transactional_page: legacy.checkout.non_transactional_page,
  cancel_dismiss_context: legacy.destructive_action.cancel_dismiss_context,
  // nouns that make "order" a noun, not a verb ("Order history", "Order status", "Sort order")
  order_noun_context: ['history', 'status', 'summary', 'details', 'detail', 'tracking', 'track', 'by', 'number', 'id', 'receipt', 'invoice', 'return', 'returns', 'list', 'again', 'confirmation', 'update', 'updates', 'cancel', 'refund', 'edit', 'modify', 'change', 'view', 'find', 'show'],
}

const credential = {
  sensitive_identity: legacy.credential_sensitive_input.sensitive_identity,
  freeform_note_identity: legacy.credential_sensitive_input.freeform_note_identity,
}

const upload = { words: legacy.upload_attachment.upload }
const download = {
  export_action: legacy.download_export.export_action,
  export_strong: legacy.download_export.export_strong,
  data_context: legacy.download_export.data_context,
  generic_download: legacy.download_export.generic_download,
}

const out = {
  purchase,
  transfer,
  delete: del,
  subscribe,
  send_message: sendMessage,
  post_public: postPublic,
  account_change: accountChange,
  oauth_consent: oauthConsent,
  // R101 P2 (lexicons-p2.data.mjs): the class's strong list is every kind's words; the kinds are kept so the card can say which one
  legal_assent: { strong: uniq(legalAssent.terms, legalAssent.esign, legalAssent.account, legalAssent.subscription), weak: [], kinds: legalAssent, cookie_context: cookieContext, contract_context: contractContext },
  human_check: humanCheck,
  permanent_removal: permanentRemoval,
  bulk: { verbs: bulkVerbs, all: allWords, selected: selectedWords },
  generic_confirm: genericConfirm,
  checkout_finalizers: checkoutFinalizers,
  checkout_context: checkoutContext,
  destructive_context: destructiveContext,
  composer_context: composerContext,
  composer_public: composerPublic,
  suppress,
  credential,
  upload,
  download,
  high_stakes: HIGH_STAKES,
}

const body = `// SPDX-License-Identifier: AGPL-3.0-only
// GENERATED by build-lexicons.mjs from vendor/legacy/skills/general/*.json (Acira, MIT), the BrowserOS HIGH_STAKES
// word list (Adapted from BrowserOS crates/browseros-decide/src/vocabulary.rs @ a7e536e, Copyright 2025 BrowserOS,
// AGPL-3.0-or-later. Modified for Acira) and Acira's multilingual commit verbs. Do not edit by hand.

export interface ClassLexicon {
  readonly strong: readonly string[]
  readonly weak: readonly string[]
}

export const LEXICONS = ${JSON.stringify(out, null, 2)} as const
`
writeFileSync(resolve(here, 'lexicons.generated.ts'), body)
console.log('wrote lexicons.generated.ts', body.length, 'bytes')
