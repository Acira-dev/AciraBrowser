// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards (F19/F20). Counts and masked rows from main (`vault.meta`), the plain promise
// (Windows Hello every time, the AI never sees values), a per-site switch that saves a Block rule for filling there,
// and the way to the browser's own Passwords settings. Opening the list asks Windows Hello once; nothing secret is ever sent here.
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import './vault.css'
import { blockRuleInput, cardLabel, cards, countsText, groupLogins, normalizeBlockRules, normalizeMeta, VAULT_DISCLOSURE, withTotpState, type BlockRule, type VaultMeta } from './model'
import { BridgesHow, BridgesSection } from './BridgesSection'
import { TotpDisclosure, TotpList } from './TotpControls'
import { MailCodesSwitch } from './MailCodesSwitch'
import { MailLinksSwitch } from './MailLinksSwitch'
import { CardGuardSettings } from './CardGuardSettings'
import { VaultSignIns } from './VaultSignIns'

import { tr, trRich, listFacts } from '../../ui/tr'
type Phase = 'loading' | 'ready' | 'unlocking' | 'error'

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function VaultSection() {
  const [meta, setMeta] = useState<VaultMeta | undefined>()
  const [phase, setPhase] = useState<Phase>('loading')
  const [problem, setProblem] = useState<string | undefined>()
  const [blocks, setBlocks] = useState<BlockRule[] | undefined>()
  const [busy, setBusy] = useState<string | undefined>()

  const loadBlocks = useCallback(async () => {
    try {
      setBlocks(normalizeBlockRules(await ipc().invoke('rules.list')))
    } catch {
      setBlocks(undefined) // rules are not available: the switches are hidden, nothing else changes
    }
  }, [])

  const load = useCallback(
    async (unlock: boolean) => {
      setPhase(unlock ? 'unlocking' : 'loading')
      setProblem(undefined)
      try {
        const next = normalizeMeta(await ipc().invoke('vault.meta', unlock ? { unlock: true } : {}))
        setMeta(next)
        setPhase('ready')
        if (!next.locked) void loadBlocks()
      } catch (error) {
        setPhase(unlock && meta ? 'ready' : 'error')
        setProblem(message(error, tr("pn.vault.VaultSection.theSavedPasswordsCouldNot")))
      }
    },
    [loadBlocks, meta],
  )

  useEffect(() => {
    void load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggleBlock = async (origin: string, host: string, on: boolean) => {
    setBusy(host)
    try {
      if (on) await ipc().invoke('rules.upsert', blockRuleInput(origin))
      else for (const rule of (blocks ?? []).filter((b) => b.host === host)) await ipc().invoke('rules.delete', { id: rule.id })
      await loadBlocks()
    } catch (error) {
      setProblem(message(error, tr("cleanup.changeFailed")))
    } finally {
      setBusy(undefined)
    }
  }

  const openBrowserSettings = () => {
    void ipc().invoke('open-link', { url: 'acira://passwords' }).catch(() => undefined)
  }

  return (
    <div className="ap-vault">
      {/* 90 §11: the lock state is the top row */}
      {meta && meta.enabled && meta.locked && (
        <div className="ap-vault__locked ap-set-row">
          <div>
            <strong>{tr("pn.vault.VaultSection.yourVaultIsLocked")}</strong>
            <p className="ap-muted ap-vault__small">{tr("pn.vault.VaultSection.countsAndTheListStay")}</p>
          </div>
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--primary" disabled={phase === 'unlocking'} onClick={() => void load(true)}>
            {phase === 'unlocking' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.VaultSection.showMySavedItems")}
          </button>
        </div>
      )}
      <HowItWorks>
      <p className="ap-vault__promise">
        {trRich("pn.vault.VaultSection.aciraCanFillYourSaved", { fill: VAULT_DISCLOSURE.fill })}</p>
      <p className="ap-muted ap-vault__small" data-testid="vault-list-disclosure">{VAULT_DISCLOSURE.list}</p>
      <p className="ap-muted ap-vault__small">{VAULT_DISCLOSURE.cvv}</p>
        <BridgesHow />
      </HowItWorks>

      {phase === 'loading' && <p className="ap-muted">{tr("pn.vault.VaultSection.checkingTheVault")}</p>}
      {problem && (
        <p className="ap-vault__problem" role="alert">
          {problem}
        </p>
      )}

      {meta && !meta.enabled && <p className="ap-muted">{tr("pn.vault.VaultSection.savedPasswordsAreSwitchedOff")}</p>}

      {meta && meta.enabled && !meta.locked && meta.counts && (
        <>
          <p className="ap-vault__counts" data-testid="vault-counts">
            {countsText(meta.counts)}
          </p>
          <Logins meta={meta} blocks={blocks} busy={busy} onToggle={toggleBlock} onTotp={(itemId, hasTotp) => setMeta((current) => (current ? { ...current, items: withTotpState(current.items, itemId, hasTotp) } : current))} />
          <TotpDisclosure />
          <Cards meta={meta} />
        </>
      )}

      <MailCodesSwitch />

      <MailLinksSwitch />

      <CardGuardSettings />

      <VaultSignIns />

      <BridgesSection inlineHow={false} />

      <div className="ap-vault__foot ap-set-row">
        <span className="ap-muted ap-vault__small">{tr("pn.vault.VaultSection.addACardInSettings")}</span>
        <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={openBrowserSettings}>
          {tr("pn.vault.VaultSection.openPasswordsSettings")}
        </button>
      </div>
    </div>
  )
}

function Logins({ meta, blocks, busy, onToggle, onTotp }: { meta: VaultMeta; blocks: BlockRule[] | undefined; busy: string | undefined; onToggle: (origin: string, host: string, on: boolean) => void; onTotp: (itemId: string, hasTotp: boolean) => void }) {
  const groups = groupLogins(meta.items)
  if (!groups.length) return <p className="ap-muted">{tr("pn.vault.VaultSection.noSavedLoginsYet")}</p>
  return (
    <ul className="ap-vault__list" aria-label={tr("pn.vault.VaultSection.savedLogins")}>
      {groups.map((group) => {
        const blocked = (blocks ?? []).some((b) => b.host === group.host)
        return (
          <li key={group.host} className="ap-vault__row" data-host={group.host}>
            <div className="ap-vault__who">
              <span className="ap-vault__host">{group.host}</span>
              <span className="ap-muted">{listFacts(group.logins.map((l) => (l.nickname ? `${l.nickname}: ${l.usernameMasked || 'no username'}` : l.usernameMasked || 'no username')))}</span>
            </div>
            <TotpList host={group.host} logins={group.logins} onChanged={onTotp} />
            {blocks !== undefined && (
              <label className="ap-check">
                <input type="checkbox" checked={blocked} disabled={busy === group.host} onChange={(e) => onToggle(group.origin, group.host, e.target.checked)} />
                <span>{tr("pn.vault.VaultSection.doNotLetAciraFill")}</span>
              </label>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function Cards({ meta }: { meta: VaultMeta }) {
  const list = cards(meta.items)
  if (!list.length) return <p className="ap-muted">{tr("pn.vault.VaultSection.noSavedCardsAddOne")}</p>
  return (
    <ul className="ap-vault__list" aria-label={tr("vaultui.cards")}>
      {list.map((card) => (
        <li key={card.itemId} className="ap-vault__row">
          <span className="ap-vault__host">{cardLabel(card)}</span>
        </li>
      ))}
    </ul>
  )
}
