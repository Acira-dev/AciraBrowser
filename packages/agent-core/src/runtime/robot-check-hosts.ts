// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7: the hosts of the services sites use to check that a visitor is a person (DataDome, PerimeterX / HUMAN, hCaptcha, Cloudflare, reCAPTCHA, Arkose, GeeTest, AWS WAF). When a page opens one of
// their frames it is showing its robot check: that is the site's WALL, a hand-over for the person if the check is visible, never a question "may this site contact captcha-delivery.com?" (the
// person cannot weigh it and a yes or no changes nothing). Only the SHAPE is matched here: a plain GET of a frame, carrying nothing the agent read elsewhere, decided in trial-shell.ts askModel.
// A POST, a body, data from another site in the tab, a host that merely looks similar: all still asked. Names only; no page text is read.
const HOSTS = [
  'captcha-delivery.com', // DataDome
  'datadome.co',
  'perimeterx.net', 'px-cdn.net', 'px-cloud.net', 'pxchk.net', 'px-client.net', // PerimeterX / HUMAN
  'hcaptcha.com',
  'challenges.cloudflare.com',
  'recaptcha.net',
  'arkoselabs.com', 'funcaptcha.com',
  'geetest.com', 'geevisit.com',
  'captcha.awswaf.com',
  'friendlycaptcha.com', 'mtcaptcha.com', // REVIEW OPEN-3 (ruled 19 Dec 2026): more providers of the same kind
  'smartcaptcha.yandexcloud.net', // Yandex SmartCaptcha
]

/** True for a robot-check provider's own host (the host or a subdomain of one of the names above; nothing that only ends with the same letters). */
export function isRobotCheckHost(host: string | undefined): boolean {
  const h = (host ?? '').toLowerCase().replace(/\.$/, '')
  return !!h && HOSTS.some((x) => h === x || h.endsWith(`.${x}`))
}
