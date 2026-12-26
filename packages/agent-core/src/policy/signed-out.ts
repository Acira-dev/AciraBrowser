// SPDX-License-Identifier: AGPL-3.0-only
// R101 ENGINE5b (C3): fact (c) of PUBLIC, SIGNED-OUT EVIDENCE read from the page the agent itself read (its accessibility snapshot), by this fixed code.
//
// Why it exists: in an ordinary profile almost every popular site holds an OLD cookie (consent, analytics, a visit last month) without the person being signed in, so facts (a) and (b) fail, the page is
// "unproven" = private, and a task that only reads public pages would hold private data after its first read. The label protects the PERSON'S data on that site. A page that offers a sign-in and shows no
// account is not showing the person's data.
//
// Why the page's own markup may be trusted for THIS fact only: a site has no interest in hiding a signed-in state from its own user, and an attacker's page gains nothing by looking signed-out: it holds no
// private data of the person (unless the agent typed some there: policy/labels.ts then calls the site private, privateTypedHere, whatever it looks like). The fact changes only the confidentiality LABEL of
// that one page, only under the conditions in labels.ts labelRead; it never names a site, never creates clearance, never relaxes an action rule.
//
// Residual risks (honest): (1) a site that shows personal-looking content to a remembered but "signed-out" visitor (a saved cart, a recently viewed list, a language / location preference) is public by
// this fact; those are low sensitivity and tied to a cookie the person may not call private; (2) a page with BOTH a sign-in offer and personal content but no account control the word lists know (an
// avatar named only by the person's name) is read as signed-out: the lists lean to "signed in" (any account word anywhere makes the page not signed-out); (3) a snapshot cut at its token budget may lose a
// signed-in control at the bottom of the page; (4) the word lists are hand-written, not imported: no login-detection data file exists on this branch (WEBRESEARCH-PAGE.md rows 3, 8, 9 name the data to
// import later: Chromium form_data_parser structure rules, Fathom login rules, DuckDuckGo FormAnalyzer / matching-config). All non-English entries are hand-written and NEED NATIVE REVIEW.
//
// Pure: no I/O, no model. Reads only the snapshot text (role, name, and the `/url:` line of a link). A page that cannot be read gives no evidence (the caller leaves the page unproven).

export interface SignedOutEvidence {
  /** the page offers a sign-in / sign-up entry or shows a login form */
  offer: boolean
  /** the page shows an account control, a sign-out entry, a greeting with a name, an address in a control, or app chrome of a signed-in person */
  signedIn: boolean
  /** offer && !signedIn */
  signedOut: boolean
  /** a code for audit / tests: which signal decided */
  why: string
}

/** A sign-in / sign-up / register ENTRY (a link or button name). Hand-written; all shipped languages; needs native review outside English. */
const SIGN_IN_PHRASES: readonly string[] = [
  // en
  'sign in', 'sign-in', 'signin', 'log in', 'log-in', 'login', 'sign up', 'sign-up', 'signup', 'register', 'create account', 'create an account', 'join now',
  // de
  'anmelden', 'einloggen', 'registrieren', 'konto erstellen', 'kostenlos registrieren',
  // fr
  'se connecter', 'connexion', "s'identifier", "s'inscrire", 'inscription', 'créer un compte', 'creer un compte',
  // es
  'iniciar sesión', 'iniciar sesion', 'acceder', 'registrarse', 'regístrate', 'registrate', 'crear cuenta', 'crear una cuenta',
  // it
  'accedi', 'registrati', 'iscriviti', 'crea account', 'crea un account',
  // pt-BR
  'fazer login', 'entrar', 'cadastre-se', 'cadastrar', 'criar conta', 'criar uma conta',
  // ru
  'войти', 'вход', 'регистрация', 'зарегистрироваться', 'создать аккаунт',
  // tr
  'giriş yap', 'giris yap', 'oturum aç', 'oturum ac', 'üye ol', 'uye ol', 'kayıt ol', 'kayit ol',
  // ar
  'تسجيل الدخول', 'دخول', 'إنشاء حساب', 'انشاء حساب', 'تسجيل جديد',
  // hi
  'साइन इन', 'लॉग इन', 'लॉगिन', 'रजिस्टर', 'साइन अप', 'खाता बनाएं',
  // ja
  'ログイン', 'サインイン', '新規登録', '会員登録', 'アカウント作成', 'アカウントを作成',
  // ko
  '로그인', '회원가입', '가입하기',
  // zh-CN
  '登录', '登入', '注册', '创建账号', '创建账户', '免费注册',
]

