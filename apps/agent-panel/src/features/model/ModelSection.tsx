// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Model (audit 99 SET-3, MDLP-1/2/5/6). The page says ONE thing first: which AI Acira uses. "AI for chat and tasks" is one list of everything that is connected (an API key, an
// AI plan, a model on this computer, a coding agent you already have): its name and account, a model menu, the "Default" choice for new chats, and a real "..." menu. "Add an AI" opens
// the six ways (R101 UI-2: the shared Connect component, features/connect-ai, inline under its own title, 2 columns) so nothing on this page expands in place and pushes the rest down. The checker model, helper
// model, fallback order, spending limits and Local only sit behind one "Advanced".
import { signInStartedAt } from '@browser/features/connect-ai'
import { useEffect, useRef, useState } from 'react'
import { LimitedBadge, LimitedSheet, coreLines, type LimitedAgent } from '@browser/features/connect-ai'
import { Check, Ellipsis } from '@/ui/icons'
import { tr, useTr } from '../../ui/tr'
import { ipc } from '../../ipc/client'
import type { ProviderInfo, ProviderPresetView } from '../../ipc/types'
import { loadProviders, openSettings, saveSetting, showToast, useApp } from '../../state/app'
import { MenuSelect } from '../../ui/MenuSelect'
import { Popover } from '../../ui/Popover'
import { agentTitle, useCodingAgents, type CodingAgentRow } from './CodingAgents'
import { AckSheet } from './AckSheet'
import { ConnectPanel, messageOf, panelConnectApi } from './connectHost'
import { useConnectWords } from './connectWords'
import { loadPresets } from './presetsLoader'
import { ConnectForm } from './ConnectForm'
import { LocalMemory } from './LocalMemory'
import { pickWords } from '@browser/features/agent-choice/menu'
import { forgetChoices, prettyModel, storedDefaultEffort, useModelChoices } from './modelChoice'
import { ModelChain } from './ModelChain'
import { ModelPicker } from './ModelPicker'
import { PresetConnect } from './PresetConnect'
import { SettingsFold } from '../../settings/SettingsFold'
import { ProviderMark, markOfAgent, markOfProvider } from './ProviderMark'
import { SignInDetails } from './SignInDetails'
import { SpendingLimits } from './SpendingLimits'
import { UsageBars } from './UsageBars'
import { EXPERIMENTAL_TIP, disclosureFor, isIncludedAi, maskedKey, providerName, templateOf } from './providerTemplates'
import type { ModelCatalogResult } from '../../ipc/types'
import { EmbeddedSection } from '../../settings/EmbeddedSection'
import './modelpage.css'

/** I6: the saved provider's model, picked from a searchable list with context / vision / tools / price (providers.catalog). */
function PresetModelSelect({ provider, onChange }: { provider: ProviderInfo; onChange: (m: string) => void }) {
  const [list, setList] = useState<ModelCatalogResult | undefined>()
  useEffect(() => {
    let live = true
    void ipc().invoke<ModelCatalogResult>('providers.catalog', { providerId: provider.id })
      .then(r => { if (live) setList(r) })
      .catch(() => { if (live) setList({ ok: false, models: [], source: 'catalog', error: tr("pn.model.ModelSection.theModelListCouldNot") }) })
    return () => { live = false }
  }, [provider.id])
  return (
    <>
      <ModelPicker label={tr("aciraSettings.model")} models={list?.models ?? []} value={provider.model} onChange={m => { if (m && m !== provider.model) onChange(m) }} loading={!list} {...(list?.source ? { source: list.source } : {})} {...(list && !list.ok && list.error ? { error: list.error } : {})} />
      {provider.toolSupport === 'no' && <p className="ap-form__error" role="alert">{tr("pn.model.ModelSection.thisModelCannotCallTools")}</p>}
    </>
  )
}

