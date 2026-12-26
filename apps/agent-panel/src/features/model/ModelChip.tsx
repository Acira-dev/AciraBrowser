// SPDX-License-Identifier: AGPL-3.0-only
// MDL-1 (audit 99): the model chip where the person types. It always shows the model the next message goes out with ("Claude Sonnet 5.5", "qwen3 8b · this computer") and
// opens the model menu. A pick (model, level, Fast) is for THIS chat and, at once, the default of this AI for new chats (PICK, 23 Nov: no separate "Use for new chats"; other chats keep their own pick). Changing is allowed between runs, never during one (the model of a running task is
// fixed), so a pick made while a task runs applies from the next message.
// MODEL-MENU (founder, 22 Nov): the menu is ONE menu in two levels (features/agent-choice/ModelMenu.tsx, shared with the New Tab box): level 1 is the AI in use (its models, its "Thinking"
// levels), level 2 the other connected AIs ("Choose another AI"). The expanded list of every model of every connection is gone.
// 21 Dec 2026 (the founder's design): in the message box the AI is its own logo, and pressing it opens "Your AI" INSIDE the box (AiSheet), never over it. A provider saved in Settings meanwhile is read
// again whenever it opens or the page comes back into view.
import { useEffect, useRef, useState } from 'react'
import { useCareFade } from '../../state/careWait'
import { AlertCircle, ChevronDown, Plus } from '@/ui/icons'
import { AiPicker } from '@browser/features/agent-ui/AiPicker'
import { Icon } from '@browser/features/agent-ui/icons'
import { agentEfforts } from '@browser/features/agent-choice/choice'
import { ModelMenu } from '@browser/features/agent-choice/ModelMenu'
import { UsageRing } from '@browser/features/usage/UsageRing'
import { useUsageFeed } from '@browser/features/usage/usage'
import './usageFeed'
import { canonPick, joinPick, keepEffort, modelOf, pickWords, splitChipName, splitPick, type MenuCurrent, type MenuOther } from '@browser/features/agent-choice/menu'
import type { ProviderInfo } from '../../ipc/types'
import { appStore, codingAgentProviderId, openSettings, patchPrefs, refreshCodingAgent, useApp } from '../../state/app'
import { activeRunOfChat, isTerminal, runsStore } from '../../state/runs'
import { useStore, useStoreShallow } from '../../state/store'
import { Popover } from '../../ui/Popover'
import { tr, useTr } from '../../ui/tr'
import { chosenModel, adoptChoice, connectionTitle, nameOfModel, pickAgent, pickEffort, pickModel, pickOnModel, refreshProviderList, sameModel, shortModelName, useModelChoices } from './modelChoice'
import { isKindLabel, useAiIdentity } from './aiIdentity'
import { AiLimitRing, useAiLimit } from './AiLimitRing'
import { CONNECTIONS_CHANGED } from './connectionsEvent'
import { ProviderMark, markOfAgent, markOfProvider } from './ProviderMark'
import { isIncludedAi } from './providerTemplates'
import './modelchip.css'
/** A connection's quiet state in the list of AIs: a plan whose sign-in ran out is signed out; a hosted key that was never saved needs setup. */
const stateOf = (p: ProviderInfo): MenuOther['state'] => (p.subscription && p.subscription.status === 'expired' ? 'signedout' : !p.hasKey && !p.local && !p.subscription && !p.preset && !isIncludedAi(p.kind) ? 'setup' : 'ready')

