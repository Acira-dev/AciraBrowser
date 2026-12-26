import { describe, expect, test } from 'vitest'
import { classifyHumanCheck, type HumanCheckSignals } from '../../src/cdp/human-check'

const base = (over: Partial<HumanCheckSignals> = {}): HumanCheckSignals => ({
  title: 'Shop',
  textLength: 5000,
  textHead: 'welcome to our shop. browse products.',
  frames: [],
  scriptVendors: [],
  recaptchaDiv: { count: 0, visible: 0, invisible: 0 },
  hcaptchaDiv: { count: 0, visible: 0, invisible: 0 },
  turnstileDiv: { count: 0, visible: 0 },
  geetestVisible: false,
  awsVisible: false,
  arkoseVisible: false,
  responses: {
    recaptcha: { present: false, filled: false },
    hcaptcha: { present: false, filled: false },
    turnstile: { present: false, filled: false },
    geetest: { present: false, filled: false },
    aws: { present: false, filled: false },
  },
  globals: { recaptchaClients: 0, turnstile: false, geetest: false, awsWaf: false, arkose: false, goku: false, cfChlOpt: false },
  recaptchaRenderKey: false,
  recaptchaBadge: false,
  cfChallengeScript: false,
  captchaImages: 0,
  captchaInputs: 0,
  ...over,
})

const kinds = (s: HumanCheckSignals) => classifyHumanCheck(s).findings.map((f) => `${f.kind}:${f.state}`)

