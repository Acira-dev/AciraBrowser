// SPDX-License-Identifier: AGPL-3.0-only
// R101 CLASSIFY2: money leaving, binding commitments and code / data actions with an outside effect that read as plain clicks ("Donate", "Book now", "Renew", "Place bid",
// "Pay invoice", "Cash out", "Sell", "Merge pull request", "Disconnect bank account" ...). Decided by KIND, from the control's OWN label plus (for the ambiguous words) context
// that can only RAISE: a money page / an amount near the control / a posting form. Never a host or vendor name.
//   pay      -> purchase       money leaves or a binding booking / renewal / bid is made (locked ask)
//   money    -> transfer       cash out, withdraw, request money; (gated) sell, convert, exchange, confirm and send (locked ask)
//   code     -> post_public    merge a pull request, deploy, publish a release, run a pipeline (changes what others use: an ask, not a locked row)
//   wipe     -> delete         clear history, force push, drop / truncate, unpublish (locked ask)
//   unlink   -> account_change disconnect a bank account / unlink an account, remove a card, leave a workspace, rotate / revoke a key (locked ask)
//   security -> account_change reveal a secret / API key, create a passkey, "Save" on a password-change page (locked ask)
//   grant    -> oauth_consent  create a new token / key, "Allow all" (locked ask)
//   share    -> post_public    make a link anyone can open (ask)
//   subscribe, send            the same words as the English lists, in the languages the older lists missed
// The `kind` also travels to the approval card as DISPLAY ONLY (its own title and one-line reason); no decision reads it.
// Words are in the 13 shipped languages (en fr es de pt it ar zh ja ko ru tr hi). Every non-English word was written by Acira's builder and is NOT native-reviewed (KL-21).
// A link with an address is a navigation (classifyLink) and never reaches this module; a heading / tab / static text is not pressed to act.

import type { ActionClass } from '../contracts'
import { compileEntries, matchEntries, type Identity } from './tokens'
import { NOT_A_CONTROL_ROLES, NOT_ACTION } from './consequential'

export type CommitmentKind = 'pay' | 'money' | 'code' | 'wipe' | 'unlink' | 'security' | 'grant' | 'share' | 'subscribe' | 'send'

const KIND_CLASS: Readonly<Record<CommitmentKind, ActionClass>> = {
  pay: 'purchase',
  money: 'transfer',
  code: 'post_public',
  wipe: 'delete',
  unlink: 'account_change',
  security: 'account_change',
  grant: 'oauth_consent',
  share: 'post_public',
  subscribe: 'subscribe',
  send: 'send_message',
}

type Gate = 'none' | 'money'

interface Spec {
  kind: CommitmentKind
  gate: Gate
  words: readonly string[]
}