/** A provider's models as a quiet menu button with the names a person reads (never a native select); the id only when nothing is listed and nothing is set yet. */
/** `level`: PICK (23 Nov) the Thinking level (and Fast) this connection starts new chats with, worded after the model's name ("GPT-6.1 Sol · High"). */
function ModelSelect({ provider, label, value, onChange, labelled = false, level }: { provider: ProviderInfo; label: string; value: string; onChange: (m: string) => void; labelled?: boolean; level?: string }) {
  const choices = useModelChoices(provider)
  const listed = choices?.models ?? []
  const options = listed.some(m => m.id === value) || !value ? listed : [{ id: value, name: prettyModel(value) }, ...listed]
  if (options.length > 0 || value) {
    const menu = <MenuSelect className="ap-conn__pick" label={label} value={value} options={(options.length ? options : [{ id: value, name: prettyModel(value) }]).map(m => ({ value: m.id, label: level && m.id === value ? `${m.name} · ${level}` : m.name }))} onChange={onChange} />
    return labelled ? <div className="ap-field"><span>{label}</span>{menu}</div> : menu
  }
  return (
    <label className="ap-field">
      <span>{label}</span>
      <input value={value} onChange={e => onChange(e.target.value)} spellCheck={false} />
    </label>
  )
}

/** The real "..." menu of a connection: Rename, Replace key / Edit settings, Sign out / Remove (with its one-line confirmation). */
function RowMenu({ p, name, canEdit, editLabel, onEdit, onDetails, onRename, onRemove }: { p: ProviderInfo; name: string; canEdit: boolean; editLabel: string; onEdit: () => void; onDetails?: () => void; onRename: (label: string) => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<'menu' | 'rename' | 'remove'>('menu')
  const [label, setLabel] = useState(p.label ?? '')
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); setStep('menu') }
  const signOut = !!p.subscription
  return (
    <span className="ap-chip-wrap ap-conn__menu">
      <button ref={trigger} type="button" className="ap-icon-btn ap-provider__more" aria-label={tr("pn.model.ModelSection.moreFor", { name: name })} title={tr("pn.app.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => { setStep('menu'); setOpen(o => !o) }}><Ellipsis size={16} /></button>
      <Popover open={open} onClose={close} triggerRef={trigger} label={tr("pn.model.ModelSection.moreFor", { name: name })} side="bottom" align="end" className="ap-pop--rowmenu">
        {step === 'menu' && (
          <div role="menu">
            {!signOut && <button type="button" role="menuitem" className="ap-menu-item" onClick={() => { setLabel(p.label ?? providerName(p.kind, undefined)); setStep('rename') }}>{tr("acirasidebar.splitRename")}</button>}
            {canEdit && <button type="button" role="menuitem" className="ap-menu-item" onClick={() => { close(); onEdit() }}>{editLabel}</button>}
            {onDetails && <button type="button" role="menuitem" className="ap-menu-item" onClick={() => { close(); onDetails() }}>{tr("pn.model.ModelSection.signInDetails")}</button>}
            <button type="button" role="menuitem" className="ap-menu-item" onClick={() => setStep('remove')}>{signOut ? tr("pn.account.PlanSection.signOut") : tr("acirasidebar.remove")}</button>
          </div>
        )}
        {step === 'rename' && (
          <form className="ap-conn__rename" onSubmit={e => { e.preventDefault(); const v = label.trim(); if (v) { onRename(v); close() } }}>
            <input autoFocus value={label} maxLength={60} onChange={e => setLabel(e.target.value)} aria-label={tr("pn.model.ModelSection.nameFor", { name: name })} spellCheck={false} />
            <div className="ap-row"><button type="submit" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={!label.trim()}>{tr("acirasidebar.save")}</button><button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setStep('menu')}>{tr("dialog.cancel")}</button></div>
          </form>
        )}
        {step === 'remove' && (
          <div className="ap-conn__confirm">
            <p className="ap-muted">{signOut ? tr("pn.model.ModelSection.signOutOfYouCan", { name: name }) : tr("pn.model.ModelSection.removeItsKeyIsForgotten", { name: name })}</p>
            <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--danger" onClick={() => { close(); onRemove() }}>{signOut ? tr("pn.model.ModelSection.signOutOf") : tr("acirasidebar.remove")} {name}</button><button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setStep('menu')}>{tr("rewindpage.keep")}</button></div>
          </div>
        )}
      </Popover>
    </span>
  )
}

