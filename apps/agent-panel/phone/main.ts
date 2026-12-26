// SPDX-License-Identifier: AGPL-3.0-only
// Acira phone page: pending approvals with Allow once / Deny / Stop this task / Stop all. Two ways to reach the PC with the SAME signed API
// (./link.ts): straight over the LAN (the page is served by the PC over plain http, so there is no WebCrypto: HMAC-SHA256 from @noble/hashes,
// see ./sign.ts) or through Acira Cloud's relay when the phone is away. LAN is preferred when it answers. The pairing secret comes from the QR
// code and stays on the two devices. The page can never create rules or choose "Always". All text comes from ./templates.ts and masked values
// sent by the PC; it is rendered with textContent only. The one picture is the approval's highlighted screenshot (W-GAPS-C2): sealed by the PC with this phone's
// pairing secret and bound to the card's id + digest (./picture.ts), shown only when it opens for THIS card; a protected or withheld page shows a sentence instead.

import { Connection, createLanLink, createRelayLink, isLanHost, parseRelayHint, type Credentials, type Link, type RelayHint } from './link'
import { PUSH_COPY, browserEnv, currentView, disable as disablePush, enable as enablePush, retryAnnounce, type PushTarget, type PushView } from './push'
import { openPicture, pictureDataUrl } from './picture'
import { base64urlToBytes, relayChannelName } from './sign'
import { relaySecure } from './seal'
import { w, lang } from './words'
import { COPY, detailRows, shownWholeOnPhone, titleFor, whereFor, type PhoneApproval } from './templates'

type Status = 'unpaired' | 'pairing' | 'connecting' | 'connected' | 'reconnecting' | 'revoked' | 'clock'

interface RunInfo {
  runId: string
  state: string
}

const LS_KEY = 'acira.phone.k'
const LS_DEVICE = 'acira.phone.d'
const LS_RELAY = 'acira.phone.r'

