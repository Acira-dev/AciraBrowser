// The agent core's tests. Files that cannot be green in Acira's layout or on this kind of host are left out through test/known-red.json (each with its reason and owner), so the set runs green and a new red stands out.
import { readFileSync } from 'node:fs'
import { configDefaults, defineConfig } from 'vitest/config'

const known = (JSON.parse(readFileSync(new URL('./test/known-red.json', import.meta.url), 'utf8')) as { files: Array<{ file: string }> }).files.map((f) => f.file)

// 17 Dec 2026: these two start the product's Electron (the MCP bridge mode; a hidden window for Teach). A plain vitest run never takes the
// timing lock, the gate or the mock keychain, and a run cut short left a bridge process behind for hours. They run only when asked for on
// purpose (ACIRA_CORE_APP_TESTS=1, after timing-lock.sh wait and gate.sh, with the shared hook in NODE_OPTIONS).
const appStarting = process.env.ACIRA_CORE_APP_TESTS === '1' ? [] : ['test/mcp/bridge-electron.test.ts', 'test/skills/teach-electron.test.ts']

export default defineConfig({
  test: { setupFiles: ['./test/setup-away.ts'], exclude: [...configDefaults.exclude, ...known, ...appStarting] },
})