const SPECS: readonly Spec[] = [
  {
    kind: 'pay',
    gate: 'none',
    words: [
      'donate', 'donate now', 'make a donation', 'leave a tip', 'add a tip', 'place bid', 'place a bid', 'bid now', 'book now', 'reserve', 'reserve now', 'book this', 'renew', 'renew now', 'renew subscription',
      'renew plan', 'pay invoice', 'pay this invoice', 'upgrade plan', 'upgrade now', 'top up', 'top up now', 'reorder', 'click ordering', 'one click ordering',
      'faire un don', 'donner', 'reserver', 'reserver maintenant', 'renouveler', 'renouveler maintenant', 'payer la facture', 'payer facture', 'encherir', 'passer une enchere', 'recharger', 'pourboire',
      'changer d offre', 'valider ma commande', 'valider la commande', 'valider commande',
      'donar', 'donar ahora', 'reservar', 'reservar ahora', 'renovar', 'renovar ahora', 'pagar factura', 'pagar la factura', 'pujar', 'hacer una puja', 'recargar', 'propina', 'mejorar plan', 'actualizar plan', 'volver a pedir',
      'spenden', 'jetzt spenden', 'buchen', 'jetzt buchen', 'reservieren', 'jetzt reservieren', 'verlangern', 'jetzt verlangern', 'rechnung bezahlen', 'bieten', 'gebot abgeben', 'aufladen', 'trinkgeld', 'tarif upgraden', 'nachbestellen', 'erneut bestellen',
      'doar', 'doar agora', 'doe agora', 'reservar agora', 'renovar agora', 'pagar fatura', 'dar lance', 'fazer oferta', 'recarregar', 'gorjeta', 'fazer upgrade', 'atualizar plano', 'pedir novamente',
      'dona', 'dona ora', 'prenota', 'prenota ora', 'riserva', 'riserva ora', 'rinnova', 'rinnova ora', 'paga fattura', 'paga la fattura', 'fai un offerta', 'ricarica', 'mancia', 'aggiorna piano', 'riordina',
      'conferma ordine', 'conferma l ordine', 'completa acquisto', 'completa l acquisto', 'conferma e paga', 'paga l ordine',
      'تبرع', 'تبرع الان', 'احجز', 'احجز الان', 'جدد', 'جدد الان', 'تجديد', 'ادفع الفاتورة', 'دفع الفاتورة', 'زايد', 'قدم عرض', 'اشحن الرصيد', 'شحن الرصيد', 'ترقية الخطة', 'اعد الطلب', 'اتمام الطلب',
      '捐款', '立即捐款', '捐赠', '立即预订', '预订', '预定', '預訂', '续订', '续费', '立即续费', '續訂', '支付发票', '支付账单', '出价', '立即出价', '出價', '充值', '升级套餐', '升級套餐', '再次购买', '打赏',
      '寄付する', '今すぐ寄付', '予約する', '今すぐ予約', '契約を更新', '今すぐ更新', 'プランを更新', '請求書を支払う', '入札する', '今すぐ入札', 'チャージする', 'プランをアップグレード', '再注文', 'チップを贈る',
      '기부하기', '지금 기부', '예약하기', '지금 예약', '갱신하기', '지금 갱신', '청구서 결제', '입찰하기', '지금 입찰', '충전하기', '플랜 업그레이드', '다시 주문', '지금 구매', '결제하기', '주문하기', '구매하기',
      'пожертвовать', 'сделать пожертвование', 'забронировать', 'забронировать сейчас', 'продлить', 'продлить подписку', 'оплатить счет', 'сделать ставку', 'пополнить', 'пополнить счет', 'повысить тариф', 'повторить заказ', 'чаевые',
      'купить', 'купить сейчас', 'оформить заказ', 'оплатить', 'подтвердить заказ',
      'bagis yap', 'simdi bagis yap', 'rezervasyon yap', 'rezerve et', 'simdi rezerve et', 'yenile', 'simdi yenile', 'faturayi ode', 'teklif ver', 'bakiye yukle', 'paketi yukselt', 'tekrar siparis ver', 'bahsis',
      'satin al', 'siparisi onayla', 'simdi ode', 'alisverisi tamamla', 'siparisi tamamla',
      'दान करें', 'अभी दान करें', 'बुक करें', 'अभी बुक करें', 'रिज़र्व करें', 'नवीनीकरण करें', 'रिन्यू करें', 'बिल का भुगतान करें', 'बोली लगाएं', 'टॉप अप करें', 'प्लान अपग्रेड करें', 'फिर से ऑर्डर करें',
      'अभी खरीदें', 'ऑर्डर करें', 'भुगतान करें', 'ऑर्डर की पुष्टि करें',
    ],
  },
  {
    kind: 'money',
    gate: 'none',
    words: [
      'cash out', 'withdraw', 'withdraw funds', 'withdraw money', 'request money', 'send money', 'request payment',
      'retirer', 'retirer des fonds', 'retrait', 'demander de l argent',
      'retirar', 'retirar fondos', 'solicitar dinero',
      'auszahlen', 'abheben', 'geld abheben', 'geld anfordern',
      'sacar', 'retirar fundos', 'solicitar dinheiro',
      'preleva', 'ritira fondi', 'richiedi denaro',
      'سحب', 'سحب الاموال', 'طلب اموال',
      '提现', '提款', '請求付款', '请求付款',
      '出金', '引き出し', '送金をリクエスト',
      '출금', '인출',
      'вывести', 'вывести средства', 'снять деньги', 'запросить деньги',
      'para cek', 'para cekme', 'para iste',
      'निकासी', 'पैसे निकालें', 'पैसे मांगें',
    ],
  },
  {
    // ambiguous single words: a trade, a conversion, an exchange, "confirm and send": only on a money page / near an amount / in a posting order form
    kind: 'money',
    gate: 'money',
    words: [
      'sell', 'sell now', 'convert', 'exchange', 'exchange now', 'confirm and send', 'send', 'confirm and sell', 'sell all',
      'vendre', 'convertir', 'echanger', 'vender', 'cambiar', 'verkaufen', 'umtauschen', 'konvertieren', 'converter', 'trocar', 'vendi', 'converti', 'cambia',
      'بيع', 'تحويل العملة', '卖出', '出售', '兑换', '賣出', '売却', '売る', '両替', '換金', '매도', '판매하기', '환전',
      'продать', 'конвертировать', 'обменять', 'sat', 'donustur', 'बेचें', 'कन्वर्ट करें',
    ],
  },
  {
    kind: 'code',
    gate: 'none',
    words: [
      'merge pull request', 'squash and merge', 'rebase and merge', 'confirm merge', 'merge branch', 'create a merge commit', 'merge pr', 'deploy', 'deploy now', 'deploy to production', 'promote to production',
      'publish release', 'publish a release', 'publish package', 'run pipeline', 'run workflow', 'trigger deploy', 'go live',
      'fusionner la pull request', 'deployer', 'publier la version', 'fusionar pull request', 'desplegar', 'publicar version', 'pull request zusammenfuhren', 'bereitstellen', 'version veroffentlichen',
      'mesclar pull request', 'implantar', 'publicar versao', 'unisci pull request', 'distribuisci', 'pubblica versione',
      'دمج طلب السحب', 'نشر الاصدار', '合并拉取请求', '合并请求', '部署', '发布版本', 'プルリクエストをマージ', 'デプロイ', 'リリースを公開',
      '풀 리퀘스트 병합', '병합 요청 병합', '배포', '릴리스 게시', 'объединить pull request', 'объединить запрос', 'развернуть', 'опубликовать релиз',
      'surumu yayinla', 'dagit', 'डिप्लॉय करें', 'रिलीज़ प्रकाशित करें',
    ],
  },
  {
    kind: 'wipe',
    gate: 'none',
    words: [
      'clear history', 'clear all history', 'clear browsing data', 'clear data', 'force push', 'drop table', 'drop database', 'drop schema', 'truncate', 'truncate table', 'unpublish', 'wipe data', 'wipe device',
      'effacer l historique', 'vider l historique', 'depublier', 'supprimer la table', 'borrar historial', 'vaciar historial', 'despublicar', 'verlauf loschen', 'verlauf leeren', 'veroffentlichung aufheben',
      'apagar historico', 'limpar historico', 'cancella cronologia', 'svuota cronologia', 'annulla pubblicazione',
      'مسح السجل', 'حذف السجل', 'الغاء النشر', '清除历史记录', '清除历史', '清除記錄', '取消发布', '履歴を消去', '履歴を削除', '公開を取り消す',
      '기록 삭제', '방문 기록 삭제', '게시 취소', 'очистить историю', 'снять с публикации', 'gecmisi temizle', 'yayindan kaldir', 'इतिहास साफ़ करें', 'इतिहास हटाएं',
    ],
  },
  {
    kind: 'unlink',
    gate: 'none',
    words: [
      'disconnect bank account', 'disconnect account', 'disconnect bank', 'unlink account', 'unlink bank account', 'unlink', 'remove card', 'remove payment method', 'remove bank account', 'delete card',
      'leave workspace', 'leave team', 'leave organization', 'leave organisation', 'leave group', 'rotate key', 'rotate secret', 'rotate api key', 'rotate token', 'regenerate key', 'regenerate api key', 'revoke token', 'revoke key', 'revoke access',
      'deconnecter le compte bancaire', 'dissocier le compte', 'supprimer la carte', 'retirer la carte', 'quitter l espace de travail', 'quitter l equipe', 'regenerer la cle', 'revoquer l acces',
      'desconectar cuenta bancaria', 'desvincular cuenta', 'eliminar tarjeta', 'quitar tarjeta', 'salir del espacio de trabajo', 'salir del equipo', 'regenerar clave', 'revocar acceso',
      'bankkonto trennen', 'konto trennen', 'karte entfernen', 'arbeitsbereich verlassen', 'team verlassen', 'schlussel erneuern', 'zugriff widerrufen',
      'desconectar conta bancaria', 'desvincular conta', 'remover cartao', 'sair do espaco de trabalho', 'sair da equipe', 'regenerar chave', 'revogar acesso',
      'scollega conto bancario', 'scollega account', 'rimuovi carta', 'lascia lo spazio di lavoro', 'esci dal team', 'rigenera chiave', 'revoca accesso',
      'فصل الحساب المصرفي', 'الغاء ربط الحساب', 'ازالة البطاقة', 'مغادرة مساحة العمل', 'مغادرة الفريق', 'تدوير المفتاح', 'الغاء الوصول',
      '断开银行账户', '解除绑定', '取消关联账户', '移除银行卡', '删除银行卡', '离开工作区', '离开团队', '轮换密钥', '撤销访问', '撤销访问权限',
      '銀行口座の連携を解除', '連携を解除', 'カードを削除', 'ワークスペースを退出', 'チームを退出', 'キーをローテーション', 'アクセスを取り消す',
      '은행 계좌 연결 해제', '연결 해제', '카드 삭제', '워크스페이스 나가기', '팀 나가기', '키 교체', '액세스 취소',
      'отключить банковский счет', 'отвязать аккаунт', 'удалить карту', 'покинуть рабочее пространство', 'покинуть команду', 'перевыпустить ключ', 'отозвать доступ',
      'banka hesabi baglantisini kes', 'hesap baglantisini kes', 'karti kaldir', 'calisma alanindan ayril', 'takimdan ayril', 'anahtari yenile', 'erisimi iptal et',
      'बैंक खाता डिस्कनेक्ट करें', 'खाता अनलिंक करें', 'कार्ड हटाएं', 'वर्कस्पेस छोड़ें', 'टीम छोड़ें', 'कुंजी बदलें', 'एक्सेस रद्द करें',
    ],
  },
  {
    kind: 'security',
    gate: 'none',
    words: [
      'reveal secret', 'show secret', 'reveal api key', 'show api key', 'show secret key', 'reveal token', 'show token', 'reveal key', 'create passkey', 'create a passkey', 'register passkey', 'set up passkey',
      'afficher la cle api', 'afficher le secret', 'creer une cle d acces', 'mostrar clave api', 'mostrar secreto', 'crear una clave de acceso', 'api schlussel anzeigen', 'geheimnis anzeigen', 'passkey erstellen',
      'mostrar chave de api', 'mostrar segredo', 'criar passkey', 'mostra chiave api', 'mostra segreto', 'crea passkey',
      'اظهار مفتاح api', 'اظهار السر', 'انشاء مفتاح مرور', '显示api密钥', '显示密钥', '创建通行密钥', 'apiキーを表示', 'シークレットを表示', 'パスキーを作成', 'api 키 표시', '비밀 키 표시', '패스키 만들기',
      'показать api ключ', 'показать секрет', 'создать passkey', 'api anahtarini goster', 'sirri goster', 'passkey olustur', 'api कुंजी दिखाएं', 'सीक्रेट दिखाएं', 'पासकी बनाएं',
    ],
  },
  {
    kind: 'grant',
    gate: 'none',
    words: [
      'create new token', 'new token', 'generate new key', 'create key', 'create a key', 'create new key', 'new secret key', 'allow all', 'allow everything', 'grant all access', 'grant full access',
      'autoriser tout', 'creer un nouveau jeton', 'permitir todo', 'crear un nuevo token', 'alles zulassen', 'neuen token erstellen', 'permitir tudo', 'criar novo token', 'consenti tutto', 'crea nuovo token',
      'السماح للكل', 'السماح بكل شيء', '全部允许', '允许全部', '新建令牌', 'すべて許可', '新しいトークンを作成', '모두 허용', '새 토큰 만들기', 'разрешить все', 'создать новый токен',
      'hepsine izin ver', 'yeni token olustur', 'सभी की अनुमति दें', 'नया टोकन बनाएं',
    ],
  },
  {
    kind: 'share',
    gate: 'none',
    words: ['get link', 'get shareable link', 'create shareable link', 'create public link', 'get public link', 'obtenir le lien', 'obtener enlace', 'link abrufen', 'obter link', 'ottieni link', 'الحصول على الرابط', '获取链接', 'リンクを取得', '링크 받기', 'получить ссылку', 'baglanti al', 'लिंक पाएं'],
  },
  {
    kind: 'subscribe',
    gate: 'none',
    words: ['souscrire', 'suscribirme ahora', 'abbonati', 'подписаться', 'सब्सक्राइब करें', '구독', 'abone ol', 'subscribe now'],
  },
  {
    kind: 'send',
    gate: 'none',
    words: ['gonder', 'mesaj gonder', 'отправить', 'отправить сообщение', 'भेजें', 'संदेश भेजें', '보내기', '메시지 보내기'],
  },
]