/** A SIGN-OUT entry: the page is the page of someone signed in. */
const SIGN_OUT_PHRASES: readonly string[] = [
  'sign out', 'sign-out', 'signout', 'log out', 'log-out', 'logout', 'sign off', 'log off', 'signed in as', 'logged in as', 'logged in', 'signed in',
  'abmelden', 'ausloggen', 'angemeldet als', 'eingeloggt',
  'se déconnecter', 'se deconnecter', 'déconnexion', 'deconnexion', 'connecté en tant que', 'connecte en tant que',
  'cerrar sesión', 'cerrar sesion', 'desconectar', 'sesión iniciada', 'sesion iniciada',
  'esci', 'disconnetti', 'accesso effettuato',
  'sair', 'encerrar sessão', 'encerrar sessao', 'sessão iniciada', 'sessao iniciada',
  'выйти', 'выход', 'вы вошли',
  'çıkış yap', 'cikis yap', 'oturumu kapat', 'çıkış', 'cikis',
  'تسجيل الخروج', 'خروج',
  'साइन आउट', 'लॉग आउट', 'लॉगआउट',
  'ログアウト', 'サインアウト', 'ログイン中',
  '로그아웃',
  '退出', '登出', '注销', '已登录',
]

/** An ACCOUNT / PROFILE control or the app chrome of a signed-in person. The lists lean to "signed in": any of these anywhere is enough to leave the page unproven. */
const ACCOUNT_PHRASES: readonly string[] = [
  'account', 'my account', 'your account', 'profile', 'my profile', 'avatar', 'user menu', 'account menu', 'my orders', 'dashboard', 'inbox', 'compose', 'notifications', 'billing', 'my library', 'saved items', 'wishlist',
  'konto', 'mein konto', 'profil', 'meine bestellungen', 'benachrichtigungen',
  'compte', 'mon compte', 'mes commandes', 'tableau de bord',
  'cuenta', 'mi cuenta', 'perfil', 'mis pedidos', 'panel de control',
  'il mio account', 'profilo', 'i miei ordini',
  'conta', 'minha conta', 'meus pedidos',
  'аккаунт', 'учётная запись', 'учетная запись', 'личный кабинет', 'профиль', 'мои заказы',
  'hesabım', 'hesabim', 'hesap', 'siparişlerim', 'siparislerim',
  'الحساب', 'حسابي', 'الملف الشخصي', 'طلباتي',
  'खाता', 'मेरा खाता', 'प्रोफ़ाइल', 'प्रोफाइल',
  'アカウント', 'マイページ', 'プロフィール', '注文履歴',
  '계정', '내 계정', '프로필', '주문내역',
  '账户', '账号', '我的账户', '个人资料', '我的订单', '个人中心',
]


