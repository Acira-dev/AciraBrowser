// SPDX-License-Identifier: AGPL-3.0-only
// "Trust this connector's reads" is the person's own standing decision, so it is recorded as what it is: a saved rule of theirs,
// "Allow reading from <connector>" (website scope on the connector's own `mcp:<name>` origin, class connector_read), visible and
// editable in Settings > Rules. With it a read the server marks read-only runs without a card in every posture (a read-only
// schedule included), and the task-rules gate ("before changing anything...") knows the person already spoke about this connector.
// Only a server's read-only claim ON A CONNECTOR THE PERSON TRUSTED is ever classified connector_read (ConnectorManager.buildTool),
// so this rule cannot lower anything else: writes, destructive tools, untrusted connectors and every other class are untouched.

import type { RulesService } from '../policy/rules-service'

/** What the connector manager needs to keep that rule in step with the toggle. Absent => trust only changes the class (reads still ask). */
export interface ConnectorTrustRules {
  /** The person trusts this connector's reads: make sure their Allow rule exists. Returns its id (an existing one is reused). */
  allowReads(server: string): string | undefined
  /** Trust turned off, or the connector removed: take the rule away (only that rule). */
  revoke(ruleId: string): void
}

type RulesLike = Pick<RulesService, 'list' | 'save' | 'get' | 'delete'>

export function createConnectorTrustRules(rules: RulesLike): ConnectorTrustRules {
  return {
    allowReads(server) {
      const origin = `mcp:${server}`
      const existing = rules.list({ scope: 'website', origin }).find((r) => r.origin === origin && r.actionClass === 'connector_read' && r.decision === 'allow' && !r.tool && !r.profileId)
      if (existing) return existing.id
      return rules.save({ scope: 'website', origin, actionClass: 'connector_read', decision: 'allow', note: 'You trust reads from this connector' }, 'user').rule.id
    },
    revoke(ruleId) {
      const r = rules.get(ruleId)
      // never touch a rule that is not this one (the person may have edited or replaced it)
      if (r && r.actionClass === 'connector_read' && r.decision === 'allow' && r.origin?.startsWith('mcp:')) rules.delete(ruleId, 'user')
    },
  }
}
