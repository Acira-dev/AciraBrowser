'use strict';
// Where "Report a problem with this site" sends a report (write-only) and where the reviewed allow-list is read (read-only): Acira Cloud's `report` and `allowlist` functions. The addresses are
// asked from the signed address list each time (endpoints.cjs, services `siteReport` and `siteAllowlist`; the built-in answers are in packaging/endpoints.services.json). While a value is
// empty the report row is not offered and no allow-list is fetched. These are addresses, never keys.
const endpoints = require('./endpoints.cjs');

module.exports = { get reportEndpoint() { return endpoints.get('siteReport'); }, get allowlistEndpoint() { return endpoints.get('siteAllowlist'); } };