function DefaultChoice({ name, checked, disabled, onChange }: { name: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <label className="ap-check ap-conn__default">
      <input type="radio" name="default-ai" checked={checked} disabled={disabled} onChange={onChange} aria-label={tr("pn.model.ModelSection.useForNewChats", { name: name })} />
      <span>{checked && <Check size={12} aria-hidden="true" />}{checked ? tr("defaultbrowserrow.default") : tr("defaultbrowserrow.makeDefault")}</span>
    </label>
  )
}

/** A3-51: the mark's word without the dot its catalogue string begins with ("· Experimental" in every language). The row writes the dot itself, tied to the words before it, so the line is one run:
    no double gap before the dot, and the dot never stands alone where the line breaks. */
const experimentalWord = (): string => tr("pn.model.ModelSection.experimental").replace(/^\s*·\s*/, '')

function ProviderRow({ p, isDefault, onDefault, onSignIn }: { p: ProviderInfo; isDefault: boolean; onDefault: () => void; /** this row started its plan's sign-in: the Connect place below shows it waiting */ onSignIn: () => void }) {
  const [replacing, setReplacing] = useState(false)
  // R101 INT-REAL: "Sign-in details" of an AI plan (what its last sign-in attempts did), opened from the row's "..." menu
  const [details, setDetails] = useState(false)
  // I6: a preset provider (Azure, Bedrock, Groq ...) edits through its own field list
  const [presetView, setPresetView] = useState<ProviderPresetView | undefined>()
  useEffect(() => {
    if (!p.preset) return
    let live = true
    void loadPresets().then(r => { if (live) setPresetView(r.presets.find(x => x.id === p.preset)) }).catch(() => undefined)
    return () => { live = false }
  }, [p.preset])
  const included = isIncludedAi(p.kind)
  const name = providerName(p.kind, p.label)
  const defaultLevel = useApp(s => pickWords((id, params) => tr(id as never, params as never), storedDefaultEffort(s, p)))
  const save = async (patch: { model?: string; label?: string }) => {
    await ipc().invoke('providers.save', p.preset ? { id: p.id, preset: p.preset, model: p.model, ...patch } : { id: p.id, kind: p.kind, model: p.model, baseUrl: p.baseUrl, ...patch })
    forgetChoices(p.id)
    await loadProviders()
  }
  const remove = async () => {
    await ipc().invoke('providers.remove', { id: p.id })
    await loadProviders()
  }
  // Design audit of 25 Dec, A3-03: an AI plan whose sign-in is no longer good is not a connected AI. Its row says so and has ONE key, "Sign in", which starts that plan's own sign-in (the call the plan
  // list makes); no model menu, no "Make default" and no limits, so nothing on it works as if it could be used. A connection the organisation's list leaves out keeps its own words and has no key.
  const expired = !!p.subscription && p.subscription.status !== 'connected' && !p.forbidden
  const [signingIn, setSigningIn] = useState(false)
  const starting = useRef(false)
  const signIn = async () => {
    if (starting.current || !p.subscription) return
    starting.current = true
    setSigningIn(true)
    try {
      const plan = await panelConnectApi.signIn(p.subscription.id)
      // signed in at once (a sign-in that was still good elsewhere): the list is read again and the row turns back in place. Otherwise its page is open and the sign-in waits for the person
      if (plan.status === 'connected') await panelConnectApi.finishPlan(plan)
      else { signInStartedAt('auto', p.subscription.id); onSignIn() }
    } catch (e) { showToast(messageOf(e)) } finally { starting.current = false; setSigningIn(false) }
  }
  const words = p.subscription
    ? (p.subscription.status === 'connected' ? tr("pn.model.ModelSection.includedInYour", { planLabel: p.subscription.planLabel, account: p.subscription.account ? ` (${p.subscription.account})` : '' }) : tr("connect.plan.expired"))
    : included ? tr("pn.model.ModelSection.includedWithYourPlan") : p.hasKey ? maskedKey(p.keyLast4) : p.local ? tr("pn.model.ModelSection.onThisComputer") : tr("pn.model.ModelSection.noKey")
  const words2 = p.forbidden ? tr('ent.model.forbidden') : words // ENTERPRISE: the organisation's list does not include this connection
  const canEdit = p.preset ? !!presetView && presetView.fields.length > 0 : templateOf(p.kind).needsKey && !p.subscription
  const editLabel = p.preset ? (presetView?.needsKey ? tr("pn.model.ModelSection.editSettingsOrKey") : tr("pn.model.ModelSection.editSettings")) : tr("pn.chat.ChatError.replaceKey")
  return (
    <li className="ap-provider ap-conn" data-provider-id={p.id} data-default={isDefault || undefined} data-forbidden={p.forbidden || undefined} data-expired={expired ? '' : undefined}>
      <div className="ap-provider__row">
        <span className="ap-conn__logo"><ProviderMark mark={markOfProvider(p)} /></span>
        <div className="ap-provider__head">
          <strong>{name}</strong>
          <span className="ap-muted" data-expired={expired ? '' : undefined} data-testid={p.forbidden ? 'conn-forbidden' : undefined}>{words2}{p.experimental && <>{'\u00A0· '}<span className="ap-provider__exp" title={EXPERIMENTAL_TIP}>{experimentalWord()}</span></>}</span>
        </div>
        <div className="ap-conn__ctl">
          {expired ? <button type="button" className="ap-btn acira-button acira-button-primary ap-btn--sm ap-btn--primary ap-conn__signin" disabled={signingIn} onClick={() => void signIn()}>{tr("pn.ac.signIn")}</button> : <>
          <div className="ap-provider__model">
            {included ? <span className="acira-menu-value">{tr("tabgroupcontrols.colorAutomatic")}</span> : !p.preset && <ModelSelect provider={p} label={tr("pn.model.ModelSection.modelFor", { name: name })} value={p.model} level={defaultLevel} onChange={m => void save({ model: m })} />}
          </div>
          {!p.forbidden && <DefaultChoice name={name} checked={isDefault} onChange={onDefault} />}
          </>}
        </div>
        {included ? <span className="ap-conn__menu" aria-hidden="true" /> : <RowMenu p={p} name={name} canEdit={canEdit} editLabel={editLabel} onEdit={() => setReplacing(true)} {...(p.subscription ? { onDetails: () => setDetails(true) } : {})} onRename={label => void save({ label })} onRemove={() => void remove()} />}
      </div>
      {p.preset && <PresetModelSelect provider={p} onChange={m => void save({ model: m })} />}
      {p.experimental && <p className="ap-sr-only" data-testid="experimental-tip">{EXPERIMENTAL_TIP}</p>}
      {p.local && <LocalMemory p={p} />}
      {!included && !expired && <UsageBars providerId={p.id} />}
      {included && (
        <p className="ap-muted" data-testid="included-ai">{disclosureFor('acira')} <button type="button" className="ap-link-btn" onClick={() => openSettings('plan')}>{tr("mm.credits")}</button></p>
      )}
      {details && p.subscription && <SignInDetails id={p.subscription.id} name={name} onClose={() => setDetails(false)} />}
      {replacing && (
        <div className="ap-conn__form">
          {p.preset
            ? presetView && <PresetConnect preset={presetView} replace={p} submitLabel="Save" onConnected={() => setReplacing(false)} />
            : <ConnectForm kind={p.kind} replace={p} submitLabel="Replace key" onConnected={() => setReplacing(false)} />}
          <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={() => setReplacing(false)}>{tr("dialog.cancel")}</button></div>
        </div>
      )}
    </li>
  )
}

