'use strict';
// Where the optional anonymous usage message goes: Acira Cloud's `usage` function (the public build's usage counts; docs/launch/METRICS.md). The address is no longer a constant: it is asked from
// the signed address list each time (endpoints.cjs, service `usage`; the built-in answer is packaging/endpoints.services.json). While it is empty nothing can be sent even if the person turned the
// setting on. This is an address, never a key: the client holds no secret. (The Windows uninstaller runs without the app: the app writes the address in use into the head of metrics.json, metrics.cjs.)
const endpoints = require('./endpoints.cjs');

module.exports = { get endpoint() { return endpoints.get('usage'); } };
