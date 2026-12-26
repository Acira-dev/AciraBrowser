'use strict';
// The public keys that Acira trusts for the signed address list (endpoints.cjs). A file that is not signed by one of them is ignored whole.
// An entry is {id, key}: id is the `keyId` the file names, key is the Ed25519 PUBLIC key as 32 raw bytes in base64 (the private key never comes near this repository).
// Two ship at the public launch: the primary `endpoints-2026-11` and an offline backup `endpoints-backup-2026-11` (FULL-PLAN-beta14-public.md Part 13.5).
//
// EMPTY ON PURPOSE for now: the founders make the two key pairs. Until a public half is pasted here nothing fetched is ever trusted (a file could not be verified), so no fetch is
// made at all and the built-in list (packaging/endpoints.services.json) is used. Same arrangement as billboard-keys.cjs.
// Tests never use this list: they pass a throw-away test key (tests/endpoints.test.cjs); a test profile never fetches.
const PRODUCTION_KEYS = Object.freeze([]);

module.exports = { PRODUCTION_KEYS };