/** The "..." menu of a coding agent's row: one way to stop using it (R101 final: with no other AI the row had no way out). Its program and login are left exactly as they were. */
function AgentMenu({ name, onStop }: { name: string; onStop: () => void }) {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => { setOpen(false); setConfirm(false) }
  return (
    <span className="ap-chip-wrap ap-conn__menu">
      <button ref={trigger} type="button" className="ap-icon-btn ap-provider__more" aria-label={tr("pn.model.ModelSection.moreFor", { name: name })} title={tr("pn.app.more")} aria-haspopup="menu" aria-expanded={open} onClick={() => { setConfirm(false); setOpen(o => !o) }}><Ellipsis size={16} /></button>
      <Popover open={open} onClose={close} triggerRef={trigger} label={tr("pn.model.ModelSection.moreFor", { name: name })} side="bottom" align="end" className="ap-pop--rowmenu">
        {!confirm ? (
          <div role="menu"><button type="button" role="menuitem" className="ap-menu-item" onClick={() => setConfirm(true)}>{tr("pn.model.ModelSection.stopUsing")}</button></div>
        ) : (
          <div className="ap-conn__confirm">
            <p className="ap-muted">{tr("pn.model.ModelSection.stopUsingForNewChats", { name: name })}</p>
            <div className="ap-row"><button type="button" className="ap-btn acira-button acira-button-quiet acira-button-danger ap-btn--sm ap-btn--danger" onClick={() => { close(); onStop() }}>{tr("pn.model.ModelSection.stopUsing2", { name: name })}</button><button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={close}>{tr("dialog.cancel")}</button></div>
          </div>
        )}
      </Popover>
    </span>
  )
}