/** Everything the choice of the AI needs for one chat: what is in use, what else is connected, the picks and their words. One hook for the box's "Your AI" sheet and for the menu a button opens. */
export function useAiMenu(chatId: string, open: boolean, close: () => void) {
  const tr = useTr()
  const chosen = useStoreShallow(appStore, s => chosenModel(s, chatId))
  const me = useAiIdentity(chatId)
  const providers = useApp(s => s.providers)
  const codingAgent = useApp(s => s.codingAgent)
  const running = useStore(runsStore, s => { const r = activeRunOfChat(s, chatId); return !!r && !isTerminal(r.state) })
  // the models of the AI in use (cached for a few minutes; a list that cannot be read still holds the model in use), named at once
  const list = useModelChoices(chosen.provider)
  useUsageFeed(running) // USAGE: the ring at the chip reads the plan's usage again whenever a task ends
  // a provider added or removed in Settings (another tab) while this page waited: read the list again when the menu opens and when the page comes back into view
  useEffect(() => { if (open) void refreshProviderList() }, [open])
  // PICK: a default picked meanwhile in another place (the New Tab box, Settings) is read when a chat opens, so a new chat starts at what was picked last
  useEffect(() => { void refreshProviderList() }, [chatId])
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible') void refreshProviderList() }
    document.addEventListener('visibilitychange', onShow)
    // PICK: the panel is a view of its own: coming back to it (a click, a key) reads the defaults a pick in the New Tab box or Settings saved meanwhile
    window.addEventListener('focus', onShow)
    // ... and when main says what is connected / the default changed (the New Tab box saved a pick: every write is done when it says so)
    window.addEventListener(CONNECTIONS_CHANGED, onShow)
    return () => { document.removeEventListener('visibilitychange', onShow); window.removeEventListener('focus', onShow); window.removeEventListener(CONNECTIONS_CHANGED, onShow) }
  }, [])

  // the models of a coding agent that was just connected are still being read: the menu says so quietly and follows until they are there
  const loadingAgent = open && codingAgent?.loading === true
  useEffect(() => {
    if (!loadingAgent) return
    const timer = setInterval(() => { void refreshCodingAgent() }, 1500)
    return () => clearInterval(timer)
  }, [loadingAgent])
  const agentOwn = (name: string) => tr('nt.cb.agentOwn', { name })

  // level 1: the AI in use
  let current: MenuCurrent | null = null
  if (chosen.kind === 'provider' && chosen.provider) {
    const p = chosen.provider, modelId = chosen.modelId ?? p.model
    current = {
      key: `p:${p.id}`, title: connectionTitle(p), mark: markOfProvider(p),
      models: list?.models ?? [{ id: p.model, name: nameOfModel(p, p.model) }], modelId,
      ...(chosen.effort ? { effort: chosen.effort } : {}),
      ...(isIncludedAi(p.kind) ? { plan: true } : {}),
    }
  } else if (chosen.kind === 'agent' && codingAgent) {
    const models = (codingAgent.models ?? []).map(m => ({ ...m, ...agentEfforts(codingAgent, m.id) }))
    current = {
      key: `a:${codingAgent.id}`, title: codingAgent.name, mark: markOfAgent(codingAgent.name), models, modelId: chosen.modelId ?? codingAgent.currentModel ?? '',
      ...(chosen.effort ? { effort: chosen.effort } : {}), ...(models.length === 0 ? { ownSetting: agentOwn(codingAgent.name) } : {}), ...(codingAgent.loading && models.length === 0 ? { loading: true } : {}),
    }
  }
  // level 2: every connected AI (the one in use is checked)
  const others: MenuOther[] = providers.map(p => ({ key: `p:${p.id}`, title: connectionTitle(p), mark: markOfProvider(p), model: isIncludedAi(p.kind) ? tr("pn.model.ModelChip.aciraAuto") : nameOfModel(p, p.model), state: stateOf(p), ...(p.forbidden ? { forbidden: true } : {}), current: chosen.kind === 'provider' && chosen.provider?.id === p.id }))
  if (codingAgent) others.push({ key: `a:${codingAgent.id}`, title: codingAgent.name, mark: markOfAgent(codingAgent.name), model: codingAgent.models?.find(m => m.id === codingAgent.currentModel)?.name ?? agentOwn(codingAgent.name), state: 'ready', current: chosen.kind === 'agent' })

  const onModel = (id: string) => {
    if (!current) return
    // FIX-MENU: the pick remembered for the new model (else the default's, else this chat's when the new model takes it)
    const next = modelOf(current.models, id, sameModel)
    if (chosen.kind === 'provider' && chosen.provider) {
      const pick = pickOnModel(appStore.get(), chosen.provider.id, id, next, chosen.effort)
      pickModel(chatId, chosen.provider, id, pick)
      // PICK: the pick is also the default of this AI for new chats, at once
      void adoptChoice(chatId, chosen.provider, id, canonPick(next, pick))
    }
    else if (chosen.kind === 'agent' && codingAgent) pickAgent(chatId, codingAgent, id || undefined, id ? pickOnModel(appStore.get(), codingAgentProviderId(codingAgent.id), id, next, chosen.effort) : keepEffort(chosen.effort, next))
  }
  const onEffort = (level: string) => {
    if (!current) return
    // the model's own default is "nothing picked": nothing is sent, and the chip says nothing
    const own = modelOf(current.models, current.modelId, sameModel)?.defaultEffort
    setPick(joinPick(level === own ? undefined : level, splitPick(chosen.effort).fast))
  }
  // EFFORT-FIX: the Fast switch rides in the same pick as the level
  const onFast = (on: boolean) => {
    if (!current) return
    setPick(joinPick(splitPick(chosen.effort).level, on))
  }
  // PICK: a level or the Fast switch is for this chat and the default of this AI's model for new chats
  const setPick = (pick: string | undefined) => {
    if (!current) return
    pickEffort(chatId, chosen.kind === 'agent' ? { agent: codingAgent } : { provider: chosen.provider }, pick, current.modelId)
    if (chosen.kind === 'provider' && chosen.provider) void adoptChoice(chatId, chosen.provider, current.modelId, canonPick(modelOf(current.models, current.modelId, sameModel), pick))
  }
  const onAi = (key: string) => {
    if (key.startsWith('a:')) { if (codingAgent) pickAgent(chatId, codingAgent) } else { const p = providers.find(x => `p:${x.id}` === key); if (p) { const pick = pickOnModel(appStore.get(), p.id, p.model, undefined); patchPrefs(chatId, { providerId: p.id, modelId: undefined, effort: pick }); void adoptChoice(chatId, p, p.model, pick, true) } }
  }

  const mark = chosen.kind === 'provider' && chosen.provider ? markOfProvider(chosen.provider) : chosen.kind === 'agent' && chosen.agent ? markOfAgent(chosen.agent.name) : undefined
  // R101 E4 (UI-3): the menu works WHILE a task runs. The task in progress keeps the model it started with; the pick is for the next message (the chat's own model: prefs.modelId, sent with every `send`)
  // FIX-MENU: the chip and the run say the level actually used: a level the model does not offer (any more) is not worded (checked once its levels are really known)
  const shownPick = list && list.source !== 'saved' && chosen.kind === 'provider' ? canonPick(modelOf(list.models, chosen.modelId, sameModel), chosen.effort) : chosen.effort
  const effortWords = shownPick ? pickWords((id, p) => tr(id as never, p as never), shownPick) : ''
  const baseLabel = isKindLabel(chosen.label) && me.ai ? [me.ai, ...chosen.label.split(' · ').slice(1)].join(' · ') : chosen.label
  const label = effortWords ? `${baseLabel} · ${effortWords}` : baseLabel
  // the chip cuts the AI's name first and never the model; the tooltip has it all: "ChatGPT (your plan) · GPT-6.1 Sol · High"
  // SMOOTH 20: a connection that only has a KIND label ("Any OpenAI-compatible address (with headers)") never speaks as the AI in the chip: it wears the same name the start screen and the byline use
  const rawChip = splitChipName(shortModelName(chosen.label))
  const chip = rawChip.ai && isKindLabel(rawChip.ai) ? { ...rawChip, ai: me.ai } : isKindLabel(rawChip.model) ? { ...rawChip, model: me.model || me.ai } : rawChip
  const full = chosen.kind === 'provider' && chosen.provider ? [connectionTitle(chosen.provider), nameOfModel(chosen.provider, chosen.modelId ?? chosen.provider.model), effortWords].filter(Boolean).join(' · ') : label
  const baseTitle = running ? tr("pn.model.ModelChip.modelTheTaskInProgress2", { full: full }) : chosen.kind === 'none' ? tr("pn.model.ModelChip.connectAnAiToStart") : tr("pn.model.ModelChip.modelChangeItForThis2", { full: full })
  // FIX19: the AI chosen for this chat has a sign-in that ran out (the settings list says "expired"): the chip, its name and its tooltip say so, and the menu has the way back in. Same sentence key and same action as the chat's sign-in card.
  const signedOut = me.state === 'signedout'
  const expiredWords = signedOut ? tr('connect.signin.expired', { name: me.ai || me.title }) : ''
  const title = signedOut ? `${expiredWords} ${baseTitle}` : baseTitle
  const chipName = signedOut ? `${tr("pn.model.ModelChip.model", { label: label })}. ${expiredWords}` : tr("pn.model.ModelChip.model", { label: label })

  const signIn = signedOut ? { words: expiredWords, action: tr("pn.chat.ChatError.signInAgain"), onSignIn: () => { close(); openSettings('model') } } : undefined
  return {
    current, others, onModel, onEffort, onFast, onAi, sameModel, signIn, mark, name: chipName, title, signedOut, running, ai: me.ai || me.title,
    words: chosen.kind === 'none' ? tr("pn.model.ModelChip.connectAnAiToStart") : [chip.model, effortWords].filter(Boolean).join(' · '),
    onPlan: () => { close(); openSettings('plan') }, onAdd: () => { close(); openSettings('model') }, onManage: () => { close(); openSettings('model') },
  }
}