// the page's language and direction follow the phone's (words.ts)
try { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr' } catch { /* no document */ }

const state = {
  status: 'connecting' as Status,
  key: null as Uint8Array | null,
  deviceId: '',
  hint: null as RelayHint | null,
  via: null as 'lan' | 'relay' | null,
  pending: new Map<string, PhoneApproval>(),
  // R101 S1: whether this phone may Allow the locked kinds of question (the PC says so in its snapshot: only a phone paired over the encrypted relay), and the PC's sentence for the rest. Closed until told.
  full: false,
  sentence: '',
  runs: [] as RunInfo[],
  busy: new Map<string, string>(), // approval id -> message while sending / after the answer
  pictures: new Map<string, { status: 'loading' | 'ok' | 'none' | 'failed'; src?: string }>(), // approval id -> its screenshot (a data: URL) once it opened for that card
  notice: '',
  conn: null as Connection | null,
  push: 'unsupported' as PushView | 'busy', // notifications for a locked phone (hosted https page only): see ./push.ts
  pushChecked: false,
}

function read(name: string): string {
  try {
    return localStorage.getItem(name) ?? ''
  } catch {
    return ''
  }
}
function write(name: string, value: string): void {
  try {
    localStorage.setItem(name, value)
  } catch {
    /* private mode: the pairing will not survive a reload */
  }
}
function forget(): void {
  // Removed in Acira: stop the notifications too (best effort; the PC already dropped its copy of the token with the device).
  const target = pushTarget()
  if (target) void disablePush(target, browserEnv(), async () => false).catch(() => undefined)
  try {
    localStorage.removeItem(LS_KEY)
    localStorage.removeItem(LS_DEVICE)
    localStorage.removeItem(LS_RELAY)
  } catch {
    /* ignore */
  }
}

function deviceLabel(): string {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return w('main.android', 'Android phone')
  return w('main.phone', 'Phone')
}

// ---------------------------------------------------------------------------------------------
// links
// ---------------------------------------------------------------------------------------------

function makeConnection(): Connection {
  const creds: Credentials = { key: state.key as Uint8Array, deviceId: state.deviceId }
  // The LAN link only exists when this page was served by the PC itself; a copy hosted in the cloud has no LAN to talk to.
  const lan: Link | null = isLanHost(location.protocol, location.hostname) ? createLanLink(location.origin, creds) : null
  const relay: Link | null = state.hint ? createRelayLink(state.hint, creds) : null
  return new Connection({
    lan,
    relay,
    onFrame: (event, data, via) => onFrame(event, data, via),
    onStatus: (via, link) => {
      state.via = via
      if (link === 'up') { state.status = 'connected'; void checkPush() }
      else if (link === 'connecting') state.status = state.status === 'connected' || state.status === 'reconnecting' ? 'reconnecting' : 'connecting'
      else state.status = 'reconnecting'
      render()
    },
    onRejected: (_via, status, body) => {
      if (body?.error === 'clock') state.status = 'clock'
      else if (status === 401) {
        forget()
        stopConnection()
        state.key = null
        state.status = 'revoked'
      }
      render()
    },
  })
}

function stopConnection(): void {
  state.conn?.stop()
  state.conn = null
}

// ---------------------------------------------------------------------------------------------
// pairing from the QR fragment
// ---------------------------------------------------------------------------------------------

async function pairFromFragment(): Promise<boolean> {
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : ''
  if (!hash) return false
  const params = new URLSearchParams(hash)
  const k = params.get('k')
  const d = params.get('d')
  const r = params.get('r')
  history.replaceState(null, '', location.pathname) // the secret leaves the address bar at once
  if (!k || !d || !/^[A-Za-z0-9_-]{40,50}$/.test(k) || !/^[A-Za-z0-9_-]{8,40}$/.test(d)) return false
  state.key = base64urlToBytes(k)
  state.deviceId = d
  state.hint = parseRelayHint(r)
  state.status = 'pairing'
  render()
  const conn = makeConnection()
  try {
    const res = await conn.request('POST', '/api/pair', { name: deviceLabel() })
    if (res.status === 200) {
      write(LS_KEY, k)
      write(LS_DEVICE, d)
      if (r && state.hint) write(LS_RELAY, r)
      state.conn = conn
      return true
    }
    if (res.status === 401 && res.body?.error === 'clock') state.status = 'clock'
  } catch {
    /* fall through */
  }
  conn.stop()
  state.key = null
  state.deviceId = ''
  state.hint = null
  if (state.status !== 'clock') state.status = 'unpaired'
  state.notice = w('main.pairFail', 'Pairing did not work. The QR code may have expired.')
  return false
}

function loadStored(): boolean {
  const k = read(LS_KEY)
  const d = read(LS_DEVICE)
  if (!k || !d) return false
  state.key = base64urlToBytes(k)
  state.deviceId = d
  state.hint = parseRelayHint(read(LS_RELAY))
  return true
}

// ---------------------------------------------------------------------------------------------
// frames from the PC
// ---------------------------------------------------------------------------------------------

function onFrame(event: string, data: any, _via: 'lan' | 'relay'): void {
  if (event === 'hello') {
    state.pending = new Map((data.pending as PhoneApproval[]).map((a) => [a.id, a]))
    for (const [id, p] of state.pictures) if (p.status === 'failed') state.pictures.delete(id) // a fresh connection tries the pictures that did not come
    state.runs = data.runs ?? []
    state.full = data.full === true
    state.sentence = typeof data.onComputer === 'string' ? data.onComputer.slice(0, 200) : state.sentence
  } else if (event === 'approval') {
    const approval = data as PhoneApproval
    const fresh = !state.pending.has(approval.id)
    state.pending.set(approval.id, approval)
    if (fresh) alertUser()
  } else if (event === 'resolved') {
    const id = String(data.id)
    // Our own answer keeps its confirmation text for a moment (answer() clears the card); anything else goes at once.
    if (!state.busy.has(id)) state.pending.delete(id)
  } else if (event === 'runs') {
    state.runs = data.runs ?? []
  } else if (event === 'revoked') {
    forget()
    stopConnection()
    state.key = null
    state.status = 'revoked'
  }
  render()
}

// ---------------------------------------------------------------------------------------------
// answers
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// notifications (Web Push) for a locked phone
// ---------------------------------------------------------------------------------------------

/** Where Acira Cloud's phone-push function lives, from the relay hint in the QR code; null on the LAN page or without a relay hint. */
function pushTarget(): PushTarget | null {
  if (!state.hint || !state.key) return null
  return { functionsBase: `${state.hint.u.replace(/\/+$/, '')}/functions/v1`, anonKey: state.hint.a, channelId: relayChannelName(state.key).slice('acira-phone-'.length) }
}

/** Tells the PC (over the signed API) the token its phone-push calls must carry; null removes it. */
const announceToken = (token: string | null): Promise<boolean> =>
  state.conn ? state.conn.request('POST', '/api/push', { token }).then((res) => res.status === 200).catch(() => false) : Promise.resolve(false)

async function checkPush(): Promise<void> {
  const target = pushTarget()
  if (!target) return
  const env = browserEnv()
  if (!state.pushChecked) {
    state.pushChecked = true
    state.push = await currentView(target, env).catch(() => 'unsupported' as PushView)
    render()
  }
  if (state.push === 'on') await retryAnnounce(env, announceToken, { always: true }) // the PC may have restarted: it keeps the token, this is cheap insurance
}

async function toggleNotifications(): Promise<void> {
  const target = pushTarget()
  if (!target) return
  const env = browserEnv()
  const turningOff = state.push === 'on'
  state.push = 'busy'
  state.notice = ''
  render()
  try {
    state.push = turningOff ? await disablePush(target, env, announceToken) : await enablePush(target, env, announceToken)
  } catch {
    state.push = turningOff ? 'on' : 'off'
    state.notice = PUSH_COPY.failed
  }
  render()
}

function pushCard(): HTMLElement | null {
  const view = state.push
  if (view === 'unsupported' || view === 'unavailable') return null
  const root = el('section', 'push')
  root.append(el('h3', 'push-title', PUSH_COPY.heading))
  if (view === 'install-first') root.append(el('p', 'push-text', PUSH_COPY.installFirst))
  else if (view === 'denied') root.append(el('p', 'push-text', PUSH_COPY.denied))
  else if (view === 'busy') root.append(el('p', 'push-text', PUSH_COPY.working))
  else {
    root.append(el('p', 'push-text', view === 'on' ? PUSH_COPY.on : PUSH_COPY.off))
    const button = el('button', view === 'on' ? 'btn link-neutral' : 'btn', view === 'on' ? PUSH_COPY.disable : PUSH_COPY.enable)
    button.addEventListener('click', () => void toggleNotifications())
    root.append(button)
  }
  return root
}

function alertUser(): void {
  try {
    navigator.vibrate?.([200, 100, 200])
  } catch {
    /* not supported */
  }
}

async function answer(approval: PhoneApproval, choice: 'allow_once' | 'deny'): Promise<void> {
  if (state.busy.has(approval.id) || !state.conn) return
  state.busy.set(approval.id, COPY.sending)
  render()
  try {
    const res = await state.conn.request('POST', '/api/answer', { id: approval.id, digest: approval.digest, choice })
    if (res.status === 200) {
      state.busy.set(approval.id, choice === 'allow_once' ? COPY.allowed : COPY.denied)
      setTimeout(() => {
        state.pending.delete(approval.id)
        state.busy.delete(approval.id)
        render()
      }, 1500)
    } else if (res.status === 403 && (res.body as { error?: string } | undefined)?.error === 'approve_on_computer') {
      // The PC refused it on this connection: the question stays pending there. Say so, in the PC's words.
      state.busy.delete(approval.id)
      const said = (res.body as { text?: unknown }).text
      state.sentence = typeof said === 'string' && said ? said.slice(0, 200) : state.sentence
      state.notice = state.sentence || COPY.onComputer
    } else if (res.status === 409) {
      state.busy.set(approval.id, COPY.already)
      setTimeout(() => {
        state.pending.delete(approval.id)
        state.busy.delete(approval.id)
        render()
      }, 2000)
    } else {
      state.busy.delete(approval.id)
      state.notice = COPY.failed
    }
  } catch {
    state.busy.delete(approval.id)
    state.notice = COPY.failed
  }
  render()
}

async function stop(scope: 'run' | 'all' | 'pause', runId?: string): Promise<void> {
  try {
    const res = await state.conn!.request('POST', '/api/stop', scope === 'all' || scope === 'pause' ? { scope } : { scope, runId })
    state.notice = res.status === 200 ? (scope === 'pause' ? COPY.paused : COPY.stopped) : COPY.failed
  } catch {
    state.notice = COPY.failed
  }
  render()
}

// ---------------------------------------------------------------------------------------------
// rendering (textContent only)
// ---------------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const STATUS_TEXT: Record<Status, string> = {
  unpaired: COPY.unpaired,
  pairing: COPY.pairing,
  connecting: COPY.connecting,
  connected: COPY.connected,
  reconnecting: COPY.reconnecting,
  revoked: COPY.revoked,
  clock: COPY.clock,
}

