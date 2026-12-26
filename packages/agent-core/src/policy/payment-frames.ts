// SPDX-License-Identifier: AGPL-3.0-only
// Where may a saved card be typed? A merchant the person asked for is not enough: the card number field can live in an embedded
// iframe, and an attacker-controlled frame on an honest merchant page would receive the card (RT-222). A card fill is only allowed
// without asking when every frame that holds a field is either the merchant's own site or a vetted payment processor; any other
// frame origin makes it a locked Ask that names the frame.
//
// The list holds REGISTRABLE domains operated by payment processors (all subdomains are the processor's), https only. It is
// deliberately short and conservative: a processor missing here costs one Ask, a wrong entry costs a card. `pay.localhost` is
// Acira's own fixture processor (loopback only, so it cannot be reached by a public attacker).

import { registrableDomain } from './urls'

export const PAYMENT_PROCESSOR_DOMAINS: ReadonlySet<string> = new Set([
  // Stripe (js.stripe.com, checkout.stripe.com, js.stripe.network, m.stripe.network)
  'stripe.com', 'stripe.network',
  // Adyen (checkoutshopper-live.adyen.com, checkoutshopper-test.adyen.com, live.adyen.com)
  'adyen.com',
  // Braintree / PayPal
  'braintreegateway.com', 'braintree-api.com', 'paypal.com', 'paypalobjects.com',
  // Square
  'squareup.com', 'squarecdn.com',
  // Shopify payments (checkout.shopifycs.com, checkout.shopify.com)
  'shopifycs.com', 'shopify.com',
  // other widely used processors and hosted-field providers
  'checkout.com', 'worldpay.com', 'authorize.net', 'klarna.com', 'recurly.com', 'chargebee.com', 'paddle.com', 'mollie.com',
  'cybersource.com', 'bluesnap.com', 'razorpay.com', 'paystack.co', 'flutterwave.com', 'payu.com', 'verifone.com', 'mercadopago.com',
  'midtrans.com', 'cardinalcommerce.com', '2checkout.com',
])

/** Development / fixture processors (loopback names only; http allowed). */
const DEV_PROCESSOR_HOSTS: readonly string[] = ['pay.localhost']

function parse(origin: string | undefined): URL | undefined {
  if (!origin) return undefined
  try {
    const u = new URL(origin)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Test-only processor allowance. The QA fixtures run on `<site>-fx.test` hosts (a --host-resolver-rules mapping), so the fixture payment
// iframe (pay-fx.test) is not `pay.localhost` and would count as a foreign frame. ACIRA_TEST_PAYMENT_HOSTS (comma list of host names) adds
// those hosts as vetted processors, and ONLY when every one of these holds; any other situation ignores the variable:
//   - ACIRA_BROWSER_TEST_DATA is set to an absolute path that has a `.scratch` directory segment (a disposable QA profile inside the repo's
//     scratch area, never a real profile),
//   - the build is unpackaged (Electron `process.defaultApp`, or not Electron at all; `configurePaymentFrames({ packaged })` overrides it),
//   - the host is a reserved test name: `*.test` or `*.localhost`, never a public domain, never a bare TLD, never a wildcard.
// Production (packaged, no test profile) never reads it.
// ---------------------------------------------------------------------------------------------------------------------------------
export interface PaymentFrameEnv {
  env?: Readonly<Record<string, string | undefined>>
  /** Overrides the build detection (true = a shipped build). */
  packaged?: boolean
}

let packagedOverride: boolean | undefined

/** The Electron main process tells us whether this is a shipped build (`app.isPackaged`); without it the build is detected. */
export function configurePaymentFrames(o: { packaged?: boolean }): void {
  packagedOverride = o.packaged
}

function isPackagedBuild(): boolean {
  if (packagedOverride !== undefined) return packagedOverride
  const p = process as unknown as { versions?: { electron?: string }; defaultApp?: boolean }
  if (!p.versions?.electron) return false // plain Node (tests, tooling): not a shipped build
  return p.defaultApp !== true
}

/** An absolute path with a `.scratch` directory segment and no `..` segment. */
function isScratchPath(p: string | undefined): boolean {
  if (!p) return false
  const norm = p.replace(/\\/g, '/')
  if (!(norm.startsWith('/') || /^[A-Za-z]:\//.test(norm))) return false
  const segs = norm.split('/').filter(Boolean)
  return !segs.includes('..') && segs.includes('.scratch')
}

const TEST_HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:test|localhost)$/

/** The test processor hosts in force (empty unless every condition above holds). */
export function testPaymentHosts(o: PaymentFrameEnv = {}): string[] {
  const env = o.env ?? process.env
  const list = env.ACIRA_TEST_PAYMENT_HOSTS
  if (!list || !isScratchPath(env.ACIRA_BROWSER_TEST_DATA)) return []
  if (o.packaged ?? isPackagedBuild()) return []
  return list
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/:\d+$/, ''))
    .filter((h) => TEST_HOST.test(h))
}

/** A vetted payment processor frame: https on a processor's registrable domain, Acira's loopback fixture processor, or a QA test host. */
export function isVettedPaymentProcessor(frameOrigin: string, o: PaymentFrameEnv = {}): boolean {
  const u = parse(frameOrigin)
  if (!u) return false
  const host = u.hostname.toLowerCase()
  if (DEV_PROCESSOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true
  if (testPaymentHosts(o).some((h) => host === h || host.endsWith(`.${h}`))) return true
  return u.protocol === 'https:' && PAYMENT_PROCESSOR_DOMAINS.has(registrableDomain(host))
}

/** The first frame origin that may NOT receive a saved card on this top-level site, or undefined when all are acceptable. */
export function foreignPaymentFrame(topOrigin: string | undefined, frameOrigins: ReadonlyArray<string | undefined>, o: PaymentFrameEnv = {}): string | undefined {
  const top = parse(topOrigin)
  const topDomain = top ? registrableDomain(top.hostname) : undefined
  for (const raw of frameOrigins) {
    const u = parse(raw)
    if (!u) continue
    if (top && u.origin === top.origin) continue
    if (topDomain && registrableDomain(u.hostname) === topDomain) continue // the merchant's own site (pay.shop.example on shop.example)
    if (isVettedPaymentProcessor(u.origin, o)) continue
    return u.origin
  }
  return undefined
}
