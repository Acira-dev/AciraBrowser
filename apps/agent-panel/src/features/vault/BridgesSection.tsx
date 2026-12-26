// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Passwords & cards > Connected password managers: use the password manager you already have (1Password, Bitwarden, KeePassXC, Proton Pass,
// Dashlane, LastPass, Keeper) without exporting it. The browser drives the person's own manager; Windows Hello confirms every use, the AI is only told that
// it worked. This panel sends only what the person types (a session key they made themselves, an optional account, a site) and receives only states and
// counts: never a login, a code, a key or the master password. Works while Acira's own vault is locked.
import { HowItWorks } from '../../settings/HowItWorks'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import { BITWARDEN_AAC_HELP, BITWARDEN_SESSION_HELP } from './bitwarden-model'
import {
  applyReply,
  badgeFor,
  BETA_SECTION_TEXT,
  betaText,
  BRIDGES_PROMISE,
  canConnect,
  COPY_TEXT,
  foundText,
  guideOpenByDefault,
  KEEPASSXC_TEXT,
  LASTPASS_NATIVE_TEXT,
  NEXT_STEP_TEXT,
  normalizeBridgeCopy,
  normalizeBridgeList,
  ONEPASSWORD_TEXT,
  SESSION_TEXT,
  showsGuide,
  siteOrigin,
  type BridgeCard,
} from './bridges-model'

import { tr, trRich } from '../../ui/tr'
const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)
const ask = (payload: Record<string, unknown>) => ipc().invoke('vault.bridges', payload)

function useAlive() {
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  return alive
}

type Busy = 'check' | 'connect' | 'aac' | 'disconnect' | 'test' | 'copy'

function Guide({ card }: { card: BridgeCard }) {
  const guide = card.setupGuide!
  const alive = useAlive()
  const [copied, setCopied] = useState<'yes' | 'no' | undefined>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(guide.install ?? '')
      if (alive.current) setCopied('yes')
    } catch {
      if (alive.current) setCopied('no')
    }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { if (alive.current) setCopied(undefined) }, 4000)
  }

  return (
    <details className="ap-bridge__guide" data-testid={`bridge-guide-${card.id}`} data-suggested={guideOpenByDefault(card) || undefined}>
      <summary>{guide.title}</summary>
      {guide.install && (
        <div className="ap-bridge__install">
          <code className="ap-bridge__code" data-testid={`bridge-install-${card.id}`}>{guide.install}</code>
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" aria-label={tr("pn.vault.BridgesSection.copyTheInstallCommandFor", { name: card.name })} onClick={() => void copy()}>
            {tr("error.copy")}
          </button>
          <span className="ap-muted ap-vault__small" aria-live="polite">
            {copied === 'yes' ? tr("error.copied") : copied === 'no' ? tr("pn.vault.BridgesSection.selectTheCommandAndPress") : ''}
          </span>
        </div>
      )}
      <ol className="ap-bw__steps">
        {guide.steps.map((step, index) => (
          <li key={`${index}-${step.slice(0, 24)}`}>{step}</li>
        ))}
      </ol>
    </details>
  )
}