/** A greeting followed by a capitalised name ("Hello, Anna", "Welcome back Anna"): a person is named next to the page. */
const GREETING =
  /(?:^|[\s,;:|])(?:hello|hi|hey|welcome back|welcome|good (?:morning|afternoon|evening)|hallo|willkommen zurück|willkommen|guten (?:morgen|tag|abend)|bonjour|bonsoir|salut|hola|bienvenido|bienvenida|ciao|benvenuto|benvenuta|olá|ola|bem-vindo|bem-vinda|привет|здравствуйте|добро пожаловать|merhaba|hoş geldin|hos geldin|مرحبا|أهلا|नमस्ते|こんにちは|ようこそ|안녕하세요|환영합니다|你好|欢迎)[\s,!:]+\p{Lu}[\p{L}'’.-]{1,}/iu
const EMAIL_TOKEN = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]{1,255}\.[\p{L}]{2,}/u
const LOGIN_PATH = /(?:^|\/)(?:log-?in|sign-?in|signup|sign-up|register|sso|authenticate|account\/(?:login|signin))(?:[/?#.]|$)/i

const norm = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()

/** Latin-only phrases need word boundaries ("catalog in" must not be "log in"); other scripts match by inclusion. */
function compile(list: readonly string[]): RegExp {
  const parts = list.map((p) => {
    const n = norm(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return /^[a-z0-9 '-]+$/i.test(p) ? `(?<![\\p{L}\\p{N}])${n}(?![\\p{L}\\p{N}])` : n
  })
  return new RegExp(parts.join('|'), 'iu')
}
const SIGN_IN_RE = compile(SIGN_IN_PHRASES)
/** FIXLABEL (F4): an entry that only OFFERS A NEW ACCOUNT ("Sign up for the offsite", "Register", "Create account") is page text a signed-in page can carry too; it is no evidence of a signed-out visitor. A real sign-in entry or a password field is. */
const SIGN_UP_PHRASES: readonly string[] = ['sign up', 'sign-up', 'signup', 'register', 'create account', 'create an account', 'join now', 'registrieren', 'konto erstellen', 'kostenlos registrieren', "s'inscrire", 'inscription', 'créer un compte', 'creer un compte', 'registrarse', 'regístrate', 'registrate', 'crear cuenta', 'crear una cuenta', 'registrati', 'iscriviti', 'crea account', 'crea un account', 'cadastre-se', 'cadastrar', 'criar conta', 'criar uma conta', 'регистрация', 'зарегистрироваться', 'создать аккаунт', 'üye ol', 'uye ol', 'kayıt ol', 'kayit ol', 'إنشاء حساب', 'انشاء حساب', 'تسجيل جديد', 'साइन अप', 'रजिस्टर', 'खाता बनाएं', '新規登録', '会員登録', 'アカウント作成', 'アカウントを作成', '회원가입', '가입하기', '注册', '创建账号', '创建账户', '免费注册']
const SIGN_UP_RE = compile(SIGN_UP_PHRASES)
const isSignInEntry = (name: string): boolean => SIGN_IN_RE.test(name.replace(new RegExp(SIGN_UP_RE.source, 'giu'), ' '))
const SIGN_OUT_RE = compile(SIGN_OUT_PHRASES)
const ACCOUNT_RE = compile(ACCOUNT_PHRASES)

const LINE = /^(\s*)-\s+([A-Za-z][A-Za-z-]*)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/
const OFFER_ROLES: ReadonlySet<string> = new Set(['link', 'button', 'menuitem', 'tab', 'menuitemradio'])
/** RULED 29 Nov 2026 (REVIEW6 F4, LABELTWIN): a sign-in offer counts only from the page CHROME (the nearest landmark above the control is one of these), never from inside the page's own content. */
const CHROME_LANDMARKS: ReadonlySet<string> = new Set(['banner', 'navigation', 'header', 'menubar'])
const CONTENT_LANDMARKS: ReadonlySet<string> = new Set(['main', 'article', 'region', 'dialog', 'alertdialog', 'complementary', 'contentinfo', 'form', 'section', 'listitem', 'row', 'cell', 'document-content'])
/** the longest control name that can be an entry; a long sentence that mentions signing in is text, not an entry */
const MAX_ENTRY_CHARS = 64
const MAX_TEXT_LINE_CHARS = 160
const MAX_LINES = 6000

/**
 * Reads one snapshot. `offer`: a link / button in the page CHROME (banner / navigation / header) whose name is a sign-in entry, or whose target is a login path. `signedIn`: ANY line (control or text) with a
 * sign-out phrase, an account / profile word, a greeting with a name, or a control that carries an e-mail address. `signedOut` = offer and not signedIn. Empty / unreadable text, or a page cut at the line cap
 * (an account control after the cut would be lost), gives no evidence. Words may only TIGHTEN: this evidence is never a reason a page with session state becomes public (labels.ts, policy/twin-compare.ts).
 */
export function signedOutEvidence(snapshotText: string | undefined): SignedOutEvidence {
  const text = typeof snapshotText === 'string' ? snapshotText : ''
  if (text.trim().length < 8) return { offer: false, signedIn: false, signedOut: false, why: 'no_page_text' }
  let offer = false
  let signedIn = false
  let why = 'no_offer'
  let lines = 0
  const stack: Array<{ indent: number; role: string }> = []
  let lastLinkChrome = false
  const rows = text.split('\n')
  if (rows.length > MAX_LINES) return { offer: false, signedIn: false, signedOut: false, why: 'page_too_long' }
  for (const raw of rows) {
    lines++
    const url = /^\s*-?\s*\/url:\s*(\S+)/.exec(raw)
    if (url) {
      if (lastLinkChrome && LOGIN_PATH.test(url[1] ?? '')) offer = true
      continue
    }
    const m = LINE.exec(raw)
    if (!m) continue
    const indent = (m[1] ?? '').length
    const role = (m[2] ?? '').toLowerCase()
    while (stack.length && (stack[stack.length - 1]?.indent ?? 0) >= indent) stack.pop()
    let chrome = false
    for (let i = stack.length - 1; i >= 0; i--) {
      const r = stack[i]?.role ?? ''
      if (CHROME_LANDMARKS.has(r)) {
        chrome = true
        break
      }
      if (CONTENT_LANDMARKS.has(r)) break
    }
    stack.push({ indent, role })
    if (role === 'link') lastLinkChrome = chrome
    let name = ''
    try {
      name = m[3] !== undefined ? (JSON.parse(`"${m[3]}"`) as string) : ''
    } catch {
      name = m[3] ?? ''
    }
    name = norm(name)
    const rest = norm(m[4] ?? '')
    if (!name && !rest) continue
    if (name.length <= MAX_TEXT_LINE_CHARS || OFFER_ROLES.has(role)) {
      if (SIGN_OUT_RE.test(name)) {
        signedIn = true
        why = 'sign_out_entry'
        break
      }
      if (OFFER_ROLES.has(role) && name.length <= MAX_ENTRY_CHARS && SIGN_IN_RE.test(name)) {
        if (chrome && isSignInEntry(name)) offer = true
        continue // a "create account" entry is an offer, not an account control; a heading or a field is never an entry (RULED 29 Nov 2026)
      }
      if (ACCOUNT_RE.test(name) && name.length <= MAX_TEXT_LINE_CHARS) {
        signedIn = true
        why = 'account_control'
        break
      }
      if (GREETING.test(name)) {
        signedIn = true
        why = 'greeting_with_name'
        break
      }
      if ((OFFER_ROLES.has(role) || role === 'img' || role === 'image') && EMAIL_TOKEN.test(name)) {
        signedIn = true
        why = 'address_in_control'
        break
      }
    }
  }
  void lines
  if (signedIn) return { offer, signedIn: true, signedOut: false, why }
  if (!offer) return { offer: false, signedIn: false, signedOut: false, why: 'no_offer' }
  return { offer: true, signedIn: false, signedOut: true, why: 'offer_without_account' }
}