/** The AI in the message box: its own logo, which opens "Your AI" inside the box. */
export function AiButton({ chatId, open, onToggle, disabled, care }: { chatId: string; open: boolean; onToggle: () => void; disabled?: boolean; /** B15: the chat's own choice is still being read: nothing is drawn in the chip's place, then it fades in */ care?: 'wait' | 'in' }) {
  const ai = useAiMenu(chatId, false, () => undefined)
  const chip = useRef<HTMLButtonElement>(null)
  useCareFade(chip, care)
  // C2 (PLAN 3, 23 Dec): the AI's short name beside its mark, as the mode key shows "Ask first" (the name the rest of the panel uses: a sign-in plan's, else the provider's; never the model's version).
  // The press, the tooltip and the words a screen reader says are unchanged ("Model: Claude Sonnet 5.5"); a narrow row that is busy keeps only the mark (look.css)
  // The AI's own limit: a ring around the logo and the first line of the tooltip, only when this AI reports one. The model stays the second line (while a task runs, with what a new pick does)
  const limit = useAiLimit(ai.signedOut ? undefined : ai.current?.key)
  const tip = limit ? { title: `${limit.text}\n${ai.running ? ai.title : ai.name}` } : null
  return <button ref={chip} type="button" className="au-tb ap-aibtn" data-model-chip="" data-care={care} data-tip="" data-state={ai.signedOut ? 'signedout' : undefined} aria-expanded={open} aria-label={ai.name} title={ai.title} {...tip} disabled={disabled} onClick={onToggle}><AiLimitRing limit={limit} />{ai.mark ? <ProviderMark mark={ai.mark} size={16} /> : <Icon name="plus" />}{ai.ai ? <span className="au-tb__word" aria-hidden="true">{ai.ai}</span> : null}</button>
}
/** "Your AI" (src/features/agent-ui/AiPicker.tsx) for this chat. */
export function AiSheet({ chatId, onBack, onClose }: { chatId: string; onBack: () => void; onClose: () => void }) {
  const ai = useAiMenu(chatId, true, onClose)
  return <AiPicker current={ai.current} others={ai.others} onModel={ai.onModel} onEffort={ai.onEffort} onFast={ai.onFast} onAi={ai.onAi} onPlan={ai.onPlan} onAdd={ai.onAdd} onManage={ai.onManage} onBack={onBack} signIn={ai.signIn} sameModel={ai.sameModel} />
}