function statusText(): string {
  // unpaired / removed / clock: the message under the bar says what to do, so the bar only names the state
  if (state.status === 'unpaired') return COPY.unpairedShort
  if (state.status === 'revoked') return COPY.revokedShort
  if (state.status === 'clock') return COPY.clockShort
  if (state.status === 'reconnecting' && state.hint && state.via !== 'lan' && !relaySecure()) return COPY.needSecure // a plain-http page has no Web Crypto: the relay needs the https page (review L4)
  if (state.status === 'connected' && state.via) return `${COPY.connected} ${state.via === 'lan' ? COPY.viaLan : COPY.viaRelay}`
  return STATUS_TEXT[state.status] ?? ''
}

/** The approval's screenshot (the page with the place the answer is about outlined), or the sentence that says why there is none. Never the page's own text. */
function pictureBlock(approval: PhoneApproval): HTMLElement | null {
  if (approval.picture === 'sensitive') return el('p', 'shot-note', COPY.pictureSensitive)
  if (approval.picture === 'withheld') return el('p', 'shot-note', COPY.pictureWithheld)
  if (approval.picture !== 'available') return null
  const have = state.pictures.get(approval.id)
  if (!have) {
    void loadPicture(approval)
    return null
  }
  if (have.status === 'failed') return el('p', 'shot-note', COPY.pictureFailed)
  if (have.status !== 'ok' || !have.src) return null
  const img = el('img', 'shot')
  img.alt = COPY.pictureAlt
  img.decoding = 'async'
  img.src = have.src
  return img
}

