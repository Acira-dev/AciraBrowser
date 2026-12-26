// Every generated file of Acira's agent, from source. None of them is committed: run this after a checkout and after changing packages/agent-core,
// apps/agent-panel or src/agentGlow (scripts/agent-dev.mjs and the release builds run it themselves). Nothing is installed or downloaded here.
//   desktop/agent/agent-core.cjs (+ pdf worker, managed policy, MCP bridge)   packages/agent-core
//   desktop/agent/agent-store.cjs                                             packages/agent-core/src/store
//   desktop/agent/glow/{glow.js, light.js, tokens.css}, pill-tokens.json      src/agentGlow and the browser's own style tokens
//   desktop/agent/panel/ and desktop/agent/phone/                             apps/agent-panel
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {isRelease} from '../packages/agent-core/scripts/release-options.mjs';

const here = path.resolve(import.meta.dirname, '..');

/** What a build leaves behind; each must exist afterwards. Paths from the repository root. */
export const AGENT_OUTPUTS = [
  'desktop/agent/agent-core.cjs', 'desktop/agent/agent-core-pdf-worker.cjs', 'desktop/agent/managed-policy.cjs', 'desktop/agent/acira-mcp-bridge.cjs', 'desktop/agent/agent-store.cjs',
  'desktop/agent/glow/glow.js', 'desktop/agent/glow/light.js', 'desktop/agent/glow/tokens.css', 'desktop/agent/pill-tokens.json',
  'desktop/agent/panel/index.html', 'desktop/agent/phone/index.html',
];

/** Generated files the main bundle takes in (desktop/main.cjs's own requires lead to them). */
export const AGENT_BUNDLED = ['desktop/agent/agent-store.cjs', 'desktop/agent/acira-mcp-bridge.cjs', 'desktop/agent/managed-policy.cjs', 'desktop/agent/pill-tokens.json'];
/** Generated files, and the one committed font cut, that a release ships as files of their own: the agent opens them by path once it is on. */
export const AGENT_SHIPPED = [
  'desktop/agent/agent-core.cjs', 'desktop/agent/agent-core-pdf-worker.cjs', 'desktop/agent/panel', 'desktop/agent/phone',
  // MCP5: the bridge is ALSO a file in a release: the program itself runs it from the bundle (`--acira-mcp-bridge`), but the Claude Desktop extension (.mcpb) carries its source, read by path (mcp/ipc.ts, the `script` of discoveryOptions)
  'desktop/agent/acira-mcp-bridge.cjs',
  'desktop/agent/glow/glow.js', 'desktop/agent/glow/light.js', 'desktop/agent/glow/tokens.css', 'desktop/agent/glow/inter-acira.woff2',
];
/** The folders the generated files are made from: a release (built from committed source) refuses to build the agent while any of them differs from HEAD. */
export const AGENT_SOURCE_PATHS = ['packages/agent-core', 'apps/agent-panel', 'src', 'scripts/build-agent.mjs', 'scripts/build-agent-glow.mjs', 'public/fonts', 'desktop/agent/glow/inter-acira.woff2'];

export async function shipAgent(output, {root = here} = {}) {
  // RULED 10 Dec 2026 by the founder: the compiled guard core (Rust to WebAssembly) is not part of the product; the tested TypeScript engines are the only implementation. Only the listed files ship.
  for (const item of AGENT_SHIPPED) await fs.cp(path.join(root, item), path.join(output, item), {recursive: true});
  // MCP5: the build's own check: every shipped file is in the output (a missing bridge file fails the build instead of a feature that quietly says "could not read its bridge program")
  const absent = AGENT_SHIPPED.filter(item => !existsSync(path.join(output, item)));
  if (absent.length) throw new Error('The agent files are missing from the build output: ' + absent.join(', '));
}

/**
 * DEPLOY1: the public cloud config (the account service's address and its public key: how the installed app signs anyone in). It is a build's own file, never in the repository, so the committed-source
 * candidate had no way to carry it and an installed app said "accounts are not set up". Source: the file ACIRA_AGENT_CLOUD_CONFIG names (it must be called cloud-config.json) or
 * desktop/agent/cloud-config.json of the checkout. Absent = nothing is shipped (a development candidate). Present = it must pass the public config's own check for a SHIPPED file (https only, public values
 * only, the address and the key given), or the build stops. The file lands in the candidate, so the candidate's artifact list holds its hash like every other shipped file.
 */