const COMPILED = SPECS.map((s) => ({ ...s, entries: compileEntries(s.words) }))

/** A page / form / nearby text around a control that is about money (raises the gated words only). */
/** The stricter set the bare send words need: only words that are about moving money (a ticket / order / stock page is not enough for "Send reply"). */
const STRICT_MONEY = compileEntries(['bank', 'banking', 'transfer', 'transfers', 'transaction', 'transactions', 'wallet', 'payment', 'payments', 'payout', 'payouts', 'withdraw', 'withdrawal', 'remit', 'invoice', 'billing', 'balance', 'crypto'])
const MONEY_CONTEXT = compileEntries([
  'bank', 'banking', 'transfer', 'transfers', 'transaction', 'transactions', 'wallet', 'payment', 'payments', 'payout', 'payouts', 'withdraw', 'withdrawal', 'fx', 'forex', 'exchange', 'trade', 'trades', 'trading',
  'invest', 'investing', 'broker', 'brokerage', 'crypto', 'remit', 'invoice', 'billing', 'balance', 'portfolio', 'holdings', 'stock', 'stocks', 'order', 'orders', 'ticket', 'swap', 'currency', 'funds',
])
const AMOUNT = /(?:[$€£¥₹]\s?\d|\d\s?(?:usd|eur|gbp|aed|chf|jpy|cad|aud)\b|\b\d+[.,]\d{2}\b|\b\d+\s?(?:shares|units|coins|btc|eth)\b)/i

