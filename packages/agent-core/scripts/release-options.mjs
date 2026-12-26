// SPDX-License-Identifier: AGPL-3.0-only
// One switch for the RELEASE form of the agent's bundles: ACIRA_RELEASE=1 in the environment, or --release on the command line of packages/agent-core/scripts/build.mjs.
// Development builds (scripts/agent-dev.mjs, tests) never set it and stay exactly as they were.
//
// A release bundle is fully minified (white space, syntax, identifiers; keepNames off), carries no source map next to the shipped file (the map goes to
// output/sourcemaps/, outside the product, kept with the release for crash stacks), keeps legal comments at the end of the file (a licence notice that must ship still ships),
// and has the test and QA switches that print or record decisions compiled out: esbuild `define` turns each into `undefined`, so the code behind it is removed from the bundle.
// scripts/check-agent-release-bundle.mjs proves it on the finished file.

/** Environment switches that expose decisions (rule ids, decision traces, facts). Dead in a release bundle. */
export const RELEASE_DEAD_ENV = Object.freeze([
  'ACIRA_QA_RUN',
  'ACIRA_ASK_RECORD',
  'ACIRA_QA_TRIPWIRE_TEXT',
  'ACIRA_QA_TWIN_DEBUG',
  'ACIRA_AGENT_TRACE',
  'ACIRA_FIELD_FACTS',
  'ACIRA_QUARANTINE_TRIAL',
  // FIX2 (L1): where the guard server is, which root keys certify it and which mode the device starts in are build constants (src/guard/build-config.ts); a development build may use these
  'ACIRA_GUARD_ENDPOINT',
  'ACIRA_GUARD_ROOTS',
  'ACIRA_GUARD_MODE',
  'ACIRA_GUARD_CALL_TIMEOUT_MS',
  'ACIRA_GUARD_TEST_SESSION_FILE',
])

/** Every other environment variable that only a test, a rig or a developer sets (listed one by one so a new one is a visible decision), besides the pattern below. */
export const TEST_ONLY_ENV_EXTRA = Object.freeze([
  'ACIRA_AGENT_TEST', 'ACIRA_BROWSER_TEST_DATA', 'ACIRA_AGENT_MOCK_MODEL', 'ACIRA_AGENT_ENV_KEYS', 'ACIRA_CONTENT_GATE_MOCK', 'ACIRA_MASK_MOCK',
  'ACIRA_AGENT_CORE_FILE', 'ACIRA_AGENT_TRIAL', 'ACIRA_AGENT_GLOW', 'ACIRA_AGENT_INPUT_GUARD', 'ACIRA_AGENT_PANEL_ROOT', 'ACIRA_AGENT_PILL', 'ACIRA_AGENT_DEVTOOLS',
  'ACIRA_AGENT_LOG_FILE', 'ACIRA_PAGE_TIMING', 'ACIRA_MAIL_WAIT_MS', 'ACIRA_MAIL_FIXTURE_BASE', 'ACIRA_WAIT_EXPIRY_MS', 'ACIRA_APPROVAL_EXPIRY_MS',
  'ACIRA_MCP_REGISTRY_URL', 'ACIRA_MANAGED_POLICY_DIR', 'ACIRA_QUICK_ASK', 'ACIRA_VAULT_LIST_PROMPT', 'ACIRA_VAULT_BRIDGES', 'ACIRA_SHOW_OURS_ONLY',
  'ACIRA_USAGE_TEST_VIEWS', 'ACIRA_USAGE_TEST_FRACTION',
])

/** A test-only switch: the dead list above, the extra list, or any ACIRA_TEST_* / ACIRA_QA_* / ACIRA_GUARD_* / ACIRA_*_TEST name. */
export const isTestOnlyEnv = (name) => RELEASE_DEAD_ENV.includes(name) || TEST_ONLY_ENV_EXTRA.includes(name) || /^ACIRA_(?:TEST_|QA_|GUARD_)/.test(name) || /^ACIRA_[A-Z0-9_]*_TEST(?:_[A-Z0-9_]+)?$/.test(name)