export async function shipCloudConfig(output, {root = here, env = process.env} = {}) {
  const other = String((env && env.ACIRA_AGENT_CLOUD_CONFIG) || '').trim();
  if (other && path.basename(other).toLowerCase() !== 'cloud-config.json') throw new Error('ACIRA_AGENT_CLOUD_CONFIG must name a file called cloud-config.json.');
  const file = other ? path.resolve(other) : path.join(root, 'desktop', 'agent', 'cloud-config.json');
  if (!existsSync(file)) return {shipped: false, file};
  let parsed;
  try { parsed = JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { throw new Error(`${file} is not valid JSON (${error.message}).`); }
  const publicConfig = createRequire(import.meta.url)('../desktop/agent/public-config.cjs');
  const problems = publicConfig.describe(publicConfig.validate(parsed, {shipping: true}));
  if (!parsed || !parsed.url || !parsed.anonKey) problems.push('url and anonKey are required: the app signs in through them');
  if (problems.length) throw new Error(`${file} cannot be shipped (public values only, https only):\n  ${problems.join('\n  ')}`);
  await fs.mkdir(path.join(output, 'desktop', 'agent'), {recursive: true});
  await fs.writeFile(path.join(output, 'desktop', 'agent', 'cloud-config.json'), JSON.stringify(parsed, null, 2) + '\n');
  return {shipped: true, file};
}

export async function buildCommittedAgent({root = here, log} = {}) {
  const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', ...AGENT_SOURCE_PATHS], {cwd: root, encoding: 'utf8'});
  if (status.status !== 0 || status.stdout.trim()) throw new Error('The agent is built from committed source only. Commit or remove first:\n' + (status.stdout || status.stderr).trim());
  await buildAgent({root, log});
}

/**
 * BUILD1: what an earlier DEVELOPMENT build leaves in desktop/agent of the checkout and a RELEASE build never writes: a source map beside a bundle (the release form puts it in output/sourcemaps) and the
 * compiled guard core folder. The release check run on the checkout read them as "a source map ships" and "the compiled guard core ships" (SRV3's three reds). A release build removes them first.
 * Returns the removed paths (relative to the repository).
 */
export async function removeStaleDevFiles({root = here} = {}) {
  const dir = path.join(root, 'desktop', 'agent'), removed = [];
  let names = [];
  try { names = await fs.readdir(dir); } catch { return removed; }
  for (const name of names) {
    if (!name.endsWith('.map') && !/^guard[_-]core/i.test(name)) continue;
    await fs.rm(path.join(dir, name), {recursive: true, force: true});
    removed.push(`desktop/agent/${name}`);
  }
  return removed;
}

export async function buildAgent({root = here, log = text => console.log(`[acira] ${text}`)} = {}) {
  const require = createRequire(path.join(root, 'package.json'));
  if (isRelease()) for (const file of await removeStaleDevFiles({root})) log(`release form: removed ${file} (left by a development build)`);
  const core = path.join(root, 'packages', 'agent-core'), panel = path.join(root, 'apps', 'agent-panel');
  const node = (label, script, args, cwd) => {
    log(label);
    const result = spawnSync(process.execPath, [script, ...args], {cwd, stdio: 'inherit'});
    if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status ?? result.signal}).`);
  };
  node('Building the agent core', path.join(core, 'scripts', 'build.mjs'), [], core);
  {
    log('Building the agent store');
    const {build} = require(require.resolve('esbuild', {paths: [core, root]}));
    await build({
      entryPoints: [path.join(core, 'src', 'store', 'index.ts')], outfile: path.join(root, 'desktop', 'agent', 'agent-store.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'error',
      banner: {js: '// SPDX-License-Identifier: AGPL-3.0-only\n// Generated by scripts/build-agent.mjs from packages/agent-core/src/store. Do not edit.'},
    });
  }
  node("Building the agent's light", path.join(root, 'scripts', 'build-agent-glow.mjs'), [], root);
  const vite = path.join(path.dirname(createRequire(path.join(panel, 'package.json')).resolve('vite/package.json')), 'bin', 'vite.js');
  node('Building the agent panel and the phone page', vite, ['build'], panel);
  const missing = AGENT_OUTPUTS.filter(file => !existsSync(path.join(root, file)));
  if (missing.length) throw new Error('The agent build did not produce: ' + missing.join(', '));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await buildAgent().catch(error => { console.error(`[acira] ${error.message}`); process.exit(1); });