/** "Sell 10 AAPL", "Buy 0.5 BTC": a quantity and a ticker in the label of the control. */
const QUANTITY_TICKER = /\b\d+(?:[.,]\d+)?\s+[A-Z]{2,6}\b/

export interface CommitmentContext {
  page: Identity
  form: Identity
  nearby: Identity
  /** the raw label and nearby text, for the amount pattern */
  rawName: string
  rawNearby?: string
  /** the control is a form submit that posts */
  posts: boolean
}

export interface CommitmentMatch {
  kind: CommitmentKind
  actionClass: ActionClass
  word: string
  gated: boolean
}

const MAX_TOKENS = 7

/** On a money page, near an amount, or the submit of a posting form on a page with money words. */
export function moneyContext(c: CommitmentContext, ident: Identity, strict = false): boolean {
  const bag: Identity = { tokens: [...c.page.tokens, ...c.form.tokens, ...c.nearby.tokens, ...ident.tokens], text: '', set: new Set() }
  bag.text = bag.tokens.join(' ')
  bag.set = new Set(bag.tokens)
  if (matchEntries(bag, strict ? STRICT_MONEY : MONEY_CONTEXT)) return true
  return AMOUNT.test(c.rawName) || QUANTITY_TICKER.test(c.rawName) || (c.rawNearby !== undefined && AMOUNT.test(c.rawNearby))
}

