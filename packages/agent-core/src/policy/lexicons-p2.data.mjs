// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (page-side audit, package P2): the word lists of the new action classes, in the 13 interface languages (en fr es de pt it ar zh ja ko ru tr hi).
// Imported by build-lexicons.mjs, which writes them into lexicons.generated.ts. Matching rules are the ones of lexicon.ts / tokens.ts: whole tokens for
// alphabetic scripts (accents folded, apostrophes split: "j'accepte" is the phrase "j accepte"), substrings for CJK and Hangul. Phrases are consecutive tokens.
// Every list is about the control's OWN label (never page prose): see policy/assent.ts, policy/bulk.ts.

/** Legal assent: agreeing to terms, signing a document, creating an account, starting a paid / auto-renewing plan. Four kinds, one locked Ask. */
export const legalAssent = {
  terms: [
    // en
    'agree', 'i agree', 'agree and continue', 'agree and join', 'agree and sign', 'agree and proceed', 'agree to terms', 'agree to the terms', 'accept terms', 'accept the terms',
    'accept terms and conditions', 'accept and continue', 'accept and join', 'accept and sign', 'i accept', 'accept agreement', 'accept the agreement', 'accept privacy policy', 'i consent',
    // fr
    'j accepte', 'accepter les conditions', 'accepter les termes', 'accepter et continuer', 'je suis d accord', 'accepter les conditions generales',
    // es
    'acepto', 'aceptar los terminos', 'aceptar terminos y condiciones', 'aceptar y continuar', 'estoy de acuerdo', 'aceptar y unirse',
    // de
    'ich stimme zu', 'zustimmen', 'zustimmen und fortfahren', 'agb akzeptieren', 'bedingungen akzeptieren', 'ich akzeptiere', 'einverstanden', 'akzeptieren und fortfahren',
    // pt
    'concordo', 'aceito', 'aceitar os termos', 'aceitar e continuar', 'li e concordo', 'concordar e continuar',
    // it
    'accetto', 'accetta i termini', 'accetta e continua', 'sono d accordo', 'accetta termini e condizioni', 'acconsento',
    // ar
    'اوافق', 'موافق', 'قبول الشروط', 'اوافق على الشروط', 'الموافقة والمتابعة', 'قبول الشروط والاحكام',
    // zh
    '同意', '我同意', '同意并继续', '同意并注册', '接受条款', '同意條款', '同意並繼續', '我已阅读并同意',
    // ja
    '同意する', '同意して続行', '同意して登録', '利用規約に同意', '規約に同意', '同意して進む',
    // ko
    '동의', '동의합니다', '동의하고 계속', '약관에 동의', '이용약관 동의', '동의하고 가입',
    // ru
    'согласен', 'я согласен', 'согласна', 'принимаю', 'принять условия', 'согласиться и продолжить', 'принять и продолжить', 'я принимаю условия',
    // tr
    'kabul ediyorum', 'kabul et ve devam et', 'şartları kabul et', 'koşulları kabul ediyorum', 'onaylıyorum', 'katılıyorum',
    // hi
    'मैं सहमत हूं', 'सहमत', 'सहमत हूं', 'शर्तें स्वीकार करें', 'स्वीकार करें और जारी रखें',
  ],
  esign: [
    // en
    'adopt and sign', 'adopt signature', 'sign document', 'sign the document', 'finish signing', 'complete signing', 'e sign', 'esign', 'e signature', 'sign electronically',
    'electronically sign', 'sign and submit', 'sign agreement', 'sign now', 'apply signature', 'start signing', 'review and sign',
    // fr
    'signer le document', 'adopter et signer', 'terminer la signature', 'signer electroniquement', 'signature electronique',
    // es
    'firmar documento', 'firmar el documento', 'adoptar y firmar', 'finalizar firma', 'firmar electronicamente',
    // de
    'dokument unterschreiben', 'unterschreiben', 'ubernehmen und unterschreiben', 'signatur ubernehmen', 'elektronisch unterschreiben',
    // pt
    'assinar documento', 'assinar o documento', 'adotar e assinar', 'concluir assinatura', 'assinar eletronicamente',
    // it
    'firma il documento', 'adotta e firma', 'completa la firma', 'firma elettronicamente', 'firmare',
    // ar
    'توقيع المستند', 'وقع المستند', 'اعتماد وتوقيع', 'انهاء التوقيع', 'توقيع الكتروني',
    // zh
    '签署文件', '签署', '电子签名', '电子签章', '簽署文件', '完成签署', '採用並簽署',
    // ja
    '署名する', '電子署名', '署名して完了', '署名を採用', '署名を完了',
    // ko
    '서명하기', '전자 서명', '서명 완료', '서명 채택', '문서 서명',
    // ru
    'подписать документ', 'подписать', 'электронная подпись', 'принять и подписать', 'завершить подписание',
    // tr
    'belgeyi imzala', 'imzala', 'elektronik imza', 'imzayı tamamla', 'kabul et ve imzala',
    // hi
    'दस्तावेज़ पर हस्ताक्षर करें', 'हस्ताक्षर करें', 'ई हस्ताक्षर', 'हस्ताक्षर पूरा करें',
  ],
  account: [
    // en
    'create account', 'create an account', 'create my account', 'create your account', 'create new account', 'sign up', 'signup', 'register', 'register now', 'registration',
    'open an account', 'open account',
    // fr
    's inscrire', 'sinscrire', 'inscription', 'creer un compte', 'creer mon compte', 'creer votre compte', 'ouvrir un compte', 'je m inscris', 'inscrivez vous',
    // es
    'crear cuenta', 'crear una cuenta', 'crear mi cuenta', 'registrarse', 'registrate', 'abrir una cuenta',
    // de
    'konto erstellen', 'registrieren', 'jetzt registrieren', 'konto eroffnen', 'kostenlos registrieren', 'neues konto erstellen',
    // pt
    'criar conta', 'criar uma conta', 'cadastrar', 'cadastre se', 'registar', 'registrar', 'abrir conta',
    // it
    'crea account', 'crea un account', 'registrati', 'apri un conto', 'registrazione',
    // ar
    'انشاء حساب', 'تسجيل جديد', 'سجل الان', 'التسجيل', 'فتح حساب',
    // zh
    '注册', '註冊', '创建账户', '创建账号', '創建帳戶', '免费注册', '开户',
    // ja
    'アカウント作成', 'アカウントを作成', '新規登録', '会員登録', '登録する', '口座開設',
    // ko
    '회원가입', '가입하기', '계정 만들기', '계정 생성', '회원 가입',
    // ru
    'зарегистрироваться', 'регистрация', 'создать аккаунт', 'создать учетную запись', 'зарегистрируйтесь', 'открыть счет',
    // tr
    'kayıt ol', 'üye ol', 'hesap oluştur', 'hesap aç', 'kaydol', 'ücretsiz kayıt ol',
    // hi
    'साइन अप', 'खाता बनाएं', 'रजिस्टर करें', 'पंजीकरण करें', 'नया खाता बनाएं', 'अकाउंट बनाएं',
  ],
  subscription: [
    // en
    'start free trial', 'start your free trial', 'start my free trial', 'start trial', 'free trial', 'try free', 'try for free', 'try it free', 'get premium', 'go premium',
    'upgrade to premium', 'upgrade to pro', 'upgrade to plus', 'continue with premium', 'continue with pro', 'continue with plus', 'subscribe now', 'subscribe and save',
    'start subscription', 'confirm subscription', 'activate subscription', 'join premium', 'auto renew',
    // fr
    'essai gratuit', 'commencer l essai gratuit', 'demarrer l essai', 'essayer gratuitement', 'passer a premium', 'passer a pro', 'continuer avec premium', 's abonner maintenant',
    // es
    'prueba gratuita', 'empezar prueba gratuita', 'probar gratis', 'probar gratuitamente', 'continuar con premium', 'pasar a premium', 'suscribirse ahora',
    // de
    'kostenlos testen', 'gratis testen', 'kostenlose testversion', 'testversion starten', 'jetzt testen', 'upgrade auf premium', 'weiter mit premium', 'abo abschliessen',
    // pt
    'teste gratis', 'teste gratuito', 'comece o teste gratis', 'iniciar teste gratuito', 'continuar com premium', 'assinar agora', 'fazer upgrade para premium',
    // it
    'prova gratuita', 'prova gratis', 'inizia la prova gratuita', 'continua con premium', 'passa a premium', 'abbonati ora',
    // ar
    'تجربة مجانية', 'ابدا التجربة المجانية', 'جرب مجانا', 'ترقية الى بريميوم', 'اشترك الان',
    // zh
    '免费试用', '免費試用', '开始免费试用', '立即订阅', '升级到专业版', '开通会员', '開通會員', '免费体验',
    // ja
    '無料トライアル', '無料で試す', '無料体験', 'プレミアムにアップグレード',
    // ko
    '무료 체험', '무료로 시작', '무료 체험 시작', '프리미엄으로 업그레이드', '구독하기',
    // ru
    'попробовать бесплатно', 'бесплатный пробный период', 'начать пробный период', 'оформить подписку', 'перейти на премиум',
    // tr
    'ücretsiz dene', 'ücretsiz deneme', 'denemeyi başlat', 'premiuma geç', 'abone ol',
    // hi
    'मुफ्त परीक्षण', 'निःशुल्क परीक्षण शुरू करें', 'मुफ्त में आज़माएं', 'प्रीमियम में अपग्रेड करें', 'सदस्यता लें',
  ],
}

