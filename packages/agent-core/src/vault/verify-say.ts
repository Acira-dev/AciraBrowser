// SPDX-License-Identifier: AGPL-3.0-only
// VAULT1 (C): the sentences of an operating-system check (Windows Hello, Touch ID, the system password) that ended without an answer, or that the person cancelled, on a saved-login fill.
// They are kept HERE, beside the vault, and not in say.ts: say.ts is part of the decision bundle the server runs (services/acira-guard dist/decision-core.mjs), and this step line is the
// device's own wording of a device-only event, so adding it to say.ts would change a server bundle for no server reason. The panel words these ids from its catalogues exactly like the
// ones in say.ts (same `{param}` rules, a 13-language catalogue entry each); apps/agent-panel/src/run/vaultVerify.test.tsx checks that this table and the catalogues agree.
import type { Say } from '../say'

export const VERIFY_SAY_EN = {
  'say.step.out.verify_timeout': '{verifier} was not answered in time. Nothing was filled.',
  'say.step.out.verify_cancelled': 'You canceled {verifier}. Nothing was filled.',
  'say.verifier.windows': 'Windows Hello',
  'say.verifier.mac': 'Touch ID or your Mac password',
  'say.verifier.system': 'Your system password',
  'say.verifier.system_mid': 'your system password',
} as const

/** The fixed code of the check the shell reports (never a sentence). */
export type VerifierCode = 'windows' | 'mac' | 'system'

/** The name of the check at the start of a sentence and inside one ("Your system password was not answered" / "You cancelled your system password"). */
const START = { windows: 'say.verifier.windows', mac: 'say.verifier.mac', system: 'say.verifier.system' } as const
const MID = { windows: 'say.verifier.windows', mac: 'say.verifier.mac', system: 'say.verifier.system_mid' } as const

/** The step sentence for a check that went unanswered (`timeout`) or was cancelled by the person. */
export function verifyFailureSay(kind: 'timeout' | 'cancelled', who: VerifierCode): Say {
  return kind === 'timeout'
    ? { id: 'say.step.out.verify_timeout', p: { verifier: { id: START[who] } } }
    : { id: 'say.step.out.verify_cancelled', p: { verifier: { id: MID[who] } } }
}

/** The English written beside the id (what stored history and external agents read); '' when the sentence is not one of these. */
export function verifyFailureEnglish(s: Say): string {
  const template: string | undefined = (VERIFY_SAY_EN as Record<string, string>)[s.id]
  if (template === undefined) return ''
  const nested = s.p?.verifier
  const who = nested && typeof nested === 'object' && !Array.isArray(nested) ? verifyFailureEnglish(nested as Say) : ''
  return template.replace('{verifier}', who)
}