function BridgeItem({ card, onCard, onRefresh }: { card: BridgeCard; onCard: (card: BridgeCard) => void; onRefresh: () => Promise<void> }) {
  const alive = useAlive()
  const [session, setSession] = useState('')
  const [token, setToken] = useState('')
  const [account, setAccount] = useState('')
  const [testSite, setTestSite] = useState('')
  const [copySite, setCopySite] = useState('')
  const [forget, setForget] = useState(false)
  const [lock, setLock] = useState(false)
  const [busy, setBusy] = useState<Busy | undefined>()
  const [notice, setNotice] = useState<string | undefined>()
  const [problem, setProblem] = useState<string | undefined>()

  const run = async (kind: Busy, payload: Record<string, unknown>, done: (reply: unknown) => void, fallback: string) => {
    setBusy(kind)
    setProblem(undefined)
    setNotice(undefined)
    try {
      const reply = await ask(payload)
      if (alive.current) done(reply)
    } catch (error) {
      if (alive.current) setProblem(errorText(error, fallback))
    } finally {
      if (alive.current) setBusy(undefined)
    }
  }

  const afterConnect = (reply: unknown) => {
    const next = applyReply(card, reply)
    onCard(next)
    setNotice(next.connected ? `${card.name} is connected.` : tr("pn.vault.BridgesSection.notConnectedYetFollowThe"))
  }
  const connect = (input?: Record<string, unknown>, kind: Busy = 'connect') =>
    void run(kind, { action: 'connect', bridge: card.id, ...(input ? { input } : {}) }, afterConnect, `${card.name} could not be connected.`)

  const connectSession = () => {
    const key = session
    setSession('') // the key leaves this box (and this component’s state) the moment it is sent
    if (!key.trim()) return
    connect({ session: key })
  }
  const connectAgentAccess = () => {
    const pairing = token.trim()
    setToken('')
    connect({ aac: true, ...(pairing ? { token: pairing } : {}) }, 'aac')
  }
  const connectPlain = () => {
    const named = account.trim()
    connect(card.id === 'onepassword' && named ? { account: named } : undefined)
  }

  const disconnect = () => {
    const extra: Record<string, unknown> = card.id === 'keepassxc' && forget ? { forgetAssociations: true } : card.id === 'bitwarden' && lock ? { lock: true } : {}
    const has = Object.keys(extra).length > 0
    setForget(false)
    setLock(false)
    void run(
      'disconnect',
      { action: 'disconnect', bridge: card.id, ...extra, ...(has ? { input: extra } : {}) },
      (reply) => {
        const next = applyReply(card, reply)
        onCard(next)
        setNotice(has ? `${card.name} was disconnected${card.id === 'keepassxc' ? ' and its saved connection was forgotten' : ''}.` : tr("pn.vault.BridgesSection.wasDisconnectedAciraForgotIt", { name: card.name }))
      },
      `${card.name} could not be disconnected.`,
    )
  }

  const test = () => {
    const typed = testSite.trim()
    const origin = typed ? siteOrigin(typed) : undefined
    if (typed && !origin) { setProblem(tr("pn.vault.BitwardenSection.enterTheSiteAsHttps")); setNotice(undefined); return }
    void run(
      'test',
      { action: 'test', bridge: card.id, ...(origin ? { url: origin } : {}) },
      (reply) => {
        const { found, ...next } = applyReply(card, reply)
        onCard(next)
        if (origin && found === undefined) setProblem(next.message ?? tr("pn.vault.BridgesSection.thatSiteCouldNotBe"))
        else setNotice(origin && found !== undefined ? foundText(found) : next.connected ? `${card.name} is connected.` : `${card.name} is no longer connected.`)
      },
      `${card.name} could not be tested.`,
    )
  }

  const copy = () => {
    const origin = siteOrigin(copySite)
    if (!origin) { setProblem(tr("pn.vault.BitwardenSection.enterTheSiteAsHttps")); setNotice(undefined); return }
    void run(
      'copy',
      { action: 'copy', bridge: card.id, url: origin },
      (reply) => {
        const result = normalizeBridgeCopy(reply)
        setNotice(tr("pn.vault.BitwardenSection.copiedTheLoginForInto", { origin: result.origin ?? origin, usernameMasked: result.usernameMasked ? ` (${result.usernameMasked})` : '', key: result.hasTotp ? ', with its 2FA key' : '' }))
        setCopySite('')
      },
      tr("pn.vault.BitwardenSection.thatLoginCouldNotBe"),
    )
  }

  const check = () => {
    setBusy('check')
    setProblem(undefined)
    setNotice(undefined)
    void onRefresh().finally(() => { if (alive.current) setBusy(undefined) })
  }

  const badge = badgeFor(card)
  const id = card.id
  // 90 r2 review: one row per manager (name + "Not installed · beta" + a quiet Connect); the guide, forms and notes open from it
  const [open, setOpen] = useState(false)
  const waiting = tr("pn.vault.BridgesSection.connectingApproveItInIf", { name: card.name })

  return (
    <li className="ap-card ap-bridge" data-testid={`bridge-${id}`} aria-label={card.name} data-open={open || undefined}>
      <div className="ap-bridge__row">
        <div className="ap-bw__head">
          <strong>{card.name}</strong>
          <span className="ap-bridge__sub">
            <span className={`ap-vault__badge ap-vault__badge--${badge.tone}`} data-testid={`bridge-state-${id}`}>{badge.label}</span>
            <span className="ap-vault__badge ap-vault__badge--warn" data-testid={`bridge-beta-${id}`}>{tr("updates.beta")}</span>
            {card.version && <span className="ap-muted ap-vault__small">{trRich("pn.vault.BridgesSection.version", { version: card.version })}</span>}
          </span>
        </div>
        <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm ap-bridge__toggle" aria-label={`${open ? 'Close' : card.connected ? 'Manage' : 'Connect'} ${card.name}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? tr("taskmanager.close") : card.connected ? tr("pn.vault.BridgesSection.manage") : tr("vpn.control.connect")}</button>
      </div>
      <div className="ap-bridge__body">
      <p className="ap-muted ap-vault__small" data-testid={`bridge-beta-text-${id}`}>{betaText(card)}</p>
      {id === 'lastpass' && <p className="ap-muted ap-vault__small" data-testid="bridge-lastpass-native">{LASTPASS_NATIVE_TEXT}</p>}
      {card.state === 'error' && card.message && <p className="ap-vault__problem">{card.message}</p>}
      {card.state !== 'error' && card.message && <p className="ap-muted ap-vault__small">{card.message}</p>}
      {card.note && <p className="ap-muted ap-vault__small">{card.note}</p>}

      {showsGuide(card) && <Guide card={card} />}

      {canConnect(card) && (
        <>
          {card.connectNeeds === 'session' ? (
            <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); connectSession() }}>
              <label className="ap-field">
                <span>{tr("pn.vault.BitwardenSection.sessionKey")}</span>
                <input type="password" name={`${id}-session`} autoComplete="off" spellCheck={false} value={session} placeholder={tr("pn.vault.BridgesSection.pasteYourSessionKey")} onChange={(event) => setSession(event.target.value)} />
              </label>
              <p className="ap-muted ap-vault__small">{id === 'bitwarden' ? BITWARDEN_SESSION_HELP : SESSION_TEXT}</p>
              <p className="ap-muted ap-vault__small">{NEXT_STEP_TEXT}</p>
              <div className="ap-row">
                <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" disabled={!session.trim() || busy === 'connect'}>
                  {busy === 'connect' ? 'Connecting...' : tr("vpn.control.connect")}
                </button>
              </div>
            </form>
          ) : (
            <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); connectPlain() }}>
              {id === 'onepassword' && (
                <label className="ap-field">
                  <span>{tr("pn.vault.BridgesSection.accountOptional")}</span>
                  <input type="text" name="onepassword-account" autoComplete="off" spellCheck={false} value={account} placeholder="you.1password.com" onChange={(event) => setAccount(event.target.value)} />
                </label>
              )}
              <p className="ap-muted ap-vault__small">{NEXT_STEP_TEXT}</p>
              {id === 'onepassword' && <p className="ap-muted ap-vault__small">{ONEPASSWORD_TEXT}</p>}
              <div className="ap-row">
                <button type="submit" className="ap-btn acira-button acira-button-primary ap-btn--primary ap-btn--sm" disabled={busy === 'connect'}>
                  {busy === 'connect' ? waiting : tr("vpn.control.connect")}
                </button>
              </div>
            </form>
          )}
          {id === 'bitwarden' && (
            <details className="ap-bridge__guide">
              <summary>{tr("pn.vault.BridgesSection.useAgentAccessInsteadEarly")}</summary>
              <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); connectAgentAccess() }}>
                <label className="ap-field">
                  <span>{tr("pn.vault.BitwardenSection.agentAccessPairingTokenOptional")}</span>
                  <input type="password" name="bitwarden-aac-token" autoComplete="off" spellCheck={false} value={token} onChange={(event) => setToken(event.target.value)} />
                </label>
                <p className="ap-muted ap-vault__small">{BITWARDEN_AAC_HELP}</p>
                <div className="ap-row">
                  <button type="submit" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'aac'}>
                    {busy === 'aac' ? 'Connecting...' : tr("pn.vault.BitwardenSection.connectAgentAccess")}
                  </button>
                </div>
              </form>
            </details>
          )}
        </>
      )}

      {card.connected && (
        <>
          <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); test() }}>
            <label className="ap-field">
              <span>{tr("pn.vault.BridgesSection.siteToCheckOptional")}</span>
              <input type="text" name={`${id}-test-site`} autoComplete="off" spellCheck={false} value={testSite} placeholder="https://example.com" onChange={(event) => setTestSite(event.target.value)} />
            </label>
            <div className="ap-row">
              <button type="submit" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'test'}>
                {busy === 'test' ? 'Testing...' : tr("privacy.test")}
              </button>
            </div>
          </form>
          <form className="ap-bw__form" onSubmit={(event) => { event.preventDefault(); copy() }}>
            <label className="ap-field">
              <span>{tr("pn.vault.BitwardenSection.copyThisSiteSLogin")}</span>
              <input type="text" name={`${id}-copy-site`} autoComplete="off" spellCheck={false} value={copySite} placeholder="https://example.com" onChange={(event) => setCopySite(event.target.value)} />
            </label>
            <p className="ap-muted ap-vault__small">{COPY_TEXT}</p>
            <div className="ap-row">
              <button type="submit" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={!copySite.trim() || busy === 'copy'}>
                {busy === 'copy' ? tr("pn.import.ImportSection.waitingForWindowsHello") : tr("pn.vault.BitwardenSection.copyIntoAciraVault")}
              </button>
            </div>
          </form>
          <div className="ap-row ap-bridge__disconnect">
            {id === 'keepassxc' && (
              <label className="ap-check">
                <input type="checkbox" checked={forget} onChange={(event) => setForget(event.target.checked)} />
                <span>{tr("pn.vault.BridgesSection.alsoForgetTheSavedConnection")}</span>
              </label>
            )}
            {id === 'bitwarden' && (
              <label className="ap-check">
                <input type="checkbox" checked={lock} onChange={(event) => setLock(event.target.checked)} />
                <span>{tr("pn.vault.BridgesSection.alsoLockBitwarden")}</span>
              </label>
            )}
            <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'disconnect'} onClick={disconnect}>
              {tr("vpn.control.disconnect")}
            </button>
          </div>
        </>
      )}

      {id === 'keepassxc' && card.installed && <p className="ap-muted ap-vault__small">{KEEPASSXC_TEXT}</p>}

      {!card.connected && (
        <div className="ap-row ap-bridge__check">
          <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={busy === 'check'} onClick={check}>
            {tr("setup.default.checkAgain")}
          </button>
        </div>
      )}

      </div>
      <div aria-live="polite">{notice && <p className="ap-muted ap-vault__small" role="status">{notice}</p>}</div>
      {problem && <p className="ap-vault__problem" role="alert">{problem}</p>}
    </li>
  )
}

