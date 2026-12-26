'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// The electron-builder configuration of the Acira Agentic installer, built from the SAME pipeline as the real product's (packaging/signing-config.cjs createConfig), so it gets:
//   - signing from the environment, exactly as the real product does it (docs/launch/CODE_SIGNING.md): ACIRA_SIGN=azure + AZURE_* + ACIRA_AZURE_*, or CSC_LINK + CSC_KEY_PASSWORD (a certificate file),
//     or ACIRA_SIGN_COMMAND, each with ACIRA_PUBLISHER_NAME. Every exe and dll is signed, and `verifyUpdateCodeSignature` is switched on: an installed copy then refuses an update whose
//     publisher is not the one named here. With no certificate configured the build still works, unsigned (scripts/package-agent.mjs says so loudly).
//   - the Electron fuses (packaging/fuses.cjs AGENT_WINDOWS): RunAsNode and NODE_OPTIONS off, cookie encryption on, the app loaded only from app.asar (never from a folder next to it).
//   - the AGENTIC identity (a separate app that shares no name Windows can see with Acira Browser) and NO update host of the real product: the founder's feed is added on the command line
//     (--feed / packaging/agent-feed.json / "feedUrl" in the public config).
// plus what only this build has: the public cloud config (desktop/agent/cloud-config.json, see desktop/agent/public-config.cjs) goes INTO app.asar when it exists and is secret-free, and the
// licence and notices go into resources/legal. packaging/electron-builder-agent.cjs is `createAgentConfig(process.env)`: what `electron-builder --config` loads.
const fs = require('node:fs');
const path = require('node:path');
const { createConfig, signingMode } = require('./signing-config.cjs');
const { AGENT_WINDOWS } = require('./fuses.cjs');
const publicConfig = require('../desktop/agent/public-config.cjs');

const BROWSER = path.resolve(__dirname, '..');
const CLOUD_CONFIG_FILE = path.join(BROWSER, 'desktop', 'agent', 'cloud-config.json');
const CLOUD_CONFIG_EXCLUDE = '!desktop/agent/cloud-config.json';
// createConfig wants a release target to build its (real-product) "publish" block from; the agentic identity deletes that block again. This stand-in never leaves the function, so the real
// product's update host (packaging/release-target.json) is not even read.
const NO_TARGET = Object.freeze({ provider: 'generic', url: 'https://agent-build.invalid/' });

/** What is at the public config path: {present, parsed, problems[], warnings[], missing[], text}. A file that is not valid JSON has the one problem saying so. */
function readCloudConfig(file = CLOUD_CONFIG_FILE) {
  if (!fs.existsSync(file)) return { present: false, file, problems: [], warnings: [], missing: publicConfig.validate({}).missing, parsed: null, text: '' };
  const text = fs.readFileSync(file, 'utf8');
  let parsed = null;
  try { parsed = JSON.parse(text); } catch (e) { return { present: true, file, text, parsed: null, problems: [`not valid JSON (${e.message})`], warnings: [], missing: [] }; }
  const result = publicConfig.validate(parsed, { shipping: true });
  return { present: true, file, text, parsed, problems: publicConfig.describe(result), warnings: result.warnings.map((w) => `${w.field}: ${w.message}`), missing: result.missing };
}

/** The legal files that go to resources/legal (shown by Settings > About, and sitting in the install folder for anyone to open). */
const LEGAL_RESOURCES = Object.freeze([
  { from: 'LICENSE', to: 'legal/LICENSE-AGPL-3.0.txt' },
  { from: 'THIRD_PARTY_NOTICES.md', to: 'legal/THIRD_PARTY_NOTICES.md' },
  { from: 'packaging/legal/SOURCE.txt', to: 'legal/SOURCE.txt' },
  { from: 'packaging/LICENSE.NSIS.txt', to: 'legal/LICENSE.NSIS.txt' },
]);

/** The coding-agent adapters (Claude Code, Codex) that run in Electron's utilityProcess, as plain files NEXT TO app.asar (not inside it): staged by packages/agent-core/scripts/stage-acp-adapters.mjs from committed
 * lockfiles into build/acp-adapters (package-agent.mjs runs it when missing or older than the lockfiles). The app finds <resources>/acp-adapters/manifest.json (acp/service.ts locateBundledAdapters). */
const ACP_ADAPTERS_RESOURCE = Object.freeze({ from: 'build/acp-adapters', to: 'acp-adapters' });

/** The public config this build ships: desktop/agent/cloud-config.json, or the file ACIRA_AGENT_CLOUD_CONFIG names (a rehearsal with another file that is named cloud-config.json; the repository's own stays untouched). */
function cloudConfigPath(env = process.env) {
  const other = String((env && env.ACIRA_AGENT_CLOUD_CONFIG) || '').trim();
  if (!other) return CLOUD_CONFIG_FILE;
  if (path.basename(other).toLowerCase() !== 'cloud-config.json') throw new Error('ACIRA_AGENT_CLOUD_CONFIG must name a file called cloud-config.json.');
  return path.resolve(other);
}

function createAgentConfig(env = process.env, { cloudConfigFile = cloudConfigPath(env) } = {}) {
  const config = createConfig({ ...env, ACIRA_BUILD_IDENTITY: 'agentic' }, NO_TARGET);
  config.electronFuses = { ...AGENT_WINDOWS };
  // The installed app's version carries the agentic build number (`<browser release>-agentic.<n>`) so the updater can order builds of one browser release; the SOURCE package.json keeps the
  // browser's own version, and the user agent strips the suffix again (browser-services/user-agent.cjs): a website never sees it.
  config.extraMetadata = { ...(config.extraMetadata || {}), version: require('../desktop/agent/build-version.cjs').agenticVersion(require('../package.json').version) };
  config.afterPack = path.join(__dirname, 'agent-after-pack.cjs'); // signs resources/acira-verify.exe, which electron-builder leaves alone
  config.extraResources = [...(config.extraResources || []), ...LEGAL_RESOURCES.map((entry) => ({ ...entry })), { ...ACP_ADAPTERS_RESOURCE }];
  const cloud = readCloudConfig(cloudConfigFile);
  if (cloud.present) {
    if (cloud.problems.length) throw new Error(`${cloudConfigFile} cannot be shipped:\n  ${cloud.problems.join('\n  ')}\nIt may hold public values only (see desktop/agent/cloud-config.example.json).`);
    if (path.resolve(cloudConfigFile) === CLOUD_CONFIG_FILE) config.files = (config.files || []).filter((pattern) => pattern !== CLOUD_CONFIG_EXCLUDE); // the file goes into app.asar; every other build keeps excluding it
    else config.files = [...(config.files || []), { from: path.dirname(path.resolve(cloudConfigFile)), to: 'desktop/agent', filter: ['cloud-config.json'] }]; // another file, same place inside app.asar
  }
  return config;
}

module.exports = { createAgentConfig, readCloudConfig, cloudConfigPath, signingMode, CLOUD_CONFIG_FILE, CLOUD_CONFIG_EXCLUDE, LEGAL_RESOURCES, ACP_ADAPTERS_RESOURCE, NO_TARGET };