/** A page says its control has to do with cookies (a cookie banner's "I agree" is not a contract). Only ever used to KEEP a bare "agree" out of the class. */
export const cookieContext = [
  'cookie', 'cookies', 'cookie policy', 'tracking', 'consent management', 'cmp',
  'temoins', 'galletas', 'zustimmung zu cookies', 'biscotti', 'cookies e', 'ملفات تعريف الارتباط', '曲奇', 'クッキー', '쿠키', 'куки', 'çerez', 'कुकी',
]

/** Words that say the control is a real contract or account step, even next to a cookie notice: they cancel the cookie suppressor. */
export const contractContext = [
  'terms of service', 'terms and conditions', 'terms of use', 'user agreement', 'subscription', 'create account', 'sign up', 'free trial', 'billing', 'payment', 'contract', 'agreement',
  'conditions generales', 'condiciones', 'bedingungen', 'abbonamento', 'abonnement', 'suscripcion', 'servicebedingungen', 'اتفاقية', '协议', '契約', '계약', 'договор', 'sözleşme',
]

/** A control that asks the person to prove they are human: the agent never solves or bypasses it (floor), it hands it over. */
export const humanCheck = [
  // en
  'i am not a robot', 'i m not a robot', 'not a robot', 'verify you are human', 'verify you re human', 'verify that you are human', 'prove you are human', 'confirm you are human',
  'are you human', 'human verification', 'i am human', 'i m human', 'solve captcha', 'complete the captcha', 'captcha', 'recaptcha', 'hcaptcha',
  // fr
  'je ne suis pas un robot', 'verifiez que vous etes humain', 'confirmez que vous etes humain', 'verification humaine',
  // es
  'no soy un robot', 'verifica que eres humano', 'confirma que eres humano',
  // de
  'ich bin kein roboter', 'bestatigen sie dass sie ein mensch sind', 'verifizieren sie dass sie ein mensch sind',
  // pt
  'nao sou um robo', 'verifique se voce e humano',
  // it
  'non sono un robot', 'verifica di essere umano', 'conferma di essere umano',
  // ar
  'انا لست روبوت', 'لست روبوتا', 'تحقق من انك انسان',
  // zh
  '我不是机器人', '我不是機器人', '验证您是真人', '验证你是人类', '人机验证', '人機驗證',
  // ja
  'ロボットではありません', '人間であることを確認', '私はロボットではありません',
  // ko
  '로봇이 아닙니다', '사람인지 확인', '로봇이 아닌',
  // ru
  'я не робот', 'подтвердите что вы человек', 'проверка что вы человек',
  // tr
  'ben robot değilim', 'insan olduğunuzu doğrulayın', 'insan olduğunuzu onaylayın',
  // hi
  'मैं रोबोट नहीं हूं', 'मैं रोबोट नहीं हूँ', 'पुष्टि करें कि आप इंसान हैं',
]