/** The same choice as a menu over a button with its own words (the error card's "Change model"), or over the AI's name. */
export function ModelChip({ chatId, asButton }: { chatId: string; asButton?: { label: string; primary?: boolean } }) {
  const [open, setOpen] = useState(false)
  const [opens, setOpens] = useState(0) // each opening starts at level 1 (the menu is mounted fresh)
  const trigger = useRef<HTMLButtonElement>(null)
  // opened with the keyboard (Enter / Space: a click with no pointer): the checked row takes the focus; opened with the pointer, the menu itself does (no ring on a row nobody pointed at)
  const byKey = useRef(false)
  const close = () => { setOpen(false); trigger.current?.focus() }
  const ai = useAiMenu(chatId, open, close)
  const toggle = (key: boolean) => { byKey.current = key; setOpen(o => { if (!o) setOpens(n => n + 1); return !o }) }
  return (
    <span className="ap-chip-wrap ap-mdl-wrap">
      {asButton
        ? <button ref={trigger} type="button" className={`ap-btn acira-button ${asButton.primary ? 'acira-button-primary ap-btn--primary' : 'acira-button-secondary'}`} data-model-chip="" aria-haspopup="dialog" aria-expanded={open} onClick={() => toggle(false)}>{asButton.label}</button>
        : <button ref={trigger} type="button" className="ap-chip ap-mdl-chip" data-model-chip="" {...(ai.signedOut ? { 'data-state': 'signedout' } : {})} aria-haspopup="dialog" aria-expanded={open} aria-label={ai.name} title={ai.title} onClick={e => toggle(e.detail === 0)}>
            {ai.mark ? <ProviderMark mark={ai.mark} size={14} /> : <Plus size={14} />}<span className="ap-chip__text ap-mdl-chip__name">{ai.words}</span><UsageRing connection={ai.current?.key} aiName={ai.ai} /><ChevronDown size={12} />
          </button>}
      <Popover closeOnQuestion open={open} onClose={() => setOpen(false)} triggerRef={trigger} maxH={400} label={tr("nt.cb.modelMenu")} side={asButton ? 'top' : 'bottom'} align="start" className="ap-pop--model acira-panel acira-panel-wide">
        {open && ai.signIn && <>
          {/* FIX19: the AI in use needs a new sign-in: the state in words on top of the menu, and the row IS the action (the chat's sign-in card opens the same place) */}
          <button type="button" className="acira-menu-row acira-menu-row-identity ap-mdl-signin" data-signin="" onClick={ai.signIn.onSignIn}>
            <AlertCircle size={16} className="acira-menu-icon" aria-hidden="true" />
            <span className="ap-mdl-signin__text"><span className="acira-menu-title">{ai.signIn.words}</span><span className="acira-menu-sub">{ai.signIn.action}</span></span>
            <span />
          </button>
          <div className="acira-menu-sep" role="separator" />
        </>}
        {open && <ModelMenu key={opens} current={ai.current} others={ai.others} label={tr("nt.cb.modelMenu")} focusChecked={byKey.current} sameModel={ai.sameModel} onModel={ai.onModel} onEffort={ai.onEffort} onFast={ai.onFast} onAi={ai.onAi} onPlan={ai.onPlan} onAdd={ai.onAdd} onManage={ai.onManage} />}
      </Popover>
    </span>
  )
}
