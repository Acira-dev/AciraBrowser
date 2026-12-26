'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// electron-builder configuration of the Acira Agentic installer (scripts/package-agent.mjs): packaging/agent-config.cjs createAgentConfig(process.env), which is the real product's pipeline
// (packaging/signing-config.cjs createConfig: signing from the environment, verifyUpdateCodeSignature, the Electron fuses) with the AGENTIC identity, no update host of the real product and the
// public cloud config shipped inside app.asar. The update feed (--feed / packaging/agent-feed.json / "feedUrl" of the config) is added by package-agent.mjs on the command line.
// The real product's own release builds keep using packaging/electron-builder.cjs.
// Not part of this tree: packaging/fuses.cjs has no fuse set for the agent line's separate product, so this would build a program under Acira's own identity with no fuses
// at all. Refuse rather than build that: Acira, agent included, is built by the browser's own pipeline (scripts/release-build-*.mjs).
if (!require('./fuses.cjs').AGENT_WINDOWS) throw new Error('The agent\'s separate packaging is not part of this tree: build Acira with the browser\'s own pipeline.');
module.exports = require('./agent-config.cjs').createAgentConfig(process.env);