describe('classifyHumanCheck', () => {
  test('a normal page has nothing', () => {
    expect(classifyHumanCheck(base())).toEqual({ detected: false, blocking: false, findings: [], hint: '' })
  })

  test('reCAPTCHA v2 checkbox: visible wrapper => active + blocking, with a "do not solve" hint', () => {
    const r = classifyHumanCheck(base({ recaptchaDiv: { count: 1, visible: 1, invisible: 0 }, responses: { ...base().responses, recaptcha: { present: true, filled: false } } }))
    expect(r.findings).toEqual([{ kind: 'recaptcha_v2', state: 'active' }])
    expect(r.blocking).toBe(true)
    expect(r.hint).toMatch(/Do not try to solve or bypass/)
  })

  test('reCAPTCHA v2 solved (token present) => passed, not blocking', () => {
    const r = classifyHumanCheck(base({ recaptchaDiv: { count: 1, visible: 1, invisible: 0 }, responses: { ...base().responses, recaptcha: { present: true, filled: true } } }))
    expect(r.findings).toEqual([{ kind: 'recaptcha_v2', state: 'passed' }])
    expect(r.blocking).toBe(false)
  })

  test('reCAPTCHA challenge popup (visible bframe) is active even without a wrapper', () => {
    expect(kinds(base({ frames: [{ vendor: 'recaptcha', visible: true, invisible: false, path: '/recaptcha/api2/bframe' }] }))).toEqual(['recaptcha_v2:active'])
  })

  test('invisible reCAPTCHA (data-size=invisible) and v3 badge/render key are background only', () => {
    expect(kinds(base({ recaptchaDiv: { count: 1, visible: 0, invisible: 1 } }))).toEqual(['recaptcha_v2:widget_only'])
    const v3 = classifyHumanCheck(base({ recaptchaRenderKey: true, recaptchaBadge: true, frames: [{ vendor: 'recaptcha', visible: true, invisible: true, path: '/recaptcha/api2/anchor' }] }))
    expect(v3.findings).toEqual([{ kind: 'recaptcha_v3', state: 'widget_only' }])
    expect(v3.detected).toBe(true)
    expect(v3.blocking).toBe(false)
  })

  test('hCaptcha, Turnstile, Arkose, GeeTest, AWS WAF', () => {
    expect(kinds(base({ hcaptchaDiv: { count: 1, visible: 1, invisible: 0 } }))).toEqual(['hcaptcha:active'])
    expect(kinds(base({ frames: [{ vendor: 'hcaptcha', visible: true, invisible: false, path: '/captcha/v1/x/static/hcaptcha.html' }] }))).toEqual(['hcaptcha:active'])
    expect(kinds(base({ turnstileDiv: { count: 1, visible: 1 } }))).toEqual(['turnstile:active'])
    expect(kinds(base({ turnstileDiv: { count: 1, visible: 1 }, responses: { ...base().responses, turnstile: { present: true, filled: true } } }))).toEqual(['turnstile:passed'])
    expect(kinds(base({ globals: { ...base().globals, turnstile: true } }))).toEqual(['turnstile:widget_only'])
    expect(kinds(base({ arkoseVisible: true }))).toEqual(['arkose:active'])
    expect(kinds(base({ frames: [{ vendor: 'arkose', visible: true, invisible: false, path: '/v2/x/enforcement' }] }))).toEqual(['arkose:active'])
    expect(kinds(base({ geetestVisible: true }))).toEqual(['geetest:active'])
    expect(kinds(base({ globals: { ...base().globals, geetest: true } }))).toEqual(['geetest:widget_only'])
    expect(kinds(base({ awsVisible: true }))).toEqual(['aws_waf:active'])
    expect(kinds(base({ globals: { ...base().globals, goku: true } }))).toEqual(['aws_waf:widget_only'])
  })

  test('image captcha needs an image and an input; text captcha needs the wording', () => {
    expect(kinds(base({ captchaImages: 1, captchaInputs: 1 }))).toEqual(['image_captcha:active'])
    expect(kinds(base({ captchaImages: 1 }))).toEqual([])
    expect(kinds(base({ captchaInputs: 1, textHead: 'please type the characters you see below' }))).toEqual(['text_captcha:active'])
    expect(kinds(base({ captchaInputs: 1 }))).toEqual([])
  })

  test('Cloudflare interstitial: challenge script, or cf options + title/wording', () => {
    expect(kinds(base({ cfChallengeScript: true }))).toEqual(['cloudflare_challenge:active'])
    expect(kinds(base({ title: 'Just a moment...', textLength: 200, textHead: 'verify you are human by completing the action below.', globals: { ...base().globals, cfChlOpt: true } }))).toEqual(['cloudflare_challenge:active'])
    // bot-management background script alone (cf options on an ordinary page) is not a wall
    expect(kinds(base({ globals: { ...base().globals, cfChlOpt: true } }))).toEqual([])
  })

  test('unknown "verify you are human" pages are caught when short or in the first screenful', () => {
    expect(kinds(base({ title: 'Access check', textLength: 300, textHead: 'please verify you are a human to continue' }))).toEqual(['unknown_human_check:active'])
    expect(kinds(base({ textLength: 9000, textHead: `${'x'.repeat(100)} are you a robot? ${'y'.repeat(300)}` }))).toEqual(['unknown_human_check:active'])
    // an article that only mentions captchas deep in a long page is ignored
    expect(kinds(base({ textLength: 9000, textHead: `${'lorem ipsum '.repeat(80)} not a robot ` }))).toEqual([])
  })

  test('R101 RA-3: the bot wall of a big shop (Robot or human?, press and hold) is a human check; a page that says human in passing is not', () => {
    expect(kinds(base({ title: 'Robot or human?', textLength: 180, textHead: 'robot or human? activate and hold the button to confirm that you’re human. thank you!' }))).toEqual(['unknown_human_check:active'])
    expect(kinds(base({ textLength: 200, textHead: 'press & hold to confirm you are a human' }))).toEqual(['unknown_human_check:active'])
    expect(kinds(base({ textLength: 9000, textHead: `${'lorem ipsum '.repeat(80)} the human body is amazing ` }))).toEqual([])
  })

  test('other languages', () => {
    expect(kinds(base({ textLength: 200, textHead: 'vérifiez que vous êtes un humain' }))).toEqual(['unknown_human_check:active'])
    expect(kinds(base({ textLength: 200, textHead: '请完成安全验证' }))).toEqual(['unknown_human_check:active'])
  })

  test('multiple findings: blocking when any is active; hint lists the blocking ones', () => {
    const r = classifyHumanCheck(base({ recaptchaRenderKey: true, hcaptchaDiv: { count: 1, visible: 1, invisible: 0 } }))
    expect(r.findings.map((f) => f.kind).sort()).toEqual(['hcaptcha', 'recaptcha_v3'])
    expect(r.blocking).toBe(true)
    expect(r.hint).toMatch(/hCaptcha/)
    expect(r.hint).not.toMatch(/reCAPTCHA v3/)
  })

  test('detection never prescribes solving: every active hint says to hand the tab to the user', () => {
    for (const s of [base({ awsVisible: true }), base({ geetestVisible: true }), base({ arkoseVisible: true }), base({ cfChallengeScript: true })]) {
      expect(classifyHumanCheck(s).hint).toMatch(/hand the tab to the user/)
    }
  })

  test('HUNT2-BROWSE H1: a box that is a form field under a long page (inline) is present but never a wall; the same box in the way still is', () => {
    const resp = { ...base().responses, recaptcha: { present: true, filled: false } }
    const inline = classifyHumanCheck(base({ recaptchaDiv: { count: 1, visible: 0, invisible: 0, inline: 1 }, responses: resp }))
    expect(inline.findings).toEqual([{ kind: 'recaptcha_v2', state: 'widget_only' }])
    expect(inline.blocking).toBe(false)
    expect(inline.hint).toMatch(/does not stop you reading the page/)
    expect(inline.hint).toMatch(/Never try to solve it/)
    expect(kinds(base({ hcaptchaDiv: { count: 1, visible: 0, invisible: 0, inline: 1 } }))).toEqual(['hcaptcha:widget_only'])
    expect(kinds(base({ turnstileDiv: { count: 1, visible: 0, inline: 1 } }))).toEqual(['turnstile:widget_only'])
    // in the way (a short page, or a fixed layer / dialog: the page script counts those as `visible`) is the wall it always was
    for (const walled of [base({ recaptchaDiv: { count: 1, visible: 1, invisible: 0, inline: 0 } }), base({ hcaptchaDiv: { count: 1, visible: 1, invisible: 0, inline: 0 } }), base({ turnstileDiv: { count: 1, visible: 1, inline: 0 } })]) {
      expect(classifyHumanCheck(walled).blocking).toBe(true)
    }
    // a box in the way next to one that is only a form field: still blocking, and the hint names the one in the way
    const mixed = classifyHumanCheck(base({ recaptchaDiv: { count: 1, visible: 0, invisible: 0, inline: 1 }, turnstileDiv: { count: 1, visible: 1, inline: 0 } }))
    expect(mixed.blocking).toBe(true)
    expect(mixed.hint).toMatch(/Turnstile/)
  })
})
