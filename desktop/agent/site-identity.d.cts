// Types for site-identity.cjs (the one module that says what "the same site" means; the core imports it through packages/agent-core/src/policy/site-identity.ts).
export function registrableDomain(host: string): string
export function siteOfHost(host: string): string
export function siteOfUrl(url: string): string
export function sameSiteHosts(a: string, b: string): boolean
export function hostnameOf(url: string): string
export function cleanHost(host: string): string
export function isUserContentHost(host: string): boolean
export function isTenantHost(host: string): boolean
export function deliveryKey(host: string): string
export function sameDeliveryHost(pageHost: string, requestHost: string): boolean
export const DELIVERY_TENANT_APEXES: ReadonlySet<string>
export function ownerPrefix(host: string, pathname: string): string
export function scopeEntry(value: string | URL): string
export function sameNamedSite(entry: string | URL, url: string | URL): boolean
export function namedSiteKey(value: string | URL): string
export const TENANT_APEXES: ReadonlySet<string>
export const PATH_OWNED: ReadonlyMap<string, RegExp>