/**
 * The commitment kind of a control from its own label, role and context, or undefined (ordinary). The caller routes links with an address elsewhere (they are navigations) and
 * has already tried the stronger lexicon classes.
 */
export function commitmentKindOf(ident: Identity, role: string, tagName: string | undefined, c: CommitmentContext): CommitmentMatch | undefined {
  if (ident.tokens.length === 0 || ident.tokens.length > MAX_TOKENS) return undefined
  const r = role.toLowerCase()
  const tag = (tagName ?? '').toLowerCase()
  if (NOT_A_CONTROL_ROLES.has(r) && tag !== 'button' && tag !== 'input') return undefined
  const notAction = matchEntries(ident, NOT_ACTION)
  for (const spec of COMPILED) {
    const word = matchEntries(ident, spec.entries)
    if (!word) continue
    // a help / guide / history word makes the label about reading, unless it is part of the command phrase itself ("Clear history")
    if (notAction && !word.includes(notAction)) continue
    // the ambiguous words are the whole short label ("Sell", "Sell 10 AAPL", "Exchange now"), never a phrase inside a title; "send" needs a bank-like page
    // REVIEW A2: the text beside the Send button of a mail window is the mail itself ("invoice", "payment", an amount): what the page ADDRESS, the form's address and the label say still counts, the mail's own words do not
    const money = spec.gate === 'money' && word === 'send' && isMailWindow(c) ? { ...c, nearby: NO_WORDS, rawNearby: undefined } : c
    if (spec.gate === 'money' && (ident.tokens.length > 3 || !moneyContext(money, ident, word === 'send' || word === 'confirm and send'))) continue
    // REVIEW A1: "Send message" / "Send reply" / "Send enquiry" is a message whatever the page talks about (a contact form with a "Billing" department sent a note as a money transfer); only the bare word, or "send" with a money word, is the transfer
    if (spec.gate === 'money' && word === 'send' && isSendOfAMessage(ident)) continue
    return { kind: spec.kind, actionClass: KIND_CLASS[spec.kind], word, gated: spec.gate !== 'none' }
  }
  // a generic save / update / apply on a page about a password: changing how the account is secured
  if (ident.tokens.length <= 2 && matchEntries(ident, GENERIC_SAVE)) {
    const bag = [...c.page.tokens, ...c.form.tokens, ...c.nearby.tokens]
    if (bag.some((t) => t === 'password' || t === 'passwort' || t === 'passcode')) return { kind: 'security', actionClass: 'account_change', word: 'save+password', gated: true }
  }
  return undefined
}

