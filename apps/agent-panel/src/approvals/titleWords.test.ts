// SPDX-License-Identifier: AGPL-3.0-only
// A question's title is in the person's language, with the name in it: "Upload report.pdf", "Download data.csv", "Open shop.example", "Choose …" and "Press …" were written in the code, in English, in every language; and the
// account question said "on mail.com" in the middle of a German sentence.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const at = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8')
const LANGS = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'it', 'ja', 'ko', 'pt-BR', 'ru', 'tr', 'zh-CN']
const words = (l: string): Record<string, string> => JSON.parse(at(`../../../../src/i18n/${l}.json`)) as Record<string, string>
const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (_m, k: string) => v[k] ?? '').trim()

describe('titles in the person\'s language', () => {
  it('no title is written in the code', () => {
    expect(at('./templates.ts')).not.toMatch(/title = [`'"]|\? `Press /)
    expect(at('../features/accounts/ConsentCard.tsx')).not.toMatch(/` on \$\{/)
  })
  it.each(LANGS)('%s: every title carries the name, and only English says it in English', (l) => {
    const w = words(l), en = words('en')
    for (const k of ['uploadNamed', 'downloadNamed', 'openNamed', 'chooseNamed', 'pressNamed'].map((x) => `pn.approvals.templates.${x}`)) {
      expect(w[k], k).toContain('{name}')
      if (l !== 'en') expect(w[k], k).not.toBe(en[k])
    }
  })
  it('the account question reads as one sentence, the site where the language puts it', () => {
    const ask = (l: string): string => { const w = words(l); return fill(w['pn.accounts.ConsentCard.useYourAccount']!, { targetName: 'Work', join: ` ${fill(w['rl.s.on']!, { host: 'mail.com' })}` }) }
    expect(ask('en')).toBe('Use your Work account on mail.com?')
    expect(ask('de')).toBe('Ihr Work-Konto auf mail.com verwenden?')
    expect(ask('ja')).toBe('mail.com で Work のアカウントを使用しますか？')
    expect(ask('ko')).toBe('mail.com에서 Work 계정을 사용할까요?')
    expect(ask('zh-CN')).toBe('在 mail.com 上 使用你的 Work 账号？')
  })
})