async function loadPicture(approval: PhoneApproval): Promise<void> {
  state.pictures.set(approval.id, { status: 'loading' })
  try {
    const res = state.conn && state.key ? await state.conn.request('POST', '/api/approval-image', { id: approval.id, digest: approval.digest }) : null
    if (res && (res.status === 404 || res.status === 409)) state.pictures.set(approval.id, { status: 'none' })
    else {
      // the picture is shown only when it opens for THIS card: same id, same digest, sealed with this phone's own secret
      const same = res?.status === 200 && res.body?.id === approval.id && res.body?.digest === approval.digest
      const jpeg = same ? openPicture(state.key!, approval.id, approval.digest, res!.body) : null
      state.pictures.set(approval.id, jpeg ? { status: 'ok', src: pictureDataUrl(jpeg, String(res!.body.mime)) } : { status: 'failed' })
    }
  } catch {
    state.pictures.set(approval.id, { status: 'failed' })
  }
  render()
}

function card(approval: PhoneApproval): HTMLElement {
  const root = el('article', 'card')
  const head = el('div', 'card-head')
  const dot = el('span', 'dot')
  if (approval.profile.color && /^#[0-9a-f]{3,8}$/i.test(approval.profile.color)) dot.style.backgroundColor = approval.profile.color
  head.append(dot, el('span', 'who', approval.profile.label || approval.profile.name || 'Acira'))
  if (approval.profile.emailMasked) head.append(el('span', 'email', approval.profile.emailMasked))
  root.append(head)
  if (approval.notInRequest) root.append(el('p', 'banner', COPY.notInRequest))
  root.append(el('h2', 'title', titleFor(approval.actionClass)))
  root.append(el('p', 'where', whereFor(approval)))
  const rows = detailRows(approval.values)
  if (rows.length) {
    const list = el('dl', 'details')
    for (const [key, value] of rows) list.append(el('dt', undefined, key), el('dd', undefined, value))
    root.append(list)
  }
  // Q-SEC2 (board #3): a grouped approval lists every item the one yes covers
  if (Array.isArray(approval.groupItems) && approval.groupItems.length) {
    const items = el('ul', 'group-items')
    for (const label of approval.groupItems) items.append(el('li', undefined, String(label)))
    root.append(el('p', 'where', `${approval.groupItems.length} actions with one answer:`), items)
  }
  const shot = pictureBlock(approval)
  if (shot) root.append(shot)
  const message = state.busy.get(approval.id)
  if (message) {
    root.append(el('p', 'sending', message))
    return root
  }
  const actions = el('div', 'actions')
  const locked = approval.needsComputer === true && !state.full
  const whole = shownWholeOnPhone(approval) // B4: a step this card cannot show whole is not offered an Allow, on any phone
  if (!whole) root.append(el('p', 'sending', COPY.reviewOnComputer))
  else if (locked) root.append(el('p', 'sending', state.sentence || COPY.onComputer))
  if (approval.choices.includes('allow_once') && !locked && whole) {
    const allow = el('button', 'btn primary', COPY.allow)
    allow.addEventListener('click', () => void answer(approval, 'allow_once'))
    actions.append(allow)
  }
  if (approval.choices.includes('deny')) {
    const deny = el('button', 'btn', COPY.deny)
    deny.addEventListener('click', () => void answer(approval, 'deny'))
    actions.append(deny)
  }
  root.append(actions)
  const stopTask = el('button', 'btn link', COPY.stopTask)
  stopTask.addEventListener('click', () => void stop('run', approval.runId))
  root.append(stopTask)
  return root
}

function render(): void {
  const app = document.getElementById('app')
  if (!app) return
  const count = state.pending.size
  document.title = count ? `(${count}) Acira` : 'Acira'
  for (const id of [...state.pictures.keys()]) if (!state.pending.has(id)) state.pictures.delete(id) // answered, expired or stopped: its picture goes with it
  app.replaceChildren()
  const bar = el('header', 'bar')
  bar.append(el('strong', 'brand', 'Acira'), el('span', `status ${state.status}`, statusText()))
  app.append(bar)
  if (state.notice) app.append(el('p', 'notice', state.notice))
  if (state.status === 'unpaired' || state.status === 'revoked' || state.status === 'clock') {
    app.append(el('p', 'empty', STATUS_TEXT[state.status]))
    return
  }
  const list = el('main', 'list')
  if (count === 0) list.append(el('p', 'empty', COPY.empty))
  for (const approval of state.pending.values()) list.append(card(approval))
  const push = pushCard()
  if (push) list.append(push)
  app.append(list)
  const footer = el('footer', 'foot')
  const stopAll = el('button', 'btn danger', COPY.stopAll)
  stopAll.addEventListener('click', () => void stop('all'))
  if (state.runs.length) footer.append(el('p', 'runs', `${state.runs.length} task${state.runs.length === 1 ? '' : 's'} running`))
  footer.append(stopAll)
  // ENTERPRISE control 3a (ENT2): the kill switch. It stops everything and keeps the agent paused; only this computer resumes it.
  const pauseAgent = el('button', 'btn', COPY.pauseAgent)
  pauseAgent.addEventListener('click', () => void stop('pause'))
  footer.append(pauseAgent)
  app.append(footer)
}

async function start(): Promise<void> {
  state.status = 'connecting'
  render()
  if (location.hash && (await pairFromFragment())) {
    state.conn?.start()
    return
  }
  if (!state.key && loadStored()) {
    state.conn = makeConnection()
    state.conn.start()
    return
  }
  state.status = 'unpaired'
  render()
}

void start()
