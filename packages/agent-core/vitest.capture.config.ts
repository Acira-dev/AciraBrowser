// Same test set as vitest.config.ts, plus the capture of every call to the request classification and the detectors (test/capture/trial-capture-setup.ts). Run:
//   ACIRA_TRIAL_CAPTURE=<file> npx vitest run -c vitest.capture.config.ts test/quarantine test/redteam
// then replay with: ACIRA_TRIAL_REPLAY=<file> npx vitest run test/quarantine/trial-core-equality.test.ts
import { readFileSync } from 'node:fs'
import { configDefaults, defineConfig } from 'vitest/config'

const known = (JSON.parse(readFileSync(new URL('./test/known-red.json', import.meta.url), 'utf8')) as { files: Array<{ file: string }> }).files.map((f) => f.file)

export default defineConfig({
  test: { exclude: [...configDefaults.exclude, ...known], setupFiles: ['./test/capture/trial-capture-setup.ts'] },
})