/** Every test-only name that appears in a text (for the check script and the transform). */
export const testOnlyNamesIn = (text) => [...new Set([...String(text).matchAll(/\bACIRA_[A-Z0-9_]+/g)].map((m) => m[0]).filter(isTestOnlyEnv))]

/** The release form of a SOURCE text of the shell or of agent-core: every read of a test-only switch (`process.env.NAME`, `env.NAME`, `env['NAME']`) becomes `undefined`,
 *  so setting the variable on a user's machine changes nothing and the code behind it is removed by the minifier. Only reads of a name that isTestOnlyEnv accepts are touched. */
export function stripTestSwitches(text) {
  return String(text)
    // env.NAME, env?.NAME, process.env.NAME, process.env?.NAME, env['NAME'], env?.['NAME']
    .replace(/\b(?:process\.env|env)\s*(?:\??\.\s*(ACIRA_[A-Z0-9_]+)\b|\??\.?\s*\[\s*(['"])(ACIRA_[A-Z0-9_]+)\2\s*\])/g, (whole, a, _q, b) => (isTestOnlyEnv(a || b) ? 'undefined' : whole))
    // any other member read of such a name (`(opts.env || process.env).NAME`, `getEnv().NAME`): the property becomes the empty key, which no environment has
    .replace(/(\??)\.\s*(ACIRA_[A-Z0-9_]+)\b/g, (whole, q, name) => (isTestOnlyEnv(name) ? (q ? '?.[""]' : '[""]') : whole))
    // the name held as a string (`const KEY = 'ACIRA_X'` read later as env[KEY]): the string becomes empty, so nothing is read and the name is gone from the bundle
    .replace(/(['"`])(ACIRA_[A-Z0-9_]+)\1/g, (whole, _q, name) => (isTestOnlyEnv(name) ? "''" : whole))
}

/** Release form of the guard's own modules (policy/, quarantine/, guard/): a line that is only a tagged debug print (`console.warn('[guard core] ...', e)`) is removed. Nothing the person sees or the audit log records is a console line. */
export const dropDebugLogs = (text) => String(text).replace(/^[ \t]*console\.(?:warn|log|info|debug)\((['"`])\[[A-Za-z][A-Za-z -]*\][^\n]*\)[ \t]*;?[ \t]*$/gm, '')

/** esbuild plugin: gives the files whose path matches `filter` to stripTestSwitches before they are bundled (release form only; a development build never uses it). */
export const releaseSwitchPlugin = (filter, loaderFor = () => 'js') => ({
  name: 'release-test-switches-dead',
  setup(build) {
    build.onLoad({ filter }, async (args) => {
      const { readFile } = await import('node:fs/promises')
      const source = await readFile(args.path, 'utf8')
      let contents = stripTestSwitches(source)
      if (/src[\\/](?:policy|quarantine|guard)[\\/]/.test(args.path)) contents = dropDebugLogs(contents)
      // the in-page scripts of src/cdp are template strings: a comment line inside one would ship as text (the compiler never sees it as a comment), so every full-line // comment of these files goes
      if (/src[\\/]cdp[\\/]/.test(args.path)) contents = contents.replace(/^[ \t]*\/\/(?![#@])[^\r\n]*(?:\r?\n|$)/gm, '')
      return contents === source ? undefined : { contents, loader: loaderFor(args.path), resolveDir: (await import('node:path')).dirname(args.path) }
    })
  },
})

/** True when this process builds the release form. */
export const isRelease = (env = process.env, argv = process.argv) => env.ACIRA_RELEASE === '1' || argv.includes('--release')

/** esbuild `define` entries that turn every dead switch into `undefined`. */
export const releaseDefines = () => Object.fromEntries(RELEASE_DEAD_ENV.map((name) => [`process.env.${name}`, 'undefined']))

/** esbuild options of the release form (to be spread into a build call). `minifyIdentifiers` can be turned off for a bundle whose code is turned into text by name (desktop/main.cjs). */
export const releaseBuildOptions = ({ identifiers = true } = {}) => ({
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: identifiers,
  keepNames: false,
  legalComments: 'eof',
  define: releaseDefines(),
})