/** A ready coding agent is one more row of the list: its own words, the same Default choice. */
function AgentRow({ a, isDefault, onDefault, onStop, onConfirmed, ack }: { a: CodingAgentRow; isDefault: boolean; onDefault: () => void; /** the "..." menu's one way out: stop using this agent for new chats (R101 final) */ onStop: () => void; /** the person confirmed the limited isolation in the sheet this row opened */ onConfirmed: () => void; ack: boolean }) {
  useTr() // the badge and its sheet follow the language
  useConnectWords()
  const [about, setAbout] = useState(false)
  const [asking, setAsking] = useState(false)
  // R101 UI-13: a coding agent whose own tools cannot be fully kept off keeps the quiet "Limited isolation" badge here after the person confirmed; the badge opens the same sheet
  const limited: LimitedAgent | undefined = a.isolation === 'limited' ? { name: agentTitle(a), ...(coreLines(a.isolationLines) ? { lines: coreLines(a.isolationLines)! } : {}), ...(a.isolationNote ? { note: a.isolationNote } : {}) } : undefined
  return (
    <li className="ap-provider ap-conn ap-conn--agent" data-agent-id={a.id} data-default={isDefault || undefined}>
      <div className="ap-provider__row">
        <span className="ap-conn__logo"><ProviderMark mark={markOfAgent(a.name)} /></span>
        <div className="ap-provider__head">
          {limited ? <span className="cai-nameline"><strong>{agentTitle(a)}</strong><LimitedBadge agent={limited} onOpen={() => setAbout(true)} /></span> : <strong>{agentTitle(a)}</strong>}
          <span className="ap-muted">{tr("pn.model.ModelSection.yourCodingAgent")}</span>
          {a.path && (a.status === 'ready' || a.status === 'needs_login') && (
            <span className="ap-muted ap-copynote" data-testid="agent-copy" title={a.path}>
              {a.version ? tr("connect.agent.copyUsed", { path: a.path, version: a.version }) : tr("connect.agent.copyUsedPath", { path: a.path })}
              {(a.otherCopies ?? []).map(o => <span key={o.path}><br />{o.version ? tr("connect.agent.copyOlder", { path: o.path, version: o.version }) : tr("connect.agent.copyOther", { path: o.path })}</span>)}
            </span>
          )}
          {about && limited && <LimitedSheet agent={limited} mode="info" onClose={() => setAbout(false)} />}
        </div>
        <div className="ap-conn__ctl">
          <div className="ap-provider__model"><span className="acira-menu-value">{tr("pn.model.ModelSection.itsOwnModel")}</span></div>
          <DefaultChoice name={a.name} checked={isDefault} disabled={false} onChange={() => (ack ? onDefault() : setAsking(true))} />
        </div>
        <AgentMenu name={agentTitle(a)} onStop={onStop} />
      </div>
      {/* a limited agent that is not confirmed (a new version, say): choosing it asks right here, in the same sheet; the confirm records the OK and chooses it */}
      {asking && <AckSheet id={a.id} onClose={() => setAsking(false)} onDone={() => { setAsking(false); onConfirmed() }} />}
    </li>
  )
}