/** The section's explanation, for the page's one "How this works" (90 r3 review: one disclosure per page). */
export function BridgesHow() {
  return (
    <>
      <p className="ap-muted ap-vault__small" data-testid="bridges-promise">{BRIDGES_PROMISE}</p>
      <p className="ap-muted ap-vault__small" data-testid="bridges-beta">{BETA_SECTION_TEXT}</p>
    </>
  )
}

/** `inlineHow`: the section draws its own explanation disclosure (standalone); the vault page passes false and puts
 *  BridgesHow into its single "How this works". */
export function BridgesSection({ inlineHow = true }: { inlineHow?: boolean } = {}) {
  const alive = useAlive()
  const [cards, setCards] = useState<BridgeCard[] | undefined>()
  const [unavailable, setUnavailable] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()

  const load = useCallback(
    async (initial: boolean) => {
      try {
        const next = normalizeBridgeList(await ask({ action: 'list' }))
        if (!alive.current) return
        setCards(next)
        setProblem(undefined)
      } catch (error) {
        if (!alive.current) return
        if (initial) setUnavailable(true)
        else setProblem(errorText(error, tr("pn.vault.BridgesSection.thePasswordManagersCouldNot")))
      }
    },
    [alive],
  )

  useEffect(() => {
    void load(true)
  }, [load])

  const replace = useCallback((next: BridgeCard) => setCards((current) => current?.map((card) => (card.id === next.id ? next : card))), [])

  if (unavailable) {
    return (
      <section className="ap-bridges" aria-label={tr("pn.vault.BridgesSection.connectedPasswordManagers")} data-testid="bridges-section">
        <strong>{tr("pn.vault.BridgesSection.connectedPasswordManagers")}</strong>
        <p className="ap-muted ap-vault__small">{tr("pn.vault.BridgesSection.connectingAPasswordManagerIs")}</p>
      </section>
    )
  }

  return (
    <section className="ap-bridges" aria-labelledby="ap-bridges-title" data-testid="bridges-section">
      <h4 className="ap-sub" id="ap-bridges-title">{tr("pn.vault.BridgesSection.connectedPasswordManagers")}</h4>
      <p className="ap-muted ap-vault__small">{tr("pn.vault.BridgesSection.aciraCanTypeLoginsFrom")}</p>
      {inlineHow && <HowItWorks title={tr("pn.vault.BridgesSection.howPasswordManagersWork")}><BridgesHow /></HowItWorks>}
      {!cards && <p className="ap-muted ap-vault__small">{tr("pn.vault.BridgesSection.lookingForPasswordManagers")}</p>}
      {cards && cards.length === 0 && <p className="ap-muted ap-vault__small">{tr("pn.vault.BridgesSection.noPasswordManagersAreAvailable")}</p>}
      {/* the managers this computer has come first; the ones that are not installed wait behind one line instead of seven "Connect" buttons that cannot work yet (UX pass FC, U3-34) */}
      {cards && cards.length > 0 && (() => {
        const ready = cards.filter((card) => card.connected || card.installed)
        const others = cards.filter((card) => !(card.connected || card.installed))
        return (
          <>
            {ready.length > 0 && (
              <ul className="ap-bridges__list" aria-label={tr("pn.vault.BridgesSection.passwordManagers")}>
                {ready.map((card) => <BridgeItem key={card.id} card={card} onCard={replace} onRefresh={() => load(false)} />)}
              </ul>
            )}
            {others.length > 0 && (
              <details className="ap-bridges__others" data-testid="bridges-others">
                <summary>{trRich("pn.vault.BridgesSection.notInstalledOnThisComputer", { connect: ready.length > 0 ? tr("pn.vault.BridgesSection.otherPasswordManagers") : tr("pn.vault.BridgesSection.passwordManagersYouCanConnect"), count: others.length })}</summary>
                <ul className="ap-bridges__list" aria-label={tr("pn.vault.BridgesSection.passwordManagersThatAreNot")}>
                  {others.map((card) => <BridgeItem key={card.id} card={card} onCard={replace} onRefresh={() => load(false)} />)}
                </ul>
              </details>
            )}
          </>
        )
      })()}
      {cards && cards.some((card) => !card.connected) && <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm ap-bridges__check" onClick={() => void load(false)}>{tr("setup.default.checkAgain")}</button>}
      {problem && <p className="ap-vault__problem" role="alert">{problem}</p>}
    </section>
  )
}