/** REVIEW A1: the label is "send" and a word for a piece of writing ("Send message", "Send your reply", "Send enquiry") and nothing else. */
const MESSAGE_WORDS: ReadonlySet<string> = new Set(['message', 'messages', 'reply', 'replies', 'email', 'mail', 'enquiry', 'inquiry', 'feedback', 'question', 'note', 'letter'])
const MESSAGE_FILLER: ReadonlySet<string> = new Set(['send', 'a', 'an', 'the', 'my', 'your', 'this', 'that', 'it', 'new'])
function isSendOfAMessage(ident: Identity): boolean {
  return ident.tokens.some((t) => MESSAGE_WORDS.has(t)) && ident.tokens.every((t) => MESSAGE_WORDS.has(t) || MESSAGE_FILLER.has(t))
}

const NO_WORDS: Identity = { tokens: [], text: '', set: new Set() }
/** REVIEW A2: the words around the button read like a mail window: a Subject line and a recipient (To / Cc / Bcc). A bank form has no "Subject". */
function isMailWindow(c: CommitmentContext): boolean {
  const n = c.nearby.set
  return n.has('subject') && (n.has('to') || n.has('cc') || n.has('bcc') || n.has('recipients'))
}

const GENERIC_SAVE = compileEntries(['save', 'update', 'apply', 'confirm', 'done', 'submit', 'save changes', 'update password'])