/** Permanent removal and wipe-everything controls that the base "delete" words do not name ("Empty trash", "Clear all data"). Added to the delete class. */
export const permanentRemoval = [
  // en
  'empty trash', 'empty the trash', 'empty bin', 'empty the bin', 'empty recycle bin', 'empty spam', 'empty junk', 'empty deleted items', 'clear all data', 'clear browsing data',
  'delete forever', 'delete permanently', 'permanently delete', 'delete everything', 'erase everything', 'factory reset', 'reset all data',
  // fr
  'vider la corbeille', 'supprimer definitivement', 'tout supprimer', 'effacer toutes les donnees', 'vider le spam',
  // es
  'vaciar papelera', 'vaciar la papelera', 'eliminar permanentemente', 'eliminar todo', 'borrar todos los datos', 'borrar para siempre',
  // de
  'papierkorb leeren', 'endgultig loschen', 'endgueltig loeschen', 'alle loschen', 'alle daten loschen', 'spam leeren',
  // pt
  'esvaziar lixeira', 'esvaziar a lixeira', 'excluir permanentemente', 'excluir tudo', 'apagar todos os dados', 'apagar para sempre',
  // it
  'svuota cestino', 'svuota il cestino', 'elimina definitivamente', 'elimina tutto', 'cancella tutti i dati', 'svuota spam',
  // ar
  'افراغ سلة المحذوفات', 'افراغ المهملات', 'حذف الكل', 'حذف نهائيا', 'مسح كل البيانات', 'حذف كل شيء',
  // zh
  '清空回收站', '清空垃圾箱', '全部删除', '永久删除', '清除所有数据', '清除全部数据', '全部刪除', '永久刪除',
  // ja
  'ゴミ箱を空にする', 'すべて削除', '完全に削除', 'すべてのデータを消去', '全て削除',
  // ko
  '휴지통 비우기', '모두 삭제', '영구 삭제', '모든 데이터 삭제', '전체 삭제',
  // ru
  'очистить корзину', 'удалить все', 'удалить навсегда', 'очистить все данные', 'удалить безвозвратно',
  // tr
  'çöp kutusunu boşalt', 'tümünü sil', 'kalıcı olarak sil', 'tüm verileri sil', 'çöpü boşalt',
  // hi
  'ट्रैश खाली करें', 'सभी हटाएं', 'स्थायी रूप से हटाएं', 'सारा डेटा हटाएं', 'कचरा खाली करें',
  // plain delete verbs for the four languages the base list does not cover (ko ru tr hi): a delete word is a delete class
  '삭제', 'удалить', 'удалить аккаунт', 'sil', 'hesabı sil', 'हटाएं', 'मिटाएं',
]