export function ModelSection() {
  const providers = useApp(s => s.providers)
  const advancedOpen = useApp(s => s.settingsSection === 'agents') // a link to "Let other apps control Acira" opens the fold that holds it
  const codingAgent = useApp(s => s.codingAgent)
  const settings = useApp(s => s.settings)
  const agents = useCodingAgents()
  // no AI yet: the Connect component starts at its calm entry; otherwise at the ways (decided once, so connecting the first AI does not swap the view under the person)
  // a way's own view replaces the whole content (N7): the group title steps aside while one is open, so there is one header, never two
  const [inWay, setInWay] = useState(false)
  const startAt = useRef<'entry' | 'ways'>(providers.length === 0 && !codingAgent ? 'entry' : 'ways')
  // A3-03: an expired row's "Sign in" started its plan's sign-in. The Connect place is made anew, so it comes up on that sign-in's waiting view (the component re-attaches to a sign-in that waits, it
  // never starts another), and it is brought into view: a plan that signs in with a code shows the code there.
  const [connectRun, setConnectRun] = useState(0)
  const connectPlace = useRef<HTMLDivElement>(null)
  const showSignIn = () => { setConnectRun(n => n + 1); connectPlace.current?.scrollIntoView?.({ block: 'nearest' }) }
  const investigator = settings.investigator as { providerId?: string; model?: string } | undefined
  const invProvider = providers.find(p => p.id === investigator?.providerId)
  const localOnly = settings.localOnly === true
  const defaultId = typeof settings.defaultProviderId === 'string' ? settings.defaultProviderId : providers[0]?.id
  const engine = agents.view?.engine ?? (codingAgent?.id ?? '')
  const readyAgents = (agents.view?.agents ?? []).filter(a => a.status === 'ready' && (a.id === engine || a.selected))
  /** Default = what runs new chats: a provider (and no coding agent), or the coding agent. */
  const chooseProvider = async (p: ProviderInfo) => {
    await saveSetting('defaultProviderId', p.id)
    if (engine) await agents.choose('')
  }

  return (
    <div className="ap-model" id="settings-model">
      {(providers.length > 0 || readyAgents.length > 0) && (
      <ul className="ap-providers ap-conns">
        {providers.map(p => <ProviderRow key={p.id} p={p} isDefault={!engine && defaultId === p.id} onDefault={() => void chooseProvider(p)} onSignIn={showSignIn} />)}
        {readyAgents.map(a => <AgentRow key={a.id} a={a} isDefault={engine === a.id} ack={a.isolation !== 'limited' || !!a.acknowledged} onStop={() => void agents.choose('')} onConfirmed={() => void agents.check()} onDefault={() => void agents.choose(a.id, a.isolation === 'limited' && !a.acknowledged)} />)}
      </ul>
      )}
      {(providers.length > 0 || readyAgents.length > 0) && <p className="ap-muted ap-conns__note">{tr("pn.model.ModelSection.defaultIsTheAiNew")}</p>}
      {!inWay && <h4 className="ap-sub">{tr("pn.model.ModelSection.addAnAi")}</h4>}
      <div ref={connectPlace} className="ap-model__connect" data-way={inWay ? '' : undefined} data-has={providers.length > 0 || readyAgents.length > 0 ? '' : undefined}><ConnectPanel key={connectRun} start={startAt.current} layout="auto" onDone={() => void agents.check()} onViewChange={(_view, canGoBack) => setInWay(canGoBack)} /></div>
      {/* FLOW2 (RULED 12 Dec 2026, the team): "Let other apps control Acira" is a required feature: its switch is its own visible section, never inside the closed Advanced fold */}
      <EmbeddedSection id="agents" />
      <SettingsFold title={tr("browsersettings.advanced")} className="ap-adv" sectionClass="ap-adv-fold" open={advancedOpen}>
        <div className="ap-adv__body">
          <h4 id="settings-section-model-checker" className="ap-sub ap-sub--minor">{tr("pn.model.ModelSection.aiForSafetyChecks")}</h4>
          <p className="ap-muted">{tr("pn.model.ModelSection.checksUnfamiliarButtonsBeforeThey")}</p>
          <div className="ap-field">
            <span>AI</span>
            <MenuSelect className="ap-conn__pick" label={tr("pn.model.ModelSection.aiForSafetyChecks")} value={investigator?.providerId ?? ''} options={[{ value: '', label: tr("pn.model.ModelSection.sameAsYourTasks") }, ...providers.map(p => ({ value: p.id, label: `${providerName(p.kind, p.label)} (${prettyModel(p.model)})` }))]} onChange={v => void saveSetting('investigator', v ? { providerId: v, model: providers.find(p => p.id === v)?.model } : undefined)} />
          </div>
          {invProvider && <ModelSelect provider={invProvider} label={tr("pn.model.ModelSection.modelForSafetyChecks")} labelled value={investigator?.model ?? invProvider.model} onChange={m => void saveSetting('investigator', { providerId: invProvider.id, model: m })} />}
          <ModelChain />
          <h4 id="settings-section-model-helper" className="ap-sub ap-sub--minor">{tr("pn.model.ModelSection.aiForHelpers")}</h4>
          <p className="ap-muted">{tr("pn.model.ModelSection.whenAciraSplitsATask")}</p>
          <div className="ap-field">
            <span>AI</span>
            <MenuSelect className="ap-conn__pick" label={tr("pn.model.ModelSection.aiForHelpers")} value={typeof settings.helperProviderId === 'string' ? settings.helperProviderId : ''} options={[{ value: '', label: tr("pn.model.ModelSection.sameAsYourTasks") }, ...providers.map(p => ({ value: p.id, label: `${providerName(p.kind, p.label)} (${prettyModel(p.model)})` }))]} onChange={v => void saveSetting('helperProviderId', v || undefined)} />
          </div>
          <SpendingLimits />
          <label id="settings-section-model-local" className="ap-check ap-check--block">
            <input type="checkbox" checked={localOnly} onChange={e => void saveSetting('localOnly', e.target.checked)} />
            <span><strong>{tr("pn.model.ModelSection.localOnly")}</strong><br /><span className="ap-muted">{tr("pn.model.ModelSection.neverUseAnAiOn")}</span></span>
          </label>
        </div>
      </SettingsFold>
    </div>
  )
}

/** Exported for the first-run card and tests: the model names the Model page uses. */
export { agentTitle }
