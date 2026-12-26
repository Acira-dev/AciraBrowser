'use strict';
// electron-builder entry point: unsigned unless signing environment variables are set (see signing-config.cjs and docs/launch/CODE_SIGNING.md).
// DEPLOY1: the public cloud config (desktop/agent/cloud-config.json, or the file ACIRA_AGENT_CLOUD_CONFIG names) goes INTO app.asar when it exists and is public-only. The candidate (scripts/release-build-head.mjs)
// carries it, but the file list below excludes it (the browser's own build never packs a local, unchecked config), so it is added back as a file set of its own, from the same file the candidate was given.
const path = require('node:path');
const { cloudConfigPath, readCloudConfig } = require('./agent-config.cjs');
const config = require('./signing-config.cjs').createConfig();
const cloudFile = cloudConfigPath(process.env);
const cloud = readCloudConfig(cloudFile);
if (cloud.present) {
  if (cloud.problems.length) throw new Error(`${cloudFile} cannot be shipped:\n  ${cloud.problems.join('\n  ')}\nIt may hold public values only (see desktop/agent/cloud-config.example.json).`);
  config.files = [...(config.files || []), { from: path.dirname(path.resolve(cloudFile)), to: 'desktop/agent', filter: ['cloud-config.json'] }];
}
module.exports = config;