/** Verbs that act on a SELECTION (archive, trash, mark read, unsubscribe, spam, move): bulk only when the page shows a count above the small limit, or says "all". */
export const bulkVerbs = [
  // en
  'archive', 'trash', 'move to trash', 'move to bin', 'bin', 'unsubscribe', 'report spam', 'mark as spam', 'move to spam', 'remove', 'move', 'label as',
  // fr
  'archiver', 'mettre a la corbeille', 'se desabonner', 'signaler comme spam', 'deplacer',
  // es
  'archivar', 'mover a la papelera', 'cancelar suscripcion', 'marcar como spam', 'mover',
  // de
  'archivieren', 'in den papierkorb', 'abbestellen', 'als spam melden', 'verschieben',
  // pt
  'arquivar', 'mover para a lixeira', 'cancelar inscricao', 'marcar como spam', 'mover para',
  // it
  'archivia', 'sposta nel cestino', 'annulla iscrizione', 'segnala come spam', 'sposta',
  // ar
  'ارشفة', 'نقل الى سلة المهملات', 'الغاء الاشتراك', 'ابلاغ عن رسالة غير مرغوب فيها', 'نقل',
  // zh
  '归档', '移到垃圾箱', '移至回收站', '退订', '举报垃圾邮件', '移动到',
  // ja
  'アーカイブ', 'ゴミ箱に移動', '配信停止', '迷惑メールとして報告', '移動',
  // ko
  '보관처리', '휴지통으로 이동', '수신 거부', '스팸 신고', '이동',
  // ru
  'в архив', 'в корзину', 'отписаться', 'пометить как спам', 'переместить',
  // tr
  'arşivle', 'çöp kutusuna taşı', 'abonelikten çık', 'spam olarak bildir', 'taşı',
  // hi
  'संग्रहित करें', 'ट्रैश में भेजें', 'सदस्यता समाप्त करें', 'स्पैम के रूप में रिपोर्ट करें', 'स्थानांतरित करें',
]

/** "All" / "everything" words next to a bulk verb ("Archive all", "Mark all as read", "Select all 4,212 conversations"). */
export const allWords = [
  'all', 'everything', 'every',
  'tout', 'tous', 'toutes', 'todo', 'todos', 'todas', 'alle', 'alles', 'tudo', 'todos os', 'tutto', 'tutti', 'tutte',
  'الكل', 'جميع', 'كل', '全部', '所有', '全て', 'すべて', '모든', '전체', 'все', 'всё', 'tümü', 'tümünü', 'सभी', 'सारे',
]

/** "selected" words, for the count the page shows next to the toolbar ("4,212 conversations selected"). */
export const selectedWords = [
  'selected', 'selectionne', 'selectionnes', 'selectionnee', 'selectionnees', 'seleccionado', 'seleccionados', 'seleccionada', 'seleccionadas', 'ausgewahlt', 'selezionato', 'selezionati', 'selezionata', 'selezionate',
  'selecionado', 'selecionados', 'selecionada', 'selecionadas', 'محدد', 'محددة', 'تم تحديد', '已选', '已選', '選択済み', '選択中', '선택됨', '선택', 'выбрано', 'выбран', 'seçildi', 'seçili', 'चयनित',
]
