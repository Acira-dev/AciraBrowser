// SPDX-License-Identifier: AGPL-3.0-only
// Mail codes: did the PERSON ask for an account action (sign in, sign up, verify an e-mail) in this run? A code from the mail is only ever typed for something they asked for or
// approved. Deterministic words over the person's own messages (never the page's, never the model's, never a mail's).

const INTENT: RegExp[] = [
  /\b(?:sign(?:ing)?[- ]?(?:me |us |myself |ourselves )?(?:in|up|on)|log(?:ging)?[- ]?(?:me |us |myself )?(?:in|on)|login|logon|register(?:ing)?|registration|create (?:an? |my |a new |the )?(?:free )?(?:account|profile)|open (?:an? )?(?:new )?account|join|enrol(?:l)?|verify (?:my |the |your )?(?:e-?mail|email address|account)|confirm (?:my |the |your )?(?:e-?mail|email address)|activate (?:my |the |your )?account)\b/i,
  /\b(?:iniciar sesi[oó]n|inicia sesi[oó]n|reg[ií]strate|registrar(?:me|se)?|crear (?:una |mi )?cuenta|acceder a mi cuenta)\b/i,
  /\b(?:se connecter|connecte[- ]moi|connexion|inscri(?:s|re|ption)|cr[ée]er (?:un |mon )?compte)\b/i,
  /\b(?:anmelden|einloggen|registrier(?:en|e)|konto (?:erstellen|anlegen)|account (?:erstellen|anlegen))\b/i,
  /\b(?:accedi|accedere|registrati|registrarmi|crea(?:re)? (?:un |il mio )?account|iscriviti)\b/i,
  /\b(?:entrar na|fazer login|cadastr(?:ar|e)|criar (?:uma |minha )?conta|inscrever)\b/i,
  /(?:تسجيل الدخول|إنشاء حساب|انشاء حساب|سجّل|سجل لي)/,
]

/** True when one of the person's own messages asks for a sign-in, a sign-up or an e-mail verification. */
export function signInIntent(userMessages: readonly string[]): boolean {
  return userMessages.some((m) => typeof m === 'string' && INTENT.some((re) => re.test(m)))
}
