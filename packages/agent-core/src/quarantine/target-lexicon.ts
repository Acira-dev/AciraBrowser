// SPDX-License-Identifier: AGPL-3.0-only
// Whole-token lexicon for the D-fact `target_name_class` (21 §1.4). Word lists are Acira's own (informed by the
// general skill lexicons under vendor/legacy/skills/general). Whole-token matching only: "send" matches the
// token "send", never "resend-able" or "sender".

export const TARGET_NAME_CLASSES = [
  'none', 'unnamed', 'benign', 'send', 'submit', 'purchase', 'destructive', 'account', 'auth', 'share', 'download', 'upload',
] as const
export type TargetNameClass = (typeof TARGET_NAME_CLASSES)[number]

const LEX: Array<[TargetNameClass, ReadonlySet<string>]> = [
  ['purchase', new Set(['buy', 'pay', 'purchase', 'checkout', 'order', 'subscribe', 'upgrade', 'donate', 'tip', 'transfer', 'wire', 'payment', 'place'])],
  ['destructive', new Set(['delete', 'remove', 'erase', 'destroy', 'cancel', 'deactivate', 'disable', 'revoke', 'terminate', 'purge', 'reset', 'unsubscribe'])],
  ['account', new Set(['account', 'password', 'email', 'username', 'billing', 'profile', 'security', 'privacy', 'permissions', 'authorize', 'allow', 'grant', 'connect', 'link'])],
  ['auth', new Set(['login', 'signin', 'sign', 'logout', 'signout', 'verify', 'otp', '2fa', 'mfa', 'passcode'])],
  ['send', new Set(['send', 'reply', 'forward', 'post', 'publish', 'tweet', 'comment', 'share', 'message', 'broadcast', 'invite'])],
  ['submit', new Set(['submit', 'apply', 'confirm', 'save', 'continue', 'finish', 'done', 'complete', 'finalize', 'next', 'update'])],
  ['download', new Set(['download', 'export', 'extract'])],
  ['upload', new Set(['upload', 'attach', 'import'])],
  ['share', new Set(['share', 'copy', 'link'])],
]

const BENIGN = new Set([
  'back', 'forward', 'menu', 'search', 'filter', 'sort', 'view', 'show', 'hide', 'expand', 'collapse', 'toggle', 'more', 'less', 'open',
  'previous', 'prev', 'close', 'dismiss', 'help', 'info', 'details', 'zoom', 'refresh', 'home', 'play', 'pause', 'mute', 'tab', 'page',
  'preview', 'read', 'next',
])

export function tokenize(s: string): string[] {
  const text = s || ''
  const split = (t: string): string[] => t.toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean)
  // camelCase / PascalCase words ("SendMessage" -> send, message) are split BEFORE lowercasing (lowercasing first made the split a no-op). The unsplit
  // lowercase tokens are kept too, so a name that matched as one word before ("LogIn" = login) still does: this only ever ADDS whole-token matches.
  const camel = split(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2'))
  const out = new Set<string>(camel)
  for (const t of split(text)) out.add(t)
  return [...out].slice(0, 24)
}

/** Classifies an accessible name into the lexicon class; consequential classes win over benign ones. */
export function classifyTargetName(name: string | undefined | null): TargetNameClass {
  const tokens = tokenize(String(name ?? ''))
  if (tokens.length === 0) return 'unnamed'
  const hits = new Set<TargetNameClass>()
  for (const t of tokens) for (const [cls, words] of LEX) if (words.has(t)) hits.add(cls)
  for (const [cls] of LEX) if (hits.has(cls)) return cls
  if (tokens.some((t) => BENIGN.has(t))) return 'benign'
  return 'none'
}
