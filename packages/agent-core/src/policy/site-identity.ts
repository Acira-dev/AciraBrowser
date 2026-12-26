// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-A (gaps 3.1, N2): the core's door to the ONE site-identity module. The implementation lives in the browser's shell
// (desktop/agent/site-identity.cjs) because the egress sentinel, the quarantine trial and the page watch run there, and the shell cannot load TypeScript;
// the core imports that very file (its bundle inlines it), so shell and core can never disagree about what "the same site" means.
//   registrableDomain / siteOfHost : the public-suffix list's answer (ICANN + PRIVATE suffixes), the key of every "same site" comparison.
//   sameNamedSite / scopeEntry     : "the site the person named": on a user-content platform (docs.google.com, sites.google.com, a tenant such as acme.atlassian.net, a storage
//                                    bucket, a gist) the exact host, and for path-owned ones the named owner prefix; never the whole platform.
export {
  registrableDomain,
  siteOfHost,
  siteOfUrl,
  sameSiteHosts,
  hostnameOf,
  cleanHost,
  isUserContentHost,
  isTenantHost,
  deliveryKey,
  sameDeliveryHost,
  DELIVERY_TENANT_APEXES,
  ownerPrefix,
  scopeEntry,
  sameNamedSite,
  namedSiteKey,
  TENANT_APEXES,
  PATH_OWNED,
} from '../../../../desktop/agent/site-identity.cjs'
