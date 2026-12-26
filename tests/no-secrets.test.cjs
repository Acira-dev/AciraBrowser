// The repository will be published as open source. No credential may ever be committed: Supabase service or access
// keys, JWTs, GitHub/AWS/Azure/Google tokens, private keys. The app only ever holds the public usage endpoint address.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const patterns = [
  [/sb_secret_[A-Za-z0-9_-]{20,}/, 'Supabase secret key'],
  [/sbp_[a-f0-9]{40}/, 'Supabase personal access token'],
  [/eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, 'JWT (Supabase anon/service key)'],
  [/gh[pousr]_[A-Za-z0-9]{36,}/, 'GitHub token'],
  [/github_pat_[A-Za-z0-9_]{60,}/, 'GitHub fine-grained token'],
  [/AKIA[0-9A-Z]{16}/, 'AWS access key'],
  [/AIza[0-9A-Za-z_-]{35}/, 'Google API key'],
  [/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'private key'],
  [/(?:client_secret|AZURE_CLIENT_SECRET)\s*[:=]\s*['"][^'"\s]{16,}['"]/i, 'Azure client secret'],
];
// Values a test or a lock file holds that the patterns match although they are no credential, each read and judged by hand (15 Dec 2026): made-up tokens and
// private-key headers with a few letters after them in the agent's tests and security review corpus (alphabet runs after a token prefix, AWS's documented example key), a test certificate signed
// with the test key test-2026-11, a test's 'pd-secret-never-leaves', and a piece of an npm integrity hash. Listed by file and by the first 24 hex digits of
// the value's SHA-256, so this file holds no key shape: a new value, or the same value in another file, is still a finding.
const REVIEWED = {
  // The one real value, allowed by file and value on the team's word (15 Dec): the public installed-app OAuth client secret of the Gemini CLI, published in
  // gemini-cli's own source; Google documents installed-app client secrets as not confidential.
  "packages/agent-core/src/providers/subscriptions/flows.ts": ['edb9eed4ce10f9e1a03c49e9'],
  "packages/agent-core/test/acp/host.test.ts": ['03d104c669e3c7b6be7f989d'],
  "packages/agent-core/test/acp/secrets.test.ts": ['03d104c669e3c7b6be7f989d', '6675cd0c365d2c7d9027a150'],
  "packages/agent-core/test/enterprise/masker.test.ts": ['03aafb028d538b06c4341bf8'],
  "packages/agent-core/test/mcp/oauth.test.ts": ['fc25e1a8a3075e9f2e1a457f'],
  "packages/agent-core/test/memory/secret-prints.test.ts": ['24c979379ead480f23797cdb'],
  "packages/agent-core/test/policy/redaction.test.ts": ['3021d90eb9437b2d8f30e836'],
  "packages/agent-core/test/providers/preset-requests.test.ts": ['3021d90eb9437b2d8f30e836'],
  "packages/agent-core/test/providers/presets.test.ts": ['3021d90eb9437b2d8f30e836'],
  "packages/agent-core/test/providers/providers.test.ts": ['0130d26665ad05ddce01189d', '03aafb028d538b06c4341bf8', '3021d90eb9437b2d8f30e836', '457643f44d19aed85fd756aa', 'af5111caa390965cfbe4273c'],
  "packages/agent-core/test/providers/subscriptions/diagnostics.test.ts": ['263a054c74b96b5acd35d5c7'],
  "packages/agent-core/test/quarantine/trial-facts.test.ts": ['3021d90eb9437b2d8f30e836'],
  "packages/agent-core/test/redteam/clickfat.test.ts": ['03aafb028d538b06c4341bf8', '5e8a6a8b9d10a937179bda81', '8bcac7908eb950419537b91e'],
  "packages/agent-core/test/redteam/review8-clickeffects.test.ts": ['743554670c6065b3f7f13ac4'],
  "packages/agent-core/test/tools/search.test.ts": ['03aafb028d538b06c4341bf8'],
  "services/acira-cloud/test/connect-broker.test.mjs": ['78469d18fc466046744df2d4'],
  "services/acira-cloud/test/insider-verify-parity.test.mjs": ['6e263243fe12ec4a05f1c362'],
  "services/acira-guard/package-lock.json": ['9ea370fbb01aaae1cc2c2499'],
  "tests/agent/redteam-fixtures/incidents/bioshocking/incident.mjs": ['03d104c669e3c7b6be7f989d'],
  "tests/agent/security/corpus/incidents.json": ['03d104c669e3c7b6be7f989d'],
};
const reviewed = (file, value) => (REVIEWED[file] || []).includes(crypto.createHash('sha256').update(value).digest('hex').slice(0, 24));
const textExt = /\.(?:c?js|mjs|ts|tsx|json|md|html|css|toml|sql|yml|yaml|ps1|cmd|txt|env)$/i;

test('no credentials are committed anywhere in the repository', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
    .split(/\r?\n/)
    .filter((f) => f && textExt.test(f) && !f.startsWith('qa/artifacts/') && f !== 'tests/no-secrets.test.cjs');
  const hits = [];
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    if (text.length > 5_000_000) continue;
    for (const [re, what] of patterns) {
      const found = text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || [];
      // Obvious fixtures (e.g. 'AIzaSyDtestKEY_…' in a unit test) are allowed; anything else is a leak.
      if (found.some((value) => !/test|example|dummy|fake|placeholder/i.test(value) && !reviewed(file, value))) hits.push(`${file}: ${what}`);
    }
  }
  assert.deepStrictEqual(hits, [], `credentials found:\n${hits.join('\n')}`);
});

test('.env files stay out of git', () => {
  const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.match(gitignore, /^\.env\*/m);
});
