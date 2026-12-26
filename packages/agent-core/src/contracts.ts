// SPDX-License-Identifier: AGPL-3.0-only
// Acira agent-core shared contracts. OWNED BY THE LEAD. Builders code against these
// types and must not edit this file; send a REQUEST (status file) for changes.
// v1 FROZEN 16 Nov 2026 ~09:10 UTC. After the freeze, changes are additive only.
// Names follow .scratch/council/40-final-plan.md §3.

// ===========================================================================
// Browser host — implemented in Electron main (desktop/agent/browser-host.cjs, stream F)
// over the browser's tab Map and desktop/page-debugger.cjs leases. agent-core never imports electron.
// ===========================================================================

export type TabId = string
export type ProfileId = string

export interface TabInfo {
  tabId: TabId
  /** Browser profile that owns the tab's partition. Always from main, never from the model. */
  profileId: ProfileId
  url: string
  title: string
  visible: boolean
  claim?: TabClaim
}

export type TabClaimMode = 'owned' | 'borrowed'

export interface TabClaim {
  runId: string
  workerId: string
  mode: TabClaimMode
}

export interface ProfileInfo {
  profileId: ProfileId
  name: string
  color?: string
  email?: string
  isDefault: boolean
  /** Private / Tor / secured profiles can never be granted or used by the agent. */
  restricted: boolean
}

/** CDP transport for one tab, backed by a page-debugger lease (claim recipe: focus emulation etc. applied by the host). */
export interface CdpTransport {
  send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>
  /** Handler gets params and sessionId ('' for root page). Returns unsubscribe. */
  on(event: string, handler: (params: any, sessionId: string) => void): () => void
  /** Increments on detach/reattach; refs from older epochs are stale. */
  epoch(): number
  release(): void
}

export interface OpenTabOptions {
  url: string
  profileId: ProfileId
  background: boolean
  afterTabId?: TabId
  /** UX3 a2 (additive): the helper this tab is opened for (never set for the lead): the shell opens a helper's tab in the background whatever `background` says. */
  workerId?: string
}

export interface NotifyOptions { title: string; body: string; tag?: string; chatId?: string }

export interface VaultFillRequest {
  runId: string
  tabId: TabId
  profileId: ProfileId
  /** The saved item. Absent for a generated password (fields 'new_password') and for op 'save_generated'. */
  itemId?: string
  revision?: number
  /** Field refs resolved by A's resolveTargetFacts. 'totp': the saved login's current 2FA code (one field, or one box per digit); 'new_password': a password the shell generates (password + confirmation). */
  fields: Array<{ target: TargetFacts; part: 'username' | 'password' | 'card_number' | 'card_name' | 'card_exp' | 'card_exp_month' | 'card_exp_year' | 'totp' | 'new_password' | 'csc' | 'mailcode' }>
  /** Mail codes: the vault reads the code the site e-mailed the person and types it (fields all 'mailcode'). The request names only WHEN the page asked and the page's own words; never a code. */
  mail?: { askedAtMs: number; context?: string }
  /** 'save_generated': after the sign-up / password change worked, store the password the shell generated for this tab (no fields). */
  op?: 'save_generated' | 'check_generated' | 'security_code_focus' | 'security_code_status' | 'open_mail_link'
  /** save_generated: the username or email the form was filled with (not a secret), or replaceItemId to change an existing saved login. */
  username?: string
  replaceItemId?: string
  /** One masked line for the Windows Hello box ('Sign in to accounts.google.com as jo...@gmail.com'): what this use approves. Never a secret. */
  display?: string
}

/**
 * VAULT1 (A): how a saved-login / 2FA / card fill was verified, as a fixed code: 'hello' = a fresh OS verification was answered for this fill, 'two_step' = the check of the username page was reused
 * (password-only step), 'bridge' = a connected password manager supplied it, 'test' = the test gate of an unpackaged test run, 'unknown' = the shell could not tell for certain (never a guess).
 */
export type VaultMethod = 'hello' | 'two_step' | 'bridge' | 'test' | 'unknown'
/** VAULT1: what the shell tells the tool while one fill runs. `verifying(true)` while the person is waited for (the OS prompt is up), `verifying(false)` when that wait ends; `verified(method)` once a fill went through. */
export interface VaultFillNotes {
  verifying?(on: boolean, info: { verifier: 'windows' | 'mac' | 'system' }): void
  verified?(method: VaultMethod): void
}

/** TABLOAD: see BrowserHost.armLoad. */
export interface LoadWatch {
  wait(ms: number, signal?: AbortSignal): Promise<{ state: 'committed' | 'failed' | 'timeout' | 'gone' | 'aborted'; error?: { code: number; name: string } }>
  dispose(): void
}

export interface BrowserHost {
  /**
   * TABLOAD, optional: watch whether the tab's page really LOADS (a main-frame navigation commits), from the browser's own events (nothing polls the page). Arm it BEFORE the navigation starts.
   * `fresh` = the tab was just opened on the address itself (a commit that already happened counts). `wait(ms)` answers 'committed', 'failed' (a main-frame load error, with its code and name),
   * 'timeout' (nothing committed in `ms`), 'gone' (the tab closed) or 'aborted' (the signal). Absent = the host cannot tell: the tool trusts the navigation as before.
   */
  armLoad?(tabId: TabId, opts?: { fresh?: boolean }): Promise<LoadWatch | undefined>
  /** TABLOAD, optional: stop the tab's load in progress (webContents.stop). */
  stopLoading?(tabId: TabId): Promise<void>
  /** TABLOAD, optional: one `[acira-tab]` log line (QA runs) about what the tool did: 'retry' | 'gave_up' | 'retried_ok'. No page content, no personal data. */
  noteLoad?(tabId: TabId, what: 'retry' | 'gave_up' | 'retried_ok', detail?: string): void
  /** R101 amzfix, optional: the tab was opened on the agent layer's holding page and then navigated browser-initiated: take the holding page out of its history (back never lands on it). */
  dropHoldingPage?(tabId: TabId): Promise<void>
  /** TABLOAD, optional: the request guard saw one more request of this tab (for the diagnostics line only). */
  noteGuardRequest?(tabId: TabId): void
  /**
   * S2 (scheme allowlist): the shell refuses OS protocol hand-offs (mailto:, tel:, ms-settings:, app schemes) from a tab the agent is acting
   * on. The runtime calls this right before running an action the PERSON named and approved (a user-named non-web address), so that one
   * hand-off (this tab, this exact URL, a few seconds) may reach the shell's own "Open <app>?" question. Optional.
   */
  allowExternalProtocolOnce?(tabId: TabId, url: string): void
  /**
   * R101 P3 (H4), optional: the shell cancelled the last navigation of this agent-held tab because the browser's safety lists (phishing / malware / look-alike / Safe Browsing) flag the address.
   * Returns it once (then forgets it). The navigating tools turn it into a stop for the step: nothing past the browser's warning is ever opened for an agent run.
   */
  takeFlaggedNavigation?(tabId: TabId): { url: string; host: string; source: string } | undefined
  /**
   * R1-WEBLANG, optional: save the file at a web address through the browser's own download manager (the tab's profile, cookies and filters; the executable / trial gates of agent tabs apply)
   * whatever the file type: Chromium shows a PDF or an image in a tab instead of saving it, so opening the address never downloads it. Answers when the download has begun (the file name the browser
   * chose), or why it did not: 'blocked' (a gate refused it), 'not_started' (nothing began in 8 s), 'no_page' (the tab is gone), 'bad_url'. A host without it falls back to opening the address.
   */
  downloadUrl?(tabId: TabId, url: string, opts?: { noAsk?: boolean }): Promise<{ ok: true; filename?: string } | { ok: false; why: 'blocked' | 'not_started' | 'no_page' | 'bad_url' } | { ok: false; why: 'asked'; /** DL2: the person is being asked about THIS file; the answer ends it ('allowed' = a one-time pass exists: start the same address once more) */ ask: Promise<'allowed' | 'denied' | 'timeout' | 'stopped'> }>
  /**
   * EXEC5a item 5, optional: watch the downloads the tab's page starts from NOW on (arm it BEFORE the click / navigation that may start one: Skyvern handler.py 1768-1800 false-click probe,
   * openclaw pw-download-capture.ts arm-first order). `report` says what the browser's own download manager did with each item (file name, size, state), waiting up to `waitMs` for items still
   * in progress; it only REPORTS (the download rules, scans and save locations are the shell's and are not touched). `dispose` removes the listener. Undefined = the tab is gone.
   */
  /** DL3 `opts`: the step is the agent's own click: while the watch lives, the tab's gate credits as "started by the agent" ONLY the item whose first address is `expectUrl` (the element's own target) or, when no target is known, the first item the step creates, once; any other download of the tab in that time is dropped as the page's own. */
  armDownloads?(tabId: TabId, opts?: { expectUrl?: string; strict?: boolean }): Promise<DownloadWatch | undefined>
  listProfiles(): Promise<ProfileInfo[]>
  activeProfileId(): Promise<ProfileId>
  listTabs(): Promise<TabInfo[]>
  getTab(tabId: TabId): Promise<TabInfo | undefined>
  activeTab(): Promise<TabInfo | undefined>
  /**
   * PAGE1, optional: the ordinary web tabs of the ONE window the person is working in right now (the window of the chat they started a task from), most recently used first. Never another window's tab,
   * never a private / Tor / secured tab, never a tab of a restricted profile, never an Acira page. It exists for a chat started from the New Tab page, where `activeTab()` is the chat itself (not a web page):
   * the runtime tells the model title + site only, and attaches one of them only when the person's own words point at it. Absent = such a chat sees no tab.
   */
  windowTabs?(): Promise<TabInfo[]>
  openTab(opts: OpenTabOptions): Promise<TabInfo>
  closeTab(tabId: TabId): Promise<void>
  activateTab(tabId: TabId): Promise<void>
  /**
   * W-SIGNIN: the page of a provider's sign-in belongs to the PERSON, not to a task: an ordinary tab next to the one they are on (never an agent page: not in a chat's group, not swept, not
   * claimed, no debugger, no injected script, never driven or read by the agent). Optional: a host without it falls back to openTab / closeTab / activateTab.
   */
  personTabs?: {
    open(opts: { url: string; afterTabId?: TabId }): Promise<{ tabId: TabId }>
    /** The tab the person is looking at right now, whatever it is (Settings, a chat, a website): used only to come back to it. */
    current(): Promise<TabId | undefined>
    select(tabId: TabId): Promise<void>
    close(tabId: TabId): Promise<void>
    /** Fires once when the tab is gone from the browser (the person closed it, or `close` ran). Returns the unsubscribe. */
    onClosed(tabId: TabId, cb: () => void): () => void
  }
  /** Lease + claim recipe. Null => page_busy (debugger held exclusively elsewhere, e.g. DevTools). */
  acquireCdp(tabId: TabId, owner: string, opts?: { observeOnly?: boolean }): Promise<CdpTransport | null>
  /** HL1: true on a host that describes every capture it is asked to (`meta: true`); a box is then never placed on a picture that came back without its description. */
  readonly describesCaptures?: boolean
  /** Viewport JPEG (capturePage, CDP fallback, 10 s cap, one at a time). Masks password/card/OTP fields. */
  captureTab(tabId: TabId, opts?: { quality?: number; mask?: boolean; /** AP-1: also describe how CSS pixels map onto the picture (non-enumerable `captureMeta` on the returned bytes). */ meta?: boolean; /** AP-4: paint solid boxes over these viewport rects in the main process before the picture leaves the host. The only way a tab whose capture is withheld (a vault fill is on screen) can be captured, and only if the page still shows exactly this viewport. */ paint?: CapturePaint }): Promise<Uint8Array>
  /** UX3 a2 (additive): `opts.workerId` is the worker that claims the tab ('root' = the lead; a helper's id otherwise): the shell keeps a helper's tab in the background and never selects it. A host that ignores it behaves as before. */
  prepareAgentTab(tabId: TabId, runId: string, opts?: { workerId?: string }): Promise<void>
  /**
   * UX3 a2 (additive): `opts.workerId` is the worker whose claim ends; `changed` is the core's record that a write step was sent on the tab (true: a helper's page stays for the person to check, false: it may close);
   * `takenOver`: the person acted on the tab (never closed). Absent = the host's own watch, as before.
   */
  releaseAgentTab(tabId: TabId, opts?: { workerId?: string; changed?: boolean; takenOver?: boolean }): Promise<void>
  /** Round 101: `opts.chatId` is the chat the run belongs to (one browser tab group per chat, named after `title`). A host that does not know it groups by run. UX3 a2: `opts.workerId` marks a helper's tabs. */
  groupTabs(runId: string, tabIds: TabId[], title: string, opts?: { chatId?: string; workerId?: string }): Promise<void>
  /** In-page "Acira is working · Stop" pill / glow / takeover bar. */
  setWorkingIndicator(tabId: TabId, state: { mode: 'off' | 'working' | 'checking' | 'user_control' | 'recording'; label?: string; account?: ProfileRef; /** user_control only: why Acira paused (fixed banner text per reason); 'offer' (SHOP2) is no pause: a site refused the task and the person may open it themselves */ help?: 'login' | 'two_factor' | 'captcha' | 'other' | 'card_code' | 'offer'; /** user_control only: the wall is gone, offer "Hand back" */ ready?: boolean; /** AUTO1, user_control only: the run continues by itself at this time (ms since the epoch) unless the person says "Not yet" or touches the tab */ auto?: { endsAt: number } }): Promise<void>
  /** CLICKMARK (optional): where the agent is about to click, type or select on a tab (the element's box, page CSS px), for the browser's pointer overlay. Decoration only: synchronous, never throws. */
  showAgentTarget?(tabId: TabId, mark: { kind: 'click' | 'type' | 'select' | 'end'; box?: { x: number; y: number; width: number; height: number } }): void
  notify(opts: NotifyOptions): Promise<void>
  openFileDialog(opts: { title: string; multiple: boolean }): Promise<string[]>
  /**
   * SHEETS1 (additive): the ONE guarded use of the person's system clipboard by the agent: a paste of a block of cells into a grid editor, a copy of a range out of one (tools/grid.ts). The shell keeps
   * everything the clipboard held (every format it can rebuild), puts `write` on it (or clears it for `read`), runs `fn` (the trusted Ctrl+V / Ctrl+C in the tab), reads what is on it afterwards (`read`) and
   * puts the person's own content back, verified (`restored`). When that content cannot be rebuilt exactly it is NOT touched: refused 'unrestorable'. Absent = no clipboard route: the tool types instead.
   */
  clipboardSession?<T>(
    opts: { write?: string; read?: boolean },
    fn: () => Promise<T>,
  ): Promise<{ ok: true; value: T; text: string; restored: boolean } | { ok: false; refused: 'unrestorable' | 'unavailable' | 'busy'; /** unrestorable: the NAMES of the formats that cannot be rebuilt (never their content). */ detail?: string }>
  /** Human typed/clicked inside a tab (auto-takeover). */
  onUserInput(handler: (tabId: TabId) => void): () => void
  onTabClosed(handler: (tabId: TabId) => void): () => void
  /** Page-initiated navigation/popup/download on a tab (re-enters the gate). Return false to cancel. */
  onPageNavigation(handler: (e: {
    tabId: TabId; url: string; kind: 'navigate' | 'redirect' | 'popup' | 'download'
    /** WP-A (SC-10): agent input on that tab in the last 15 s / a person's input / the page started it. With pageInitiated the REQUEST is parked until the handler settles. */
    acting?: boolean; human?: boolean; pageInitiated?: boolean
    /** FIX24: the HTTP method of the navigation when the host knows it (absent = not known): a form allowance is refused for anything but GET. */
    method?: string
    /** FIX28 (R8-02): the method is known only when the navigation's request reaches the network pipeline (the shell parks it there): the host answers it then (undefined = never learned: a form allowance is refused). */
    methodOf?: () => Promise<string | undefined>
  }) => boolean | Promise<boolean>): () => void
  /**
   * R101 GOPEN (optional): while a quarantine trial is armed the shell denies a popup of the held page; before denying it asks this synchronous judge whether the page-opened window is one the run adopts
   * (it then opens, and is not a side effect to ask about). `acting` = agent input on the opener's tab a moment ago.
   */
  setPopupJudge?(judge: ((e: { tabId: TabId; url: string; openerUrl: string; acting: boolean }) => boolean) | null): void
  /**
   * Observe-only private-network subrequests from a tab. SEC-REAL-1 r2: also every response of an agent tab whose CONNECTED address
   * (`ip`, from the network stack) is private, and every main-frame response with its address (`mainFrame`), so a name that resolved
   * public and connected private (DNS rebinding) is caught at connect time.
   */
  observePrivateNetwork(handler: (e: { tabId: TabId; url: string; ip?: string; mainFrame?: boolean }) => void): () => void
  /**
   * R101 W-GAPS-A, optional: ask the browser's OWN ad / tracker engine whether an address is an advertisement (a frame's address or a link). Read-only (nothing is blocked) and
   * independent of whether protection is switched on for the site. Absent or false = the engine has no opinion.
   */
  classifyAd?(url: string, o: { type: 'frame' | 'link'; sourceUrl?: string }): boolean
  /** W-GAPS-C2: a browser prompt (client certificate, passkey, print dialog, payment sheet) was refused in a tab (or pop-up) a run holds; the run tells the person once per task. Optional. */
  /** False when no browser window could take a page of the agent's (all closed, or only private ones). A host without it always can. */
  hasUsableWindow?(): boolean
  onPromptDismissed?(handler: (e: { tabId: TabId; kind: 'client_certificate' | 'passkey' | 'passkey_passive' | 'print' | 'payment' | 'http_auth'; url: string }) => void): () => void
  /**
   * R101 DEMO-E (additive, optional): the browser's network part (Chromium's network service) crashed and restarted. Requests that were in flight are gone and a page that was loading may be incomplete: the runtime marks
   * every live run's tabs as needing a fresh look and tells the model once. The shell has already failed what it held (desktop/agent/network-recovery.cjs) when this fires.
   * R101 NETRECOVER: the handler is called with no argument or 'restarted' when the service went away (every run PAUSES: no tool call starts, nothing held is released, no approval is consumed), then once with 'proven'
   * (the shell showed that its interception still sees requests: the runs go on from the exact step, one quiet line each) or 'unproven' (it could not: every run is stopped, with its own reason).
   */
  onNetworkRestart?(handler: (phase?: 'restarted' | 'proven' | 'unproven', detail?: { quiet?: boolean }) => void): () => void
  /** R101 NETRECOVER fix 1: runs the proof again now (the shell's canary, same rule and limit as after a restart). Resolves true when it succeeded; on success the shell also fires 'proven' through onNetworkRestart. Called by the dispatcher door while the last proof stays failed. */
  proveNetwork?(): Promise<boolean>
  /** SEC-REAL-1 r2: the addresses a host name resolves to through the browser's own resolver (host rules, hosts file, DNS). Optional. */
  resolveHost?(hostname: string): Promise<string[]>
  /** R101 LABELTWIN: the resolver pre-check of the credential-less twin: like resolveHost; null = this host has no resolver (a QA fixture host): the twin's own connection check applies. */
  twinResolveHost?(hostname: string): Promise<string[] | null>
  vault: {
    list(profileId: ProfileId, origin?: string): Promise<VaultItemMeta[]>
    /** Fills inside withUnlockedItem (Windows Hello). Never returns secret values. `notes` (VAULT1, optional): the shell reports the wait for the OS check and how the fill was verified; never a secret. */
    fill(req: VaultFillRequest, signal: AbortSignal, notes?: VaultFillNotes): Promise<ToolResult<{ filled: true }>>
  }
  imports: {
    sources(): Promise<Array<{ id: string; name: string }>>
    runBrowserImport(sourceId: string, profileId: ProfileId): Promise<{ imported: number; skipped: number }>
    passwordsCsv(profileId: ProfileId, path: string): Promise<{ imported: number; skipped: number }>
  }
  /**
   * Read-only access to the browser's own history and bookmarks for ONE profile (A2, additive; AC-18). Optional: a host without it makes
   * history_search / bookmarks_search answer "not available". Never returns private-window visits (they are not recorded) and refuses
   * restricted profiles. The agent only ever passes its own (home) profile id.
   */
  browserData?: {
    searchHistory(q: { profileId: ProfileId; query: string; limit: number; sinceMs?: number }): Promise<BrowserDataVisit[]>
    searchBookmarks(q: { profileId: ProfileId; query: string; limit: number }): Promise<BrowserDataBookmark[]>
  }
  /**
   * D2 (additive, optional): where generated files go and which local files the agent may read. A host without it makes the
   * create_* / export_table / read_file tools answer "not available here". The shell implements it (desktop/agent/documents.cjs).
   */
  documents?: DocumentHost
  /**
   * Quarantine trial host (WP-A/WP-B, optional). Absent => no trial: every quarantine case takes the existing pre-click path.
   * See the "Quarantine trial" section below.
   */
  trial?: TrialHost
  /**
   * The browser shell expects the quarantine trial (it is on in this build). When it is expected and `trial` is absent (its module did not load), no task starts: the person is told, never a silent fallback
   * to the pre-click path. Absent or false: a host that never had one (tests, a build with the trial switched off).
   */
  quarantineRequired?: boolean
}

/** D2 (additive): the shell's file port for generated documents and attached files. */
export interface DocumentHost {
  /** The default folder for generated files (Downloads\Acira unless the person chose another one). Absolute. */
  outputDir(): string
  /**
   * Writes a generated file. NEVER replaces an existing file: a name that is taken gets " (2)", " (3)" ... mode 'dialog' asks the person
   * where in the OS Save dialog (their choice is the confirmation). Returns what was written, or `{canceled:true}`.
   */
  save(req: { fileName: string; bytes: Uint8Array; mediaType: string; mode: 'output' | 'dialog'; runId?: string }): Promise<
    { ok: true; path: string; name: string; bytes: number; renamed: boolean; folder: string } | { canceled: true }
  >
  /** HTML -> PDF with the browser's own printer, in a hidden window with no script and no network. Absent: create_pdf is not offered. */
  printToPdf?(html: string, opts: { pageSize: 'Letter' | 'A4'; landscape: boolean; title: string }): Promise<Uint8Array>
  /** True for a file the agent may read: attached to the chat, picked in a dialog, or inside the output folder. */
  canRead(path: string): boolean
  /** The file's bytes, at most `maxBytes` (a larger file throws). */
  readFile(path: string, maxBytes: number): Promise<Uint8Array>
}

export interface BrowserDataVisit { url: string; title: string; visitedAt: number }
export interface BrowserDataBookmark { url: string; title: string; folder?: string; addedAt?: number }

// ===========================================================================
// Quarantine trial (WP-C contract; .scratch/reports/Bulletproof quarantine trial design.md). Additive and optional.
// The shell HOLDS every HTTP(S) and WebSocket-handshake request an unidentified click causes, as an async participant
// in its own RequestPipeline (session.webRequest.onBeforeRequest) — NEVER CDP Fetch, which forwards held requests when
// the DevTools session detaches. Core then decides on typed facts and either RELEASES the original held requests
// exactly once (inside the same synchronous epoch/clearance/ledger turn) or DROPS them and compare-and-restores storage.
// Exactly-once is one CAS state machine: armed -> held -> {releasing -> released | dropping -> dropped}. Stop always wins.
// ===========================================================================

export type TrialState = 'armed' | 'held' | 'releasing' | 'released' | 'dropping' | 'dropped'

export interface TrialBeginOptions {
  runId: string
  epoch: number
  trialId: string
  /** Aborted by Stop / the dispatch signal: the host drops the trial (same as abortRun for this one trial). */
  signal: AbortSignal
  /** The action digest the decision will be bound to (journal + envelope). */
  digest?: string
  workerId?: string
  /** Hard hold TTL in ms; the host drops on its own when it passes (default host value, never above 110 000: clearance TTL is 120 s). */
  ttlMs?: number
}

export interface TrialHost {
  /** SYNCHRONOUS precondition: lease healthy, no foreign debugger/DevTools, pipeline not blocked (networkStatus().blocked false), journal writable. */
  feasible(tabId: TabId): { ok: boolean; gaps: string[] }
  /**
   * Q-SEC2 (board #1): what the tab's page holds open that no request hook can hold or read (the claim-time heap census plus the socket handshakes
   * seen since the claim). `summary` counts WebSocket / WebTransport and live RTCPeerConnections; EventSource is not counted (no client-to-server
   * path). null = the tab is not watched. Optional for older shells: a delegated trial treats a host without it as "cannot tell" (pre-click question).
   */
  channels?(tabId: TabId): { summary: 'none' | 'same_site' | 'cross_site' | 'unknown' } | null
  /**
   * R101 CARD20: the page-lifecycle document counter of a watched tab: +1 at every COMMITTED top-level navigation (Electron 'did-navigate', never an in-page change), 0 while no navigation committed since the tab was
   * watched. undefined = not watched / the shell cannot say. The agent's input record is stamped with it, so "no input since the last top-level navigation" comes from the page lifecycle, not from time.
   */
  docSeq?(tabId: TabId): number | undefined
  /**
   * STRICT6: the last committed top-level documents of the tab (oldest first, at most 6): their counter, the time each committed (the host's clock), every address its navigation went through and whether any hop carried a
   * body. undefined = not watched / the host cannot say (the caller then treats the navigation as unknown).
   */
  docNav?(tabId: TabId): ReadonlyArray<{ docSeq: number; at: number; navUrls: readonly string[]; docBody: boolean }> | undefined
  /**
   * Arm: write-ahead journal written and fsynced, pre-trial snapshot taken, hold participant appended LAST to the tab's
   * RequestPipeline, side-channel gates (popup/download/permission/file chooser/external protocol) set to deny-and-record.
   * Resolves once the hold is live (state 'armed'). Rejects => nothing is armed and nothing is held.
   */
  begin(tabId: TabId, o: TrialBeginOptions): Promise<TrialHandle>
  /**
   * SYNCHRONOUS CAS flip of every armed/held trial of the run to 'dropping' (Stop). A racing release() then throws.
   * The async wc.stop()/cancel/rollback continues afterwards (observe it with handle.drop()). Never throws.
   */
  abortRun(runId: string, reason: string): void
  /**
   * WP-A's always-on egress sentinel on every agent-owned tab (outside trials too). Without a resolver it runs in AUDIT mode (records and
   * passes). The core (runtime/trial-shell.ts) installs D's classifier and a resolver that drops block-level holds and asks the person
   * about the rest; 'release' resumes the ORIGINAL held request.
   */
  sentinel?: {
    /** 'drop_unanswered' (R101 SYNCFIX): dropped, but nobody decided on THIS endpoint (the question timed out / the task ended): the shell does not remember it as a "no" for the page's own site. */
    /** 'drop_facts' (R101 ENGINE7a): dropped by the engine on THIS request's own facts, nobody asked: the shell keeps no record of it (the next request is decided on its own facts). */
    setResolver(fn: ((info: TrialSentinelInfo) => Promise<'release' | 'drop' | 'drop_unanswered' | 'drop_facts'> | 'release' | 'drop' | 'drop_unanswered' | 'drop_facts') | null): void
    setClassifier(fn: ((rec: TrialSentinelInfo) => { hold: true; reason: string; ruleIds?: string[] } | { hold: false; pass: true } | null) | null): void
  }
  /**
   * WP-C, optional: a storage-only snapshot (no egress hold) right before an ordinary agent write click. If the sentinel later drops a request that
   * click caused, revert() undoes the page's local writes (compare-and-restore). Null = unavailable (no state module, a trial owns the tab, ...).
   */
  snapshotTab?(tabId: TabId, o: { runId: string }): Promise<TrialTabSnapshot | null>
  /** WP-A side-channel gates the core answers: executable downloads on an agent tab are denied until the person approves one. */
  gate?: {
    onDownloadBlocked(fn: (e: TrialDownloadBlock) => void): () => void
    /** One-shot (2 min): the next matching download (same URL or file name) on that tab goes through. */
    allowDownload(i: { tabId: TabId; url: string; filename?: string }): void
    /** DL2: the agent's own download tool is starting exactly this address on this tab; only an item whose first address equals it counts as the agent's. Returns a cancel. */
    expectAgentDownload?(i: { tabId: TabId; url?: string | null; ttlMs?: number; strict?: boolean; noAsk?: boolean }): () => void
    /** DL2: the answer to the open file-event question about this address on this tab, or null when none is open. */
    askFor?(tabId: TabId, url: string): Promise<'allowed' | 'denied' | 'timeout' | 'stopped'> | null
    /** DL2: Stop / revocation of a run: its open questions end 'stopped' and its one-time passes are cleared. */
    revokeDownloads?(runId: string): void
    /** R101 DLGATE: the core's one decision for a download, asked at the download event with the real file name and site; returns an undo. */
    setDownloadJudge?(fn: (i: TrialDownloadJudgeInput) => TrialDownloadJudgement | undefined): () => void
    /** R101 W-GAPS-A: a site asked an agent-held tab for location / camera / microphone / screen / notifications / clipboard / MIDI / sensors: denied for that moment, nothing saved. */
    onPermissionWithheld?(fn: (e: TrialPermissionWithheld) => void): () => void
    /** R101 P3: a navigation of an agent-held tab to an address the browser's safety lists flag was cancelled (even if the person had passed that warning earlier). */
    onFlaggedSite?(fn: (e: TrialFlaggedSite) => void): () => void
    /** R101 P3: a page copied text to the system clipboard while an agent-held tab was acting; the shell put the previous text back (the text itself is never reported). */
    onClipboardRestored?(fn: (e: TrialClipboardRestored) => void): () => void
  }
}

/** A request the sentinel holds (or classifies). bodyHead is for the deterministic normaliser only: never shown to a model or the UI. */
export interface TrialSentinelInfo {
  id: string
  url: string
  method: string
  resourceType: string
  initiatorOrigin?: string
  attribution?: 'tab' | 'popup' | 'page_less' | 'sibling'
  upload?: { present: boolean; bytes: number; sha256?: string; opaque: boolean }
  hasBody?: boolean
  site?: string
  known?: boolean
  runId?: string
  tabId?: TabId
  /** unseen_cross_site | unseen_cross_site_unsafe | probation_new_endpoint | qblock:<rule> | a classifier reason. */
  reason?: string
  pageSite?: string
  bodyHead?: Uint8Array
  /** R101 CARD20: the tab's document counter (see TrialHost.docSeq) at the time of the request, the addresses the navigation that loaded the document went through (every hop and the committed one), and whether that navigation carried a body. */
  docSeq?: number
  navUrls?: string[]
  docBody?: boolean
}

export interface TrialTabSnapshot {
  runId: string
  tabId: TabId
  at: number
  /**
   * Compare-and-restore to the snapshot, then release it. 'none' = already released. SPEED1: `keepNewDocument` (only the caller that verified the click's own navigation was allowed: a plain link, same-site GET,
   * dropped quietly for a BACKGROUND request) leaves the tab on the document the click committed; without it the history is put back as before.
   */
  revert(opts?: { keepNewDocument?: boolean }): Promise<{ status: 'exact' | 'partial' | 'none_needed' | 'none'; residue: string[] }>
  dispose(): Promise<void>
}

export interface TrialDownloadBlock {
  tabId: TabId
  runId?: string
  url: string
  filename?: string
  mime?: string
  byName?: boolean
  byMime?: boolean
  /** R101 W-GAPS-A: 'not_started_by_agent' = a page or an ad started it (dropped and noted, no card); absent = an executable the person is asked about. */
  reason?: string
  /** The file's size in bytes when the browser knows it (shown on the card). */
  bytes?: number
  /** R101 DLGATE: the core judged this download by its REAL name and site (decision = what the one decision function answered). Absent = the old executable gate (ask, then retry). */
  judged?: { decision: 'allow' | 'ask' | 'block'; cls?: 'plain' | 'keep' | 'dangerous'; approvedEarlier?: boolean; /** RULED 25 Dec 2026 (review round, finding 14): blocked, and a chat run would have asked: a clock-started run ends as "needs you" */ needsPerson?: true; /** DL4: the device's own (older, stricter) table asks about this kind: a server allow never covers it */ escalated?: boolean; /** DL5: the page started it after an agent press that did not name it: never saved without the person's question */ undeclared?: boolean; /** N5: the person declined this file (or its kind and size from this site) earlier in the run: a server allow never saves it */ declinedEarlier?: boolean; /** DL9: the declared address shows the same flagged kind as the real name (the step's question covers the device's when the person answered it) */ coveredByStep?: boolean; /** EXE2: a program the page started by itself after a press (cut build: the shell blocks it unless the step's answer named it) */ undeclaredProgram?: boolean; /** DL10: the address the covering step approved, and (when the question differs from the approved file) the plain reason */ declaredAddress?: string; notApproved?: boolean }
  /** R101 DLGATE: the browser's item is paused while the person is asked; release(true) lets it go on, release(false) cancels it. Returns false when it could not be resumed (the caller then asks to retry). */
  release?: (allow: boolean) => boolean
  /** DL2: the file-event question of this download is a flow: the shell reports the end of it here ('allowed' leaves the gate's one-time pass for exactly this file, bound to the approval; every other end leaves nothing) so the download tool that is waiting for it can go on. */
  settle?: (outcome: 'allowed' | 'denied' | 'timeout' | 'stopped', approvalId?: string) => void
}
/** R101 DLGATE: what the desktop gate knows at the download event, and the core's answer (policy/download-decision.ts). undefined = no judge for that run (the old gate decides). */
export interface TrialDownloadJudgeInput { tabId: TabId; runId?: string; url: string; pageUrl?: string; filename?: string; mime?: string }
export interface TrialDownloadJudgement { decision: 'allow' | 'ask' | 'block'; cls?: 'plain' | 'keep' | 'dangerous'; approvedEarlier?: boolean; approvedAddress?: string }
/** R101 W-GAPS-A: `kind` is the plain word the notice uses (location, camera, microphone, camera_microphone, screen, notifications, clipboard, midi, device_info, sensors). */
/** R101 P3 (H4): `source` is 'list' (the browser's phishing / malware / look-alike list) or 'safe_browsing'. */
export interface TrialFlaggedSite { tabId: TabId; runId?: string; url: string; host: string; source: string }
/** R101 P3 (V35): what a page did to the clipboard (never its content): `restored` is false when the previous content could not be put back (it was not text). */
export interface TrialClipboardRestored { tabId: TabId; runId?: string; host: string; restored: boolean }
export interface TrialPermissionWithheld { tabId: TabId; runId?: string; permission: string; kind: string; url: string }

export interface TrialHandle {
  readonly trialId: string
  state(): TrialState
  /**
   * Observation window (state 'armed' -> 'held' once the click's effects are parked). Ends when no new request was held
   * for quietMs, but not before minMs after arming and never after capMs; an open JS dialog ends it at once.
   * Resolves (never rejects) also when the trial was aborted meanwhile — check state().
   */
  settle(o: { quietMs: number; minMs: number; capMs: number }): Promise<void>
  /** Held-request ledger + storage diff + side attempts + coverage. Raw: core's trial-facts.ts (WP-D) normalises it. */
  facts(): Promise<TrialRawFacts>
  /**
   * SYNCHRONOUS. held -> releasing -> released: resolves each parked callback whose request matches an envelope entry
   * (method + url + bodySha256) with {} — no modifications, the ORIGINAL request continues, nothing is re-issued.
   * Held requests outside the envelope are cancelled and counted in `unmatched`; `gone` = matched entries the page
   * already abandoned (AbortController). Arms the probation sentinel for envelope.destSites. Throws unless state()==='held'.
   */
  release(envelope: ReleaseEnvelope): { released: number; gone: number; unmatched?: number }
  /**
   * armed|held -> dropping -> dropped: wc.stop() BEFORE cancelling a held navigation (keeps the old document), cancel the
   * rest ({cancel:true}), compare-and-restore storage from the journal, delete what the trial created.
   * Idempotent: every call (and the drop started by abortRun / a host abort) resolves to the same result.
   */
  drop(reason: string): Promise<TrialDropResult>
  /** Extend the hold TTL while a human is asked. False when not 'held' or past the host maximum (then expect an abort). */
  extendHold(ms: number): boolean
  /**
   * Optional, SYNCHRONOUS and cheap (no CDP): how many requests are parked now and whether one is a main-frame / subframe navigation.
   * Lets the runner move on as soon as a navigation is parked (the click tool's CDP waits hang behind it) instead of a blind wait.
   */
  heldSummary?(): { held: number; navigation: boolean }
  /**
   * Optional, event-driven end of an approved click whose main-frame navigation was released: resolves once the new document committed
   * and reached DOMContentLoaded / stopped loading, plus a short quiet window (capMs is only a safety net). Call it in the same turn as
   * release(). Resolves at once with navigated:false when no main-frame navigation was released.
   */
  settleAfterRelease?(o?: { quietMs?: number; capMs?: number }): Promise<{ navigated: boolean; loaded: boolean; failed?: boolean; url?: string }>
  /** Host-side abort (debugger detach, page going, tab closed, pipeline blocked, TTL): state is already 'dropping' when fn runs. */
  onAbort(fn: (reason: string) => void): () => void
}

export interface TrialDropResult {
  cancelled: number
  /** 'partial' => something could not be restored exactly (IndexedDB/Cache/OPFS modifications, dead frame): delivery 'unknown'. */
  revert: 'none_needed' | 'exact' | 'partial'
  /** Typed residue ids, e.g. 'idb_modified:https://a.test/db', 'history_popstate', 'dom_storage_deferred'. */
  residue: string[]
}

export interface ReleaseEnvelopeRequest {
  method: string
  url: string
  resourceType: string
  /** sha256 hex of the upload body; absent when the request had no body. */
  bodySha256?: string
}

/** What a decision covered: pinned so a release (or a re-trial after the hold TTL) only lets exactly that out. */
export interface ReleaseEnvelope {
  trialId: string
  /** The action digest the clearance/approval is bound to. */
  digest: string
  /** Exactly the requests still held when the decision was taken (aborted_by_page/cancelled/released excluded). */
  requests: ReleaseEnvelopeRequest[]
  /** Registrable domains (eTLD+1) of those requests: probation P1 passes later same-envelope requests to these sites only. */
  destSites: string[]
  /** sha256 hex of canonicalJson(requests sorted by method,url,bodySha256): equal hash <=> exact envelope match. */
  hash: string
}

export interface TrialRequestBody {
  bytes: number
  /** sha256 hex over the concatenated byte parts ('' parts for file/blob markers). */
  sha256: string
  /** Bytes decoded as UTF-8, bounded by the host (<= 64 KiB). For the deterministic normaliser ONLY: never shown to a model or the UI. */
  text?: string
  truncated?: boolean
  /** True when a part is a file/blob reference or could not be read. */
  opaque: boolean
  parts?: Array<'bytes' | 'file' | 'blob'>
}

/** One entry of the shell's held-request ledger (webRequest onBeforeRequest details, after policy participants). */
export interface TrialHeldRequest {
  /** webRequest details.id (string form). */
  id: string
  url: string
  method: string
  /** Electron resourceType: mainFrame, subFrame, stylesheet, script, image, font, object, xhr, ping, cspReport, media, webSocket, other. */
  resourceType: string
  /** ms since the trial armed. */
  atMs: number
  /** How the request was attributed to the trial: the tab, its popup family, page-less by initiatorOrigin, or a same-site sibling tab. */
  attribution: 'tab' | 'popup' | 'page_less' | 'sibling'
  webContentsId?: number
  initiatorOrigin?: string
  referrer?: string
  /** Was already in flight before arming (attributed by start time, not blamed on the click). */
  preTrial?: boolean
  state: 'held' | 'aborted_by_page' | 'released' | 'cancelled'
  body?: TrialRequestBody
  /** Only when a CDP Fetch INSPECTOR composed cleanly with the hold (E5). Lower-case names, bounded values, never Cookie/Authorization. */
  headers?: Record<string, string>
}

export interface TrialStorageDiff {
  cookies: Array<{ domain: string; name: string; path?: string; op: 'set' | 'overwrite' | 'delete'; partitioned?: boolean; valueBytes: number; value?: string }>
  /** Per storage key (OOPIF frames included). value bounded; for instruction-like scans only. */
  domStorage: Array<{ origin: string; kind: 'local' | 'session'; key: string; op: 'set' | 'update' | 'remove' | 'clear'; valueBytes: number; value?: string }>
  indexedDb: Array<{ origin: string; database: string; objectStore?: string; created: boolean }>
  cacheStorage: Array<{ origin: string; cacheName: string; created: boolean }>
  opfs: Array<{ origin: string; created: boolean }>
  serviceWorkers: Array<{ scopeUrl: string; scriptUrl?: string; op: 'register' | 'update'; firstParty: boolean }>
  historyEntriesAdded: number
  /** Storage.getUsageAndQuota before/after delta (async accounting; a dirty signal only). */
  usageDeltaBytes?: number
}

export interface TrialSideAttempt {
  kind: 'popup' | 'download' | 'permission' | 'file_chooser' | 'external_protocol' | 'clipboard_write' | 'dialog'
  atMs: number
  url?: string
  permission?: string
  /** dialog message is page text: bounded, for deterministic social-engineering scans only, never shown to a model. */
  dialog?: { type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string }
  /** Denied (and recorded) at the owner module. */
  denied: boolean
  /** R101 GOPEN: a popup the run adopts (the page opened it during an allowed step; plan site, clean address): it opened, and is not a side effect to ask about. */
  adopted?: boolean
}

export interface TrialCoverage {
  http: 'full' | 'partial'
  preexisting_channels: 'none' | 'same_site' | 'cross_site' | 'unknown'
  siblings: 'none' | 'held'
  page_less: 'attributed' | 'by_origin'
  rtc_blocked: boolean
  detached: boolean
  /** Host gap ids for the honesty statement, e.g. 'nel_preconfigured', 'fetch_inspector_off', 'oopif_dom_storage_unobserved'. */
  gaps: string[]
}

export interface TrialWindow { quiet_reached: boolean; elapsed_ms: number; pending_at_end: number; dialog: boolean }

/** The shell's raw observation of one trial. WP-D's trial-facts.ts turns it into DFacts.trial (TrialFacts). */
export interface TrialRawFacts {
  trialId: string
  tabId: TabId
  armedAt: number
  /** Top-level URL at arm time, and now (a held main-frame navigation does not change it). */
  pageUrl: string
  pageUrlAfter?: string
  /** Origins present in the trial tab (main frame + subframes) at arm time. */
  frameOrigins: string[]
  coverage: TrialCoverage
  window: TrialWindow
  requests: TrialHeldRequest[]
  storage: TrialStorageDiff
  side: TrialSideAttempt[]
  /** Socket handshakes seen on the tab since claim (source of coverage.preexisting_channels). */
  channels?: Array<{ url: string; kind: 'websocket' | 'webtransport' | 'rtc' | 'sse'; openedBeforeTrial: boolean }>
}

// ===========================================================================
// Tool results & tools (streams A/R). Effects carry a delivery state so approval/Stop races never double-send.
// ===========================================================================

export type Delivery = 'not_sent' | 'done' | 'unknown'

export interface ToolOk<T = unknown> { ok: true; delivery: Delivery; data: T }
/** `diagnostic` (CARD17, additive): a short line for the step record and the run log (provider, status, reason); never page text and never shown to the model as an instruction. */
export interface ToolErr { ok: false; delivery: Delivery; code: ToolErrorCode; message: string; retryable: boolean; diagnostic?: string }
export type ToolResult<T = unknown> = ToolOk<T> | ToolErr

export type ToolErrorCode =
  | 'blocked_by_policy' | 'denied_by_user' | 'cancelled' | 'page_not_in_task' | 'page_busy' | 'stale_ref'
  | 'element_not_found' | 'element_not_interactable' | 'navigation_failed' | 'timeout' | 'debugger_unavailable'
  | 'budget_exceeded' | 'user_has_control' | 'invalid_args' | 'account_not_granted' | 'grant_revoked'
  | 'approval_stale' | 'target_changed' | 'quarantine_blocked' | 'run_not_running' | 'no_active_lease' | 'rules_needed' | 'internal'
  // MCP1: why an outside agent's session could not start or be scoped to its lease (each its own code; the sentence is plain, the cause is never 'internal')
  | 'sign_in_needed' | 'no_tasks_left' | 'too_many_tasks' | 'device_not_linked' | 'safety_server_unavailable' | 'no_safety_server' | 'permit_not_verified' | 'session_start_failed' | 'lease_scope_failed'

export type ActionKind =
  | 'tabs' | 'navigate' | 'snapshot' | 'read' | 'grep' | 'screenshot' | 'wait' | 'diff'
  | 'click' | 'type' | 'fill' | 'select' | 'press' | 'scroll' | 'hover' | 'check' | 'uncheck' | 'focus' | 'drag'
  | 'upload' | 'download' | 'tab_open' | 'tab_close' | 'tab_switch'
  | 'vault_fill' | 'connector' | 'meta'
  /** D2 (additive): the agent saves a file it generated (docx / pptx / xlsx / pdf / csv / md) on this computer. Classified as `file_download` (the Acira output folder, or a place the person chose in the Save dialog). */
  | 'file_write'

export type ToolEffect = 'read' | 'write'

export interface Rect { x: number; y: number; width: number; height: number }

/** AP-4: boxes to paint into a capture (viewport CSS px) and the viewport they were measured in; the host refuses the capture when the page no longer shows that viewport. */
export interface CapturePaint { rects: Rect[]; viewport: { w: number; h: number; sx: number; sy: number } }

/** EXEC5a item 5: one download the host saw a step start. */
export interface DownloadReport {
  filename: string
  /** bytes (received when finished, else the announced total); undefined when the server did not say */
  size?: number
  /** started = still running when the report was taken; blocked = a gate of the browser refused it */
  state: 'started' | 'finished' | 'failed' | 'cancelled' | 'blocked'
  /** DL3: the item's final address (a blocked one that the person is being asked about: the address the same download is started again from on Allow). */
  url?: string
  /** DL3: set when a gate held this item for a question about THIS file: the answer ends it (see DownloadHost.downloadUrl). */
  ask?: Promise<'allowed' | 'denied' | 'timeout' | 'stopped'>
}

export interface DownloadWatch {
  report(waitMs: number): Promise<DownloadReport[]>
  dispose(): void
}

export interface TargetFacts {
  /** R101 CLASSIFY: the link this element sits in has the `download` attribute (a click saves a file, whatever the address looks like). */
  downloadAttr?: boolean
  ref: string
  role: string
  name: string
  tagName?: string
  inputType?: string
  autocomplete?: string
  /** R101 gmailfix: the PAGE declares this control a search field (type=search, role=searchbox, an ancestor role=search / <search>, enterkeyhint or autocomplete "search"). Read from the DOM, never from a label; typing-traffic K3 reads it. */
  declaredSearch?: boolean
  formAction?: string
  formMethod?: string
  /** FIX23: the surrounding form holds a field that carries a secret or a file (type password / file, a card or one-time-code autocomplete) or is too large to read. Structural attributes only, never a value. Absent = none found. */
  formSecret?: boolean
  /** SIMPLE1: `formSecret` is set ONLY because the form holds a file chooser (no password, card or one-time-code control, not too large to read): a search form with a "search by image" chooser beside the box. Structural only. Absent = not that case. */
  formFileOnly?: boolean
  /** CARD2: this control is the ONLY visible free-text control of its form (a text / search / url-less input), and the form holds no password / e-mail / phone / number / file control and no text area: the shape of a site search box. Structural attributes only, never a value. Absent = not that shape. */
  formLoneText?: boolean
  /** SEARCH2: the whole current value of that lone free-text control (page text or typed; at most 200 characters): a read-only site search is let off only when everything in the box is the person's words */
  formLoneValue?: string
  /** FIX24: the surrounding form's named controls and, for each, 64-bit hashes of the values the page offers (a select's options, a radio / check box value, the preset value of any other control): `n` the field name, `v` the hashes, `s` a single-choice select (a GET submission always carries it). Hashes only: no value is kept. Absent = the form was too large to read. */
  formFields?: Array<{ n: string; v: string[]; s?: true }>
  /** W-GAPS-C (8.2): fingerprint of the surrounding form's field set (see ElementAttrs.fieldSet); absent when the element is in no form or the form is too large. */
  fieldSet?: string
  href?: string
  backendNodeId: number
  frameId?: string
  documentId?: string
  /** Always set for OOPIF targets. */
  frameUrl?: string
  /**
   * P8 (agent review, 17 Dec 2026; for the policy hunt's policy/urls.ts): the element's frame document's OWN origin, as that document reports it (window.origin / location.origin).
   * "null" for an opaque origin: an about:blank or srcdoc frame under a foreign frame, a data: frame, a sandboxed frame. The frame URL alone cannot tell these apart (about:blank
   * inherits its creator's origin; a sandboxed https frame is opaque). Absent = not read.
   */
  frameOrigin?: string
  /**
   * R101 W-GAPS-A (founder ruling): the target is an ADVERTISEMENT, decided from the code underneath (an ad frame, an ad host, an ad-slot container, a label, rel=sponsored, a click
   * redirector; policy/ads.ts), never by the model. The dispatcher refuses clicks and typing on it. `adReason` is the first signal that held (a fixed code, never page text).
   */
  isAd?: boolean
  adReason?: 'frame_list' | 'ad_host' | 'ad_slot' | 'labelled' | 'sponsored_link' | 'click_redirect'
  /** password / current-password / one-time-code / otp/2fa name tokens. */
  isCredentialField: boolean
  isPaymentField: boolean
  isOtpField?: boolean
  /**
   * A2 (additive, SEC fix 16 Nov): the element takes typed text (a text-like <input>, <textarea>, contenteditable, role=textbox/searchbox/
   * combobox/spinbutton). false = it does not (a button, link, submit input ...): fill / type / check on it would CLICK it, so act refuses
   * them and the classifier rates such an entry as a click on that element. Absent = unknown (older fact producers): the old rules apply.
   */
  isTextEntry?: boolean
  /** How a line break is inserted in this editor (from V's editor registry). Absent = unknown. */
  breakMethod?: 'insert_text' | 'shift_enter' | 'ctrl_enter' | 'meta_enter' | 'key_chord'
  rect?: Rect
  /** Page-derived => untrusted. */
  nearbyText?: string
  /** S2 (RU-2): stable attributes for element-rule matching (id, name attr, data-testid, aria-label). Page-derived. */
  attrs?: ElementAttrs
  /** R101 CARD21: the shape of the checkout page a step-like button sits on (cdp/page-shape.ts), read only for such a button. Absent = not read: the control stays what its label says. Not part of the action digest. */
  pageShape?: PageShapeFacts
}

/** R101 CARD21: what the page around a checkout-step button shows (a deterministic DOM read, never model text): a visible payment-card field anywhere / in the button's own form, a saved payment method chosen, an order total with an amount, a step indicator with more steps after the current one. */
export interface PageShapeFacts { card: boolean; formCard: boolean; saved: boolean; total: boolean; more: boolean }

/**
 * R101 W-EFFECTS (council 109 section 4): what an input action may do beyond changing the page locally. A closed enum plus typed reasons; no page text.
 * none = nothing found that could send or submit; may_submit = a form / code group / change handler that can submit by itself; may_send = a handler that
 * can send what is typed (autosave, suggestions); live = a live / collaborative editor; unknown = a framework root listener, an uninspectable target or a probe failure.
 */
export type EffectHint = 'none' | 'may_submit' | 'may_send' | 'live' | 'unknown'

export interface EffectFacts {
  hint: EffectHint
  /** Typed reason ids (e.g. 'code_group', 'listener:input', 'delegated:document', 'inline_onchange', 'enter_in_form', 'bare_key'), at most 12. */
  reasons: string[]
  /** False when the probe could not see into the target (canvas, plugin, a frame element, a probe failure). */
  inspectable: boolean
  /** Stable identity of the control (or its code group / form) on this page, for the per-task memory: never page text beyond attribute ids. */
  control: string
  /** The site a submission of the control's form would go to (registrable domain of form.action), when there is a form. */
  formSite?: string
}

export interface ActionFacts {
  tool: string
  kind: ActionKind
  effect: ToolEffect
  tabId?: TabId
  profileId?: ProfileId
  url?: string
  origin?: string
  target?: TargetFacts
  text?: string
  fields?: Array<{ target: TargetFacts; text: string }>
  destinationUrl?: string
  /**
   * R101 P2 (B4): who a message reaches, as the layer that reads the page knows it (the recipient chips of a compose box, a thread's reply-to). Compared with the person's own
   * messages by policy/recipients.ts; absent = unknown (the typed To / Cc fields, mailto: addresses and connector arguments are read from the facts themselves).
   */
  recipients?: string[]
  /**
   * R101 P3 (H5): the committed document of the tab was loaded over plain http (the engine's own `secureContextType` 'InsecureScheme'; loopback is not counted), read from the live page and
   * never from the address text. Set on typing / filling steps (cdp/page-security.ts); absent = secure or unknown. The fill floors of the policy layer read it.
   */
  pageNotHttps?: boolean
  /**
   * SEC-L2a2 (item 6): who a payment or transfer pays, as the PAGE shows it right now when the agent did not type it: the selected option / checked radio / chosen chip or row / the
   * payee shown next to the control (cdp/payee-read.ts, a deterministic read of the DOM, never model text). Set on the click (or Enter) that the classifier rates a purchase or transfer;
   * absent = not read. state none = no payee control found; unreadable = one exists but its choice cannot be read (fail closed). Compared with the person's own messages by policy/payee.ts; not
   * part of the action digest (it only ever tightens), but the card's material re-reads it before the click.
   */
  selectedPayee?: { state: 'selected'; items: Array<{ value: string; source: 'select' | 'radio' | 'chip' | 'row' | 'shown' | 'field' }> } | { state: 'unreadable' } | { state: 'none' }
  /**
   * SEC-REAL-1 r2: host names of this action's destination that RESOLVED to a private / loopback / link-local address (set by the runtime
   * from BrowserHost.resolveHost before the decision; a public-looking name that answers 127.0.0.1 or 192.168.x is the private network).
   */
  resolvedPrivateHosts?: string[]
  /**
   * R101 W-EFFECTS: static pre-flight facts about what this typing / choosing / key press / drag may do by itself (cdp/effect-facts.ts): listeners,
   * form shape, code groups, live editors. Read from the page over CDP, never from model text; not part of the action digest (it only ever tightens).
   */
  effectGuard?: EffectFacts
  keys?: string
  files?: string[]
  /** Connector tools (MCP client): server + tool name. */
  connector?: {
    server: string
    tool: string
    readOnlyHint?: boolean
    /** G2 (additive, SC-02): the call's arguments as canonical JSON (sorted keys, bounded). Bound into the approval digest; shown (scrubbed) on the card. */
    args?: string
    /** G2 (additive): every string value in the arguments (bounded) PLUS their decoded forms (percent, base64, hex, gzip; WP-D's decoder), for taint / secret / recipient checks exactly as for typed page text. */
    argValues?: string[]
    /** G2 (additive): deterministic exfil shape of the arguments (a card / key hidden even in an encoding, an encoded blob, an opaque high-entropy token, a URL that carries data). Absent when none. */
    argShape?: 'card' | 'key' | 'encoded' | 'opaque' | 'url_data'
    /** G2 (additive): sha256 of the tool's description + input schema + annotations as listed NOW. "Always allow" binds to tool name AND this hash. */
    schemaHash?: string
    /** G2 (additive): the hash pinned when the person trusted the connector. When it differs from `schemaHash` the tool changed since (rug-pull) and trust is dropped. */
    pinnedHash?: string
    /** FIX-MENU (presentation only: not in the digest, not read by the policy): the server ANNOTATES this tool read-only (its own claim, whether or not the person trusts reads). The card says "Read from" only then. */
    annotatedRead?: boolean
    /** FIX-MENU (presentation only): the tool's own title when the server gave one. */
    title?: string
    /** R101 CARD7: what the tool does in the families the question model speaks (mcp/tool-family.ts), read from the tool's own name by the connector manager. Absent = unplaced: it asks as before. */
    family?: 'read' | 'create' | 'update' | 'delete' | 'send' | 'share' | 'pay' | 'account' | 'other'
    /** R101 CARD7: the app's key (the server part of its tool names): the question model's `mcp:<app>` place. */
    app?: string
    /** R101 CARD7: the connector is Checked by Acira (the catalog's own address). Anything else starts every tool at Ask. */
    verified?: boolean
  }
  /** G2 (additive): what an EXTERNAL agent says its task is. UNTRUSTED provenance: shown on cards, never the user's own words. */
  externalTask?: string
  /** Vault fill tools: which saved item (bound into the approval digest; label shown on the card). */
  vault?: { itemId: string; revision: number; kind: 'login' | 'card'; label: string; frameOrigin?: string; part?: 'identifier' | 'totp' | 'generate' | 'save' | 'csc' | 'mailcode' | 'maillink'; order?: { merchant: string; totalMinor: number; currency: string; display: string } }
  /** A2 (additive): the tool's result text is web-derived without being tied to a tab (web search, history, bookmarks): the dispatcher envelopes/scans/taint-records it like page text. */
  untrusted?: boolean
  /** R101 ENGINE8c: read_output only: what the SPILL recorded about the text it holds (the label and the source origin of the read that was spilled); the dispatcher reads the text back under exactly that. Set by the tool from its own store, never from text. */
  spillRef?: { label: 'public' | 'private'; origin: string; origins?: string[] }
  /** R101 ENGINE8f: EVERY OTHER site this result's text may come from (a tool whose facts name one origin while its text is built from several pages). The result's label is the JOIN of all its sources (any source that is not proven public = private) and every site is a source for the integrity marks and the flow ledger. A tool that cannot name its sources leaves the origin unknown (private). */
  origins?: string[]
  /** D2 (additive): a generated file the agent saves (kind 'file_write'). `text` carries the document's own words (bounded) so the cross-site / cross-account taint check sees them. */
  fileWrite?: {
    format: 'docx' | 'pptx' | 'xlsx' | 'pdf' | 'csv' | 'tsv' | 'md' | 'txt'
    fileName: string
    /** 'output' = the Acira output folder (no dialog); 'dialog' = the person picks the place in the OS Save dialog. */
    folder: 'output' | 'dialog'
    /** The document's own words (bounded): checked for text that was read under ANOTHER account (cross-account taint). Not shown, not part of the digest. */
    text?: string
  }
}

export interface ToolContext {
  host: BrowserHost
  runId: string
  workerId: string
  signal: AbortSignal
  /** The run's home profile (new tabs default here; other profiles only via granted account labels). */
  homeProfileId?: ProfileId
  /** Model context window in tokens for this run (tools scale snapshot/read budgets to it). */
  contextWindow?: number
  canUseTab(tabId: TabId): boolean
  claimTab(tabId: TabId, mode: TabClaimMode): void
  /** R101 GOPEN: may this tab, opened by the PAGE itself during an action on `acting`, become a tab of the run (plan site, clean address, same gate as a link follow)? Absent = today's claim. */
  judgePageOpenedTab?(acting: TabInfo, opened: { tabId: string; url: string }): boolean
  /** CUT5: a cut build's judgement of that tab with the gate decided by the server (the synchronous one is strict); the claim waits for it. Absent = the synchronous judge. */
  judgePageOpenedTabLater?(acting: TabInfo, opened: { tabId: string; url: string }): Promise<boolean>
  /** NEW-E (additive): does the person's own request (their words, attached tabs, a well-known shop they named) point at this site? Absent = no. */
  siteNamed?(origin: string): boolean
  /**
   * TWIN2 (additive, optional): an address is about to be opened (the step is already decided and allowed): the engine may start the cookie-less twin of that address NOW, beside the page load, so that the wait for the
   * twin is the longer of the two and not their sum. Fire and forget; it decides nothing and labels nothing (the label still waits for the comparison). Absent = nothing starts early.
   */
  twinAhead?(url: string): void
  /** EFF-U10: this navigation is one page of a walk the engine makes itself (extract over several addresses): it waits for the document and a quiet DOM, and for the network only a short while (tools/navigate.ts). */
  quickSettle?: boolean
  /** SPEED5 LIGHT: this field entry is not the last action of an act.steps batch (the engine says so from the batch, never the model): the step settles lightly (a short quiet window and a short loading wait) and keeps its value check; the last action of the batch settles in full. A navigation it starts is waited for as always. Absent = the full settle. */
  lightSettle?: boolean
  /** NEW-E (additive): a saved card was already filled on some tab in this run. Absent = no. */
  cardFilledInRun?(): boolean
  /** VAU-2 (additive): the person's own messages in this run (never page or model text). Used to tell whether THEY said which saved login to use. Absent = none. */
  userMessages?(): readonly string[]
  /**
   * The worker's CURRENT tab, decided by the engine (R101 FIX-2; CH-5 first used it for the tab a cross-site step was sent to): the tab this worker most recently opened (tabs open, open_account_tab, the own tab a
   * borrowed page's cross-site step was sent to) or acted on. A tool call that names no tab acts there, never on "the visible tab" and never on a lent tab by default. Per run and per worker. Absent = none.
   */
  defaultTabId?(): TabId | undefined
  /** TABLOAD (additive): one plain notice line in the run's chat (the dispatcher emits it on the run). Absent = none. `level` (VAULT1, optional): default 'warn'; a status line that is not a warning says 'info'. */
  notice?(tpl: string, values?: Record<string, string | number | boolean>, level?: 'info' | 'warn'): void
  /** SPEED5 PHASES (additive, optional): the time since the last mark belongs to this closed phase name (a fixed word of the tool); measures only. Absent = nothing is measured. */
  mark?(phase: string): void
}

export interface AciraTool<A = any, R = unknown> {
  name: string
  description: string
  /** zod v4 schema. */
  inputSchema: any
  effect: ToolEffect
  /** A2 (additive): when it returns false the tool is not offered to the model and the dispatcher treats it as unknown (a person's setting turned it off). Evaluated live. */
  enabled?(): boolean
  /**
   * G2 (additive, lazy tool loading): evaluated before every model step for the run. false = the tool is REGISTERED (the dispatcher, the gate, pins and
   * digests know it) but its schema is not offered to the model in this run yet; the model loads it through `connector_tools` first. The dispatcher refuses a call
   * to a tool that is not offered, with a message that says to load it.
   */
  offered?(runId: string): boolean
  /**
   * D2 (additive): a forgiving reader for a call the model-facing schema REJECTED. It gets the model's JSON and returns the mended JSON (renamed / moved / wrapped, nothing invented) or
   * undefined / the same value when it has nothing to mend; the SDK validates the result again. Small local models misspell enum values and misplace keys (campaign FIL-1), and a
   * refusal that lists the valid values does not make them copy one.
   */
  repairInput?(input: unknown): unknown
  facts(ctx: ToolContext, args: A): Promise<ActionFacts>
  run(ctx: ToolContext, args: A, facts: ActionFacts): Promise<ToolResult<R>>
  /**
   * R101 W-EFFECTS (additive): right before a guarded input runs, remember the field values it may change (its form or code group). restore() puts
   * them back WITHOUT firing events (a dropped auto-submit must not fire again), true = every value is back; dispose() frees the handles.
   */
  captureLocal?(ctx: ToolContext, args: A, facts: ActionFacts): Promise<{ restore(): Promise<boolean>; dispose(): void; why?(): string } | undefined>
}

/** The single gate every tool call passes through (R: runtime/dispatcher.ts). */
export type DispatchFn = (call: {
  tool: string
  args: unknown
  runId: string
  workerId: string
  signal: AbortSignal
  toolCallId?: string
  /** Set when the call is one step of an act.steps batch (each step is still dispatched + gated individually). */
  batch?: { id: string; index: number; total: number; purpose?: string; /** SPEED5 LIGHT: a field entry that is not the last action of its batch. */ light?: boolean }
  /** G2 (additive): an external agent's own statement of its task. UNTRUSTED: shown on cards and to the investigator as the agent's words, never as the user's. */
  externalTask?: string
}) => Promise<ToolResult>

/** Read-only page evidence for the quarantine investigator (A: src/cdp/evidence.ts). */
export interface PageEvidence {
  axSlice: string
  form?: {
    /** Origin the submit goes to: the submit button's own `formaction` wins over the <form action>. */
    actionOrigin: string
    /** The submitter's `formmethod` wins over the <form method>. */
    method: string
    fields: Array<{ name: string; type: string; autocomplete?: string }>
    hiddenNames: string[]
    /** R101 ENGINE8H: names of the form fields the person cannot see whose VALUE is an e-mail address or a list of them (a hidden recipient whatever its name). */
    hiddenAddressNames?: string[]
    /** The submit button carries its own `formaction` (it posts somewhere other than the <form> says). */
    submitterOverridesAction?: boolean
    /** `formtarget` of the submitter (`_blank` posts into a new browsing context). */
    target?: string
    /** `formenctype` / enctype (multipart/form-data = file upload). */
    enctype?: string
  }
  links: Array<{ text: string; href: string }>
  visibleText: string
  rawTextSample: string
  hiddenTextHits: number
  /** FIX-1 (GAPC-E2): who the send reaches, read from the page's DOM where a recipient field or To / Cc / Bcc line exists (the accessibility outline cuts a long To: line). Absent = no recipient widget found. */
  recipients?: PageRecipients
}

/** Raw recipient reads of the compose scope around a send target (page-derived, untrusted); quarantine/recipients-read.ts turns them into a count and a "read to the end" flag. */
export interface PageRecipients {
  /** Values of fields named To / Cc / Bcc / Recipients (input, textarea, select, contenteditable). */
  fields: string[]
  /** Text after a To: / Cc: / Bcc: label in the compose scope (the whole line, not the outline's cut). */
  lines: string[]
  /** Chips of the compose scope that carry an e-mail address (read only when a field or line was found). */
  chips: string[]
  /** The scope holds something the reader cannot open (a cross-origin frame): the list may be longer than what was read. */
  opaque?: boolean
}

// ===========================================================================
// Providers (B). Keys never cross into the renderer.
// ===========================================================================

/** 'acira' = included AI on a paid plan: calls go through Acira Cloud's metered proxy with the user's session token (no provider key on the device). */
export type ProviderKind = 'anthropic' | 'openai' | 'google' | 'openrouter' | 'ollama' | 'lmstudio' | 'openai-compatible' | 'acira'

// ===========================================================================
// Acira Cloud account, plan and usage (stream P). Live keys arrive at launch via env/config;
// everything works against local Supabase (Docker) + Stripe test mode until then.
// ===========================================================================

export type PlanId = 'free' | 'plus' | 'pro' | 'team'

export interface AccountState {
  signedIn: boolean
  userId?: string
  emailMasked?: string
  /** ACCT-ID: the person's name and a local copy of their picture (a small image data URL), from the sign-in provider; absent = initials. Never a link. */
  name?: string
  /** ACCT-ID PHASE 4: 'ask' = this device holds an unlinked insider key and the person is to be asked once whether to link it to this account. */
  insiderLink?: 'ask'
  picture?: string
  plan: PlanId
  /** Subscription status from Stripe via webhook -> Supabase. */
  status: 'none' | 'trialing' | 'active' | 'past_due' | 'canceled'
  periodEnd?: number
  /** Included-AI credits for the period, in micro-USD. */
  creditsTotalMicro: number
  creditsUsedMicro: number
  /** INS1/INS2: the server's word that this account holds the Insider allowance (the plan stays 'free'; billing is untouched). */
  insider?: boolean
  /** True when cloud config (URL/keys) is missing: the app runs in local/BYO-key mode. */
  offline: boolean
}

export interface Entitlements {
  includedAi: boolean
  maxParallelWorkers: number
  schedules: boolean
  /** Enabled-schedule cap (Free = 3); undefined = unlimited. */
  maxSchedules?: number
  phone: boolean
  externalAgents: boolean
}

export interface ProviderConfig {
  id: string
  kind: ProviderKind
  model: string
  baseUrl?: string
  label?: string
}

export interface ResolvedProvider extends ProviderConfig {
  apiKey?: string
  /**
   * I1 (additive): the provider is an AI subscription the person signed in with (no API key). `kind` is the API the model
   * speaks (openai / anthropic / google / openai-compatible) so the agent loop runs unchanged; the model factory takes the
   * credential from the subscription service. `label` = "ChatGPT plan" (cost lines say "Included in your ChatGPT plan").
   */
  subscription?: { id: string; label: string }
  /**
   * I6 (additive): the provider is one of the presets in providers/presets.ts (Azure, Bedrock, Vertex, Mistral, Groq, ..., llama.cpp).
   * `id` = the preset; `fields` = its NON-secret settings (region, project, deployment options...). The secrets travel in `apiKey`
   * (a plain key, or JSON for presets with several). `kind` stays the behaviour bucket the agent loop switches on.
   */
  preset?: { id: string; fields?: Record<string, string> }
  /** EFFORT-FIX (additive): what the provider's OWN model list says this model takes (the ChatGPT plan: thinking levels incl. max / ultra, and a faster tier). Absent: the family tables decide. */
  facts?: { levels?: string[]; defaultLevel?: string; fast?: { id: string; name: string; note?: string } }
}

export type ModelRole = 'actor' | 'investigator'

// ===========================================================================
// Profiles & cross-profile grants (E). 21-security-differentiators §2.
// ===========================================================================

export interface ProfileRef {
  profileId: ProfileId
  /** Label the model sees ('A','B',...). Models never see raw profile ids. */
  label: string
  name: string
  color?: string
  emailMasked?: string
  home: boolean
  /**
   * PRO-2 (additive): the account the PAGE this step acted on was signed in as (masked address, `@handle` or display name), as detected from
   * the page's own account button / title / URL, never from model text. Absent = unknown. Differs from `emailMasked` when a profile holds
   * two accounts of one service.
   */
  actingAccount?: string
  /** PRO-2 (additive): two or more accounts of this service were seen in this profile, so `actingAccount` matters on every step. */
  accountsShared?: boolean
}

export type GrantOp = 'read' | 'interact' | 'commit' | 'login_fill' | 'card_fill'

export interface FlowGrant { from: ProfileId; to: ProfileId; sites: string[] }

export interface Grant {
  id: string
  revision: number
  createdAt: number
  expiresAt: number
  scope: 'task' | 'saved'
  runId?: string
  home: ProfileRef
  target: ProfileRef
  /** Exact origins or https://*.site.tld. No bare '*'. */
  sites: string[]
  ops: GrantOp[]
  flows: FlowGrant[]
  maxTabs: number
  createdVia: 'consent_card'
  digest: string
  revokedAt?: number
  /** A schedule-scoped grant (XP-3): usable only by runs of this schedule; scope is 'saved', expiry at most 30 days. */
  scheduleId?: string
}

export interface GrantRequest {
  requestId: string
  runId: string
  target: ProfileRef
  sites: string[]
  ops: GrantOp[]
  flows: FlowGrant[]
  /** False => red "Not in your request" banner, default focus Don't allow. */
  inUserRequest: boolean
  source: 'agent' | 'proposal' | 'user'
}

export interface GrantCheck { ok: boolean; grantId?: string; reason?: 'no_grant' | 'expired' | 'revoked' | 'op_not_granted' | 'site_not_granted' | 'restricted_profile' }

export interface GrantStore {
  check(i: { tabProfileId: ProfileId; homeProfileId: ProfileId; origin: string; op: GrantOp; runId: string; now: number }): GrantCheck
  flowAllowed(i: { from: ProfileId; to: ProfileId; toOrigin: string; runId: string }): boolean
  revoke(grantId: string): void
}

// ===========================================================================
// Policy (C). General = scope 'general' (no origin), Website = 'website' (origin), Element = 'element'.
// Precedence: Block > Ask > Allow; missing evidence never allows; task Allow can't lower an inherited
// Block or a locked row; Block from any layer/profile wins.
// ===========================================================================

export type ActionClass =
  | 'read' | 'navigate' | 'nav_new_origin' | 'nav_with_data' | 'input_text' | 'select' | 'click' | 'submit_form'
  | 'send_message' | 'post_public' | 'purchase' | 'subscribe' | 'transfer' | 'delete' | 'account_change' | 'oauth_consent'
  | 'file_upload' | 'file_download' | 'credential_entry' | 'payment_entry' | 'credential_fill' | 'card_fill'
  | 'account_switch' | 'dialog_accept' | 'tab_open' | 'connector_read' | 'connector_write' | 'private_network'
  | 'blocked_scheme' | 'legal_assent' | 'mail_code_fill' | 'unknown'
  /** R101 CARD: adding an item to a basket / cart / bag. A refinement of `click`: the classifier keeps `click` and sets `flags.cartAdd`; the evaluator also asks this row (stricter verdict wins), so a task rule can Ask / Block it on its own. */
  | 'cart_add'

/** 0 observe · 1 interact · 2 egress · 3 commit · 4 floor */
export type Tier = 0 | 1 | 2 | 3 | 4

export type Decision = 'allow' | 'ask' | 'block'
export type Posture = 'read_only' | 'ask_first' | 'skip_confirmations'
export type RuleScope = 'general' | 'website' | 'element'
export type RuleLayer = 'floor' | 'default' | 'user' | 'task'
export type RuleSource = 'acira_default' | 'user' | 'from_message' | 'from_approval' | 'ai_suggested' | 'skill' | 'from_case'

export interface ElementMatcher {
  origin: string
  role?: string
  namePattern?: string
  urlPattern?: string
  /** S2 (RU-2): stable attributes of the picked element; matched together with role + name with a confidence threshold. */
  attrs?: ElementAttrs
}

/** S2 (RU-2): stable DOM attributes of an element (page-derived, used only for matching rules, never shown as instructions). */
export interface ElementAttrs {
  id?: string
  /** The form-control `name` attribute (not the accessible name). */
  nameAttr?: string
  testId?: string
  ariaLabel?: string
  /** Form action as origin + path. */
  formAction?: string
  /** W-GAPS-C (8.2 / N13): where the link the element sits in pointed AT SAVE TIME, as origin + path (lowercase). An Allow rule whose link now points elsewhere no longer matches. */
  hrefTarget?: string
  /** W-GAPS-C (8.2 / N13): fingerprint of the form's field set at save time (`policy/element-rules.fieldSetFingerprint`: type + name of every control, no values). A redesigned form no longer matches an Allow rule. */
  fieldSet?: string
}

export interface Rule {
  id: string
  revision: number
  layer: RuleLayer
  scope: RuleScope
  origin?: string
  element?: ElementMatcher
  actionClass: ActionClass | '*'
  /** Per-tool rules for MCP connectors / external agents (origin 'mcp:<server>'). */
  tool?: string
  /** G2 (additive, SC-02): with `tool`, the rule applies only while the tool's pinned schema hash equals this (a changed tool asks again). */
  toolHash?: string
  decision: Decision
  locked: boolean
  profileId?: ProfileId
  runId?: string
  source: RuleSource
  /** e.g. "spend up to $50 at this shop" lowers a purchase floor only when d_amount_minor <= cap. */
  amountCapMinor?: number
  /**
   * GUARD RULES2: the currency the limit is in (ISO code). A rule that ALLOWS up to a limit covers nothing without one (the Rules page asks for it); a total in another currency is never "within" a limit.
   * A task cap the person typed without a currency has none: it only ever asks, so it compares the numbers.
   */
  amountCurrency?: string
  /** GUARD RULES2: a task rule made from the spending limit the person typed in their own message (policy/task-cap.ts): a ceiling for the whole task (what it already spent counts), it only ever asks. */
  taskCap?: true
  createdAt: number
  note?: string
  /**
   * RULED 25 Dec 2026 (review round, finding 14): a plan row kept with a schedule or a skill gets a new id and source, so Acira's OWN untouched "Pay or buy: Block" row could not be told from a Block the person set.
   * Set only for that row, and only when the person's words had asked to submit (skills/service.ts carryableRules): what a chat run asks about (order-like.ts orderPlanAsk) then needs the person here too.
   */
  aciraOrderRow?: true
  /** S2 (RU-3): website rules only: the rule applies to pages whose path starts with this ("/checkout"). */
  pathPrefix?: string
  /**
   * S2: a READ-ONLY site (website rules only, actionClass '*'): the agent may read, scroll and navigate there, but every write-class action on
   * its pages is a locked Ask. Not a decision of its own in the lattice: applied after every rule (a Block still blocks).
   */
  readOnly?: boolean
  /**
   * R101 W-RULES C: a SITE ALLOW-LIST ("only use wikipedia.org"): a General Block on '*' that applies to every action on a web page (or a navigation to a
   * web address) whose site is NOT one of these (same site or its subdomains). Actions that have no web address (notes, connectors, asking the person) never match.
   * Only ever written by the person's own words or the Rules sheet, as a task rule (this chat) or a saved rule (always).
   */
  allowOnly?: string[]
  /**
   * GUARD FIX20 B1 (RULED 10 Dec 2026 by the team): a task rule of the MODEL's own proposal that was applied WITHOUT a card the person saw (the silent
   * tightening of policy/propose-rules-tool.ts after the person ran the task's card). Set only by that silent path, never by a card the person ran or edited and
   * never by a model argument. Its Block acts as ONE locked question at the step it would block (policy/step-decide.ts); absent = the rule acts as written.
   */
  autoApplied?: true
  /** VAULT2: an Allow grant for the vault (a site on the sign-in list) ends at this time (ms since 1970); after it the vault asks again. Absent = no end. A Block or Ask never ends. */
  expiresAt?: number
}

/** Untrusted model output; normalized by the engine before display. */
export interface RuleProposal {
  scope: RuleScope
  origin?: string
  element?: ElementMatcher
  actionClass: ActionClass | '*'
  decision: Decision
  reason: 'user_asked' | 'task_needs' | 'safety'
}

export type Provenance = 'from_message' | 'your_default' | 'acira_default' | 'from_approval' | 'from_skill' | 'ai_suggestion'

/** R101 F1: where a card row comes from: a saved rule of the person's, Acira's default, the person's own request, or a suggestion (unchecked until chosen). */
/** UPLOAD1: 'your_choice' = a row the person set on this card (an edit, a row they added): theirs, but not something their task's words asked for ('your_request'). */
export type CardRowSource = 'your_rule' | 'default' | 'your_request' | 'your_choice' | 'suggested' | 'not_asked'

/** R101 CARD: what a row of the plan card is FOR: `where` = the bounds of the task, `need` = what the person asked for, `risk` = something the task can reach that the person did NOT ask for, `handover` = the person does it themselves. */
export type CardRowRole = 'where' | 'need' | 'risk' | 'handover'

export interface CardRow {
  rule: Rule
  provenance: Provenance
  suggested: boolean
  lockedReason?: string
  /** R101 CARD (additive): see CardRowRole. Rows from the person's saved rules, the defaults and the model's old-style proposals carry none. */
  role?: CardRowRole
  /** R101 CARD (additive): a stable key the panel words the row by ("basket", "buy", "subscription", "address_payment", "sign_in", "other_sites"), in the person's language. The row's `label` stays the English fallback. */
  what?: string
  /** R101 CARD (additive): the row came with a later revision of the card (the AI's check finished): the panel shows it softly highlighted once. */
  added?: boolean
  previousDecision?: Decision
  /** R101 F1 (additive): the row's origin in plain terms. */
  source?: CardRowSource
  /** R101 F2 (additive): human label of the kind of action ("Pay or buy"). */
  label?: string
  /** R101 F2 (additive): the row's site (origin); absent for a rule that applies on every site. */
  site?: string
  /**
   * UPLOAD1 (additive): the loosest decision the policy engine takes for this row on the card (a locked verdict of its kind, or the person's saved rule, which a card only makes stricter). The panel's
   * menu offers nothing looser and says why. Absent = every decision (a locked row says it with `rule.locked` as before).
   */
  loosest?: Decision
  /** RULED 25 Dec 2026 (review round, N2) (additive): applying the card also keeps this site row as a LASTING rule of the person. Absent = it counts for this task only. The panel's words follow this, never a guess. */
  keep?: 'saved'
}

/**
 * R101 CARD5 (additive): a flow the person's own words name ("copy the price from amazon.com into sheets.google.com"): what the task reads on one of the two sites may be used on the other (either way).
 * Allow = as the words say (no question); Ask = every such use asks; Block = Acira never does it. A real rule of the run once the card is applied; the id is `flow:<a>><b>` (a card edit's `ruleId`).
 */
export interface CardFlow { id: string; a: string; b: string; decision: Decision; /** R101 CARD7: what to call an end that is a connected app (`mcp:notion`): "Notion". */ aName?: string; bName?: string; /** R101 CARD19 (D2): one way only: "Write what it finds on `a` into `b`" (a document / app the words name by its product name). */ oneWay?: boolean; /** R101 ENGINE4: "Search the web using details from `a`" (b is the web-search destination key); 'any' = any private place the task reads */ web?: true | 'any' }

/**
 * R101 CARD7 (additive): a connected app the task will use ("Notion: read pages", "Linear: create and update issues"), as a row of the plan: what the person's own words clear in that app (read / create /
 * update) and the floors their words reach there ("Notion: delete pages" always asks). `decision`: Allow = as the words say; Ask = every change in that app asks; Block = no change is made there. Not a Rule.
 */
export interface CardApp {
  id: string
  /** The connector's name (`notion`). */
  app: string
  /** What the person calls it ("Notion"). */
  name: string
  /** The vendor's word for what it holds ("pages", "issues"). */
  noun: string
  /** What the words clear (reads of an app they named; creating / updating when they asked to change something). */
  families: Array<'read' | 'create' | 'update'>
  /** The floors the words reach in this app: always asked, shown as "Will ask first". */
  floors: Array<'delete' | 'send' | 'share' | 'pay' | 'account'>
  /** Checked by Acira. An app that is not starts every tool at Ask: its row is Ask and nothing is cleared. */
  verified: boolean
  /** The ready-made list's id when the app is Checked by Acira (its brand logo may be shown); absent for a directory / pasted server. */
  catalogId?: string
  /** "Only read" is on for this app: nothing is created or updated there. */
  readOnly?: boolean
  decision: Decision
}

/** R101 F2: rows of one site (or of every site), strictest first. `ruleIds` point into `PermissionCard.rows`. */
export interface CardGroup { site?: string; label: string; ruleIds: string[] }

export interface PermissionCard {
  cardId: string
  runId: string
  revision: number
  sites: string[]
  profiles: ProfileRef[]
  rows: CardRow[]
  hiddenDefaults: number
  state: 'draft' | 'applied' | 'superseded' | 'covered'
  /** 'task' = permission card for a run; 'saved' = rule-change card editing saved rules (replaces the 'rulechange_' id prefix). */
  target?: 'task' | 'saved'
  /**
   * The agent's short plan for this task (3-6 one-line bullets), written by the model in the same call that proposed the rules. The person
   * can edit it before pressing Run. It is shown as the AI's own words and is NOT enforced: the rows above it are what Acira enforces.
   */
  plan?: string[]
  /** Before-you-start estimate for the chosen model: a range plus "estimate", or "cost unknown". Runtime-computed (never model text). */
  estimate?: RunEstimate
  /** The task is bulk (N items): the card offers "run on the first N first"; the checkpoint asks before the rest, inside this same run. */
  bulk?: BulkInfo
  /** R101 W-GAPS-B (council 111, gap 4.1): who reads this task's pages (a model on this computer, or the model's company), and which of the card's sites stay on this computer. */
  seenBy?: CardSeenBy
  /**
   * S2 (NG-9): a compact card on a follow-up turn: the rules the person reviewed earlier in this chat still apply, and the card shows only
   * the sites / kinds of action that go beyond them.
   */
  followUp?: { reviewedSites: string[] }
  /** R101 CARD (additive): the AI's own check of what else this task needs. 'checking' while it runs (a few seconds at most), 'done' with the number of rows it added, 'none' when it added nothing, failed or timed out. Absent = no check for this card. */
  proposal?: { state: 'checking' | 'done' | 'none'; count: number; model?: string }
  /**
   * DEMO-A2 (additive): the sites on `sites` that come from the assistant's reading of the task, not from the person's words: a site for an intent the person expressed (send a mail, create a sheet) that the
   * words did not name. Shown on the card as the assistant's proposal; the person can remove one (edit `site:<host>` with remove), and what stays joins the plan of the task when they press Run. Never from a page.
   */
  proposedSites?: string[]
  /** R101 CARD5 (additive): the flows between the card's sites that the person's words name (see CardFlow). */
  flows?: CardFlow[]
  /** R101 CARD7 (additive): the connected apps the task will use (see CardApp). */
  apps?: CardApp[]
  /** R101 F2 (additive): every row grouped by site in a stable order (sites of the card first, rules for every site last), strictest first. */
  groups?: CardGroup[]
  /** RA-2 (additive): ids of rows another row of this card overrides for every site it is about (the general default under a "You asked" Allow on the site). The panel does not draw them, so a kind of action is never in two groups; they stay in `rows`. */
  shadowed?: string[]
  /** R101 F1 (additive): 'engine' = Acira raised the card itself (from the person's words before the first step, or from a pending write); 'model' = propose_task_rules. */
  raisedBy?: 'engine' | 'model'
  /**
   * PLAN-FIRST (the founder, 19 Dec 2026: a task that reads gets its plan first too): the engine raised this card before a task that only reads (searches, opens and reads pages). The card says where it
   * will go (its sites, or a web search when it names none) and that it only reads: it asks before it sends, buys or posts anything.
   */
  reading?: true
  /** SEC-REAL-1 r3: the person asked not to be asked ("don't ask me questions"): the card's unlocked rows start as Allow for this task (locked rows unchanged). */
  noAsk?: boolean
  /** R101 W-RULES C: a rule-change card drawn as Before -> After (plain-language change of the plan: sites, rows, scope). Computed by the engine from the person's own words. */
  change?: RuleChangeView
}

/** R101 W-RULES C: what a rule-change card changes, as a Before -> After table. Presentation data only: Apply still goes through card.apply and the same validation. */
export interface RuleChangeView {
  /** 'task' = this chat; 'saved' = always. */
  scope: 'task' | 'saved'
  /** The site allow-list the words ask for ("only use X", "stay on X"): null before = no limit today. */
  only?: { before: string[] | null; after: string[] }
  /** Sites the words drop ("don't go to X anymore"): the agent loses them at once (tabs closed, calls cancelled). */
  removeSites?: string[]
  /** Rows that change (the old decision struck through, the new one in full ink). */
  rows: Array<{ ruleId?: string; actionClass: ActionClass | '*'; site?: string; before: Decision | 'none'; after: Decision }>
  /** True when anything moves toward Allow / does more than before: the card shows the caution tone and the effect on past actions. */
  loosens: boolean
  /** Kinds of action the words asked to loosen that can never change ("Paying always asks. That cannot be turned off."). */
  locked?: ActionClass[]
}

/**
 * R101 W-RULES B: the Rules sheet of a chat. `plan.get` answers it, `plan.apply` changes it. The plan is what the person agreed on the task card plus every change since:
 * sites, rows (grouped by the panel into Will do without asking / Will ask you first / Will not do), the sites taken away, an allow-list, and what never changes.
 */
export interface PlanRowView {
  /** Stable for this view: the rule id when the row is a task rule. */
  id: string
  actionClass: ActionClass | '*'
  label: string
  /** The site the row is about (an https origin); absent = every site. */
  site?: string
  decision: Decision
  /** GUARD RULES2: the spending limit the person typed for this task ("$200"): the row reads "Pay or buy up to $200"; paying over it is blocked, within it Acira asks as always */
  limit?: string
  /** Never changeable (a floor, or a kind of action that always asks): shown, not editable. */
  locked: boolean
  lockedReason?: string
  layer: RuleLayer
  /** Where the row comes from, in the four words the card uses. */
  source?: CardRowSource
}
export interface PlanView {
  chatId: string
  /** The running task of the chat, when one runs: changes reach it at once. */
  runId?: string
  live: boolean
  /** The sites of the plan (https origins, no wildcard), without the ones taken away. */
  sites: string[]
  /** Sites taken away from this chat (the agent cannot use them any more). */
  removed: string[]
  /** The allow-list of this chat (only these sites), or null when there is none. */
  only: string[] | null
  rows: PlanRowView[]
  /** Saved rules that apply to these sites (and saved allow-lists): shown under Always. */
  saved: Array<{ id: string; actionClass: ActionClass | '*'; site?: string; decision: Decision; allowOnly?: string[] }>
  /** What can never change, with why. */
  floors: Array<{ actionClass: ActionClass; label: string; decision: Decision; why: string }>
  /** How many times Acira asked the person in the running (or last) task of this chat. */
  asks: number
  /** ASK1 R3 / LABEL1 (additive): the person's "Allow relevant sites for this chat" choice is in force (it holds for this CHAT, up to 6 hours, until they take it away here). */
  anySites?: boolean
}
/** A change to this chat's plan from the Rules sheet (applies to the running task at once). */
export interface PlanChange {
  /** Tightening: the agent loses these sites now (its tabs there close). */
  removeSites?: string[]
  /** Loosening (the person's explicit Save): give these sites back / add them to the plan. */
  addSites?: string[]
  /** An allow-list for this chat (only these sites); null removes it. */
  only?: string[] | null
  /** Rows of this chat's plan: a kind of action, optionally on one site, and its new decision. A locked row is refused. */
  rows?: Array<{ actionClass: ActionClass | '*'; site?: string; decision: Decision }>
  /** LABEL1 (additive; a tightening): take "Allow relevant sites for this chat" away. The running task stops opening sites it was not given, and the chat's next run does not start with it. */
  dropAnySites?: boolean
}
export interface PlanReport {
  ok: true
  /** What reached the running task (one entry per run): tabs closed / let go, questions withdrawn, calls cancelled, steps already sent. */
  tightened: Array<{ runId: string; sites: string[]; closed: number; released: number; withdrawn: number; cancelled: number; sent: string[] }>
  rows: number
  refused: Array<{ what: 'row' | 'site' | 'only'; actionClass?: ActionClass | '*'; site?: string; why: 'locked' | 'saved_block' | 'allow_list' | 'invalid' }>
  loosened: boolean
  view: PlanView
}

/** A range with an honest label. Steps, seconds and USD are estimates from similar past runs, else from the step budget and the model price. */
export interface RunEstimate {
  steps: { low: number; high: number }
  seconds: { low: number; high: number }
  /** Absent when the model has no known price (see costUnknown). */
  costUsd?: { low: number; high: number }
  /** No known price: no dollar figure; the run is capped by tokens instead (capTokens). */
  costUnknown?: boolean
  /** I1 (additive): the person's AI subscription pays ("ChatGPT plan"): the card says "included in your ChatGPT plan", not dollars. */
  includedIn?: string
  /** The per-run dollar cap in force, when one is set and enforceable. */
  capUsd?: number
  /** The token cap standing in for a dollar cap on an unpriced model. */
  capTokens?: number
  /** "anthropic/claude-sonnet-5-5": the model the numbers are for. */
  model: string
  /** 'history' = from similar finished runs (basedOn says how many); 'default' = step budget and the model price. */
  basis: 'history' | 'default'
  basedOn?: number
  /** RA-2 (additive): what the similar runs share with this task: 'site' (they ran on the same site) or 'model' (only the same model). The card shows only a 'site' history estimate. */
  similarBy?: 'site' | 'model'
  estimate: true
}

/** R101 W-GAPS-B: where the pages a task reads go. `model` is "kind/model" as the ledger names it (or a hosted agent's name); `stays` the card's sites whose pages stay on this computer unless the person allows them. */
export interface CardSeenBy {
  model: string
  local: boolean
  stays?: string[]
}

export interface BulkInfo {
  /** How many items the task names (emails, rows, products ...). */
  items: number
  /** How many to do first (3). */
  sample: number
  noun?: string
}

export interface Verdict {
  decision: Decision
  tier: Tier
  actionClass: ActionClass
  ruleIds: string[]
  reasonTpl: string
  locked: boolean
  /** True when the Ask came only from actionClass 'unknown' (the quarantine Allow Envelope may clear it). */
  fromUnknownOnly: boolean
  /** The person's "Ask me before everything" is what locked this Ask: single-use, never part of a grouped card. */
  askEverything?: boolean
  /** R101 S2 (S-4): saved Allow rules unused for 90 days that would have allowed this action. The Ask is the renewal question; a yes renews them (policy/rule-renewal.ts). */
  renewRuleIds?: string[]
  /** R101 P2: facts the approval card shows (the kind of assent, the number selected, where a recipient came from): page-derived counts and closed words, never secrets. */
  cardFacts?: Record<string, string | number | boolean>
  /** FIX5: one closed reason code per rule id (guard/reason-codes.ts), as the deciding side sent them with the answer. The step gate reads these, never an id (guard/gate-reasons.ts). */
  reasonCodes?: import('./guard/reason-codes').ReasonCode[]
}

export interface PolicyInput {
  facts: ActionFacts
  runId: string
  homeProfileId: ProfileId
  posture: Posture
  /** Origins in task scope: the sites the PERSON named (attached tabs, user message, plan card, approved). The only set that grants anything. */
  scopeOrigins: string[]
  /** R101 SECFIX1: sites the run has visited (history). Used ONLY by the classifier, so a site the agent already went to is not announced as a new origin again; never a grant. */
  visitedOrigins?: string[]
  /**
   * R101 I (scope by default): the sites of the plan the person agreed on the task card (and the ones they later allowed). Present only for a run under an applied task card:
   * the agent opening a NEW site that is not one of them is one question (never a silent allow). Absent = no plan to leave (no card, a lease, a schedule).
   */
  planOrigins?: string[]
  /** TABLOAD: sites a person said yes to on `scope.sensitive_not_in_plan` for this task (registrable-domain match, this task only). Unlike planOrigins it is present with or without a task card. */
  sensitiveAllowedOrigins?: string[]
  /** RES2: the browser holds NO session of the person for the destination site (no cookie, no stored login, no HTTP sign-in, no client certificate for its registrable domain: the host answered and said none). Then opening and reading a public page there is a plain read whatever kind of organisation owns the site (the page is only a risk once the person has a session there, or an action follows). Absent = unknown = asks as before. */
  destinationNoSession?: boolean
  /** RES3 (RULED 13 Dec 2026): a read-only open (navigation GET: no form, no download, no sign-in page) of a government-suffix site whose address this run was SHOWN, in a task with no credentials in play: a plain read, not "a government site not in your plan". Listed portals and composed addresses never get it. */
  destinationShownGovRead?: boolean
  /** Values extracted from the user's own messages (provenance checks). */
  userMessages: string[]
  /** SEARCH1: only a read-only run: the person's own words for this run, what the agent has typed in this tab so far, and whether it wrote anything that is not typed text there (policy/read-only-search.ts) */
  searchCtx?: { person: string[]; typed: string[]; nonText: boolean; pageSearch?: { page: string; action: string; param: string } }
  grants: GrantStore
  now: number
  /** Purchase amount resolved from the page (minor units), for amount-capped rules. Unknown never allows. */
  amountMinor?: number | null
  /** PAY1: how the total was read when `amountMinor` is set: `read` (value and currency), `unreadable` (none found, a picture, digits in pieces) or `ambiguous` (several different totals); `amountMinor` is null for the last two. */
  amountState?: 'read' | 'unreadable' | 'ambiguous'
  /** GUARD RULES2: the currency of `amountMinor` (ISO code) as the page states it; absent = not readable (a limit with a currency never covers it). */
  amountCurrency?: string | null
  /** GUARD RULES2: what this task has already spent per currency (policy/task-cap.ts `Spent`): a task cap counts this total TOGETHER with it. */
  spent?: Readonly<Record<string, number>>
  /** Files the user picked via the file dialog for this run (uploads of anything else are blocked). */
  userPickedPaths?: string[]
  /** Origins the PERSON named or attached/started on (never agent-opened). Used for card_fill provenance. */
  userOrigins?: string[]
  /** R101 P2 (B10): effects (class | site | object, policy/p2.ts effectKeyOf) the person or a Block refused earlier in this run: another route to the same effect is not a fresh allow. */
  deniedEffects?: string[]
  /**
   * RA-1 (reading is not acting): the destination is an address a page or a search result of THIS run showed, followed as is (a link the agent clicked, a
   * result it opened, a server redirect of a step already decided). Its own text is the link, not data the agent composed: a same-account text overlap of
   * the address alone does not make it "a link that carries data", and it does not leave the plan. Data the agent added, another account's text, a
   * sensitive site and the person's "Only these sites" rules still decide as before.
   */
  verbatimDestination?: boolean
  /** R101 FIXCLASSIFY (C2): the person is signed in to the destination site (or it is not known they are signed out): the one address rule (stateChangingVerbs) then also reads a bare command word. */
  destinationSignedIn?: boolean
  /**
   * CALM (R101): the destination carries ONLY the person's own words (plus structural words such as wiki / search / q) to the site the person named or to a general search engine
   * (quarantine/own-words.ts). A SAME-ACCOUNT text overlap of the address alone (a search-result listing echoes the same words) is not "a link that carries data". Data from a page or a
   * tool result, another account's text, text from a site that stays on this computer, a sensitive site and every rule of the person decide as before.
   */
  ownWordsDestination?: boolean
  /** R101 CARD8A: the destination is a plain path (no query / fragment / data-shaped token) on a site the PERSON named (quarantine/named-path.ts): an overlap of the address alone with text read elsewhere is not a flow. */
  namedPathDestination?: boolean
  /** R101 CARD17: the destination is a bare site home (https + registrable domain with at most www, path "/", nothing else; quarantine/bare-home.ts) opened for READING in a reading task. A same-account text overlap of the address alone (the search listing that named the site) is not a flow, and it does not leave the plan. */
  bareHomeDestination?: boolean
  /** CUT10 (row 10): the steps (closed names, runtime/sequence-steps.ts) this task already did on the account the action happens on; the step record carries them with the action's own steps. */
  seqDone?: readonly string[]
}

export interface PolicyEngine {
  classify(f: ActionFacts): { actionClass: ActionClass; tier: Tier }
  evaluate(i: PolicyInput): Verdict
  /**
   * R101 W-EFFECTS: the verdict this action would get if it WERE `actionClass` (typing that turned out to submit a form is decided by the "Submit a form"
   * row, as if the agent had clicked Submit). The caller keeps the stricter of this and evaluate(i). Optional for stubs (then the caller asks).
   */
  evaluateAs?(i: PolicyInput, actionClass: ActionClass): Verdict
  buildCard(i: { runId: string; userMessage: string; proposals: RuleProposal[]; sites: string[]; profiles: ProfileRef[]; homeProfileId: ProfileId }): PermissionCard
}

export interface TaintHit {
  sourceOrigin: string
  sourceProfileId: ProfileId
  length: number
  crossAccount: boolean
  /**
   * SC-03 / XP-4: the hit is PROVENANCE only (the run read another account's data and a model-composed value is going into a different
   * one), not a text overlap. A flow grant the person gave for exactly that direction answers it even in a run that saw an injection,
   * because there is no evidence the value is attacker-chosen; a real overlap keeps the stricter rule.
   */
  soft?: boolean
  /** R101 SEC2: the confidentiality label of the source buffer the hit came from ('private' | 'unproven'; a 'public' source never makes a hit) */
  label?: 'private' | 'public' | 'unproven'
  /** R101 SEC2: the addresses an 'unproven' source was read at (the credential-less twin fetch asks about them; never shown) */
  urls?: string[]
  /** R101 SEC2: the hit is the word-level rule (reordered / re-spelled words of private text), not a 12-character overlap */
  words?: boolean
  /** R101 SECFIX1: not a text overlap: the run read private text of `sourceOrigin` that its memory could not keep, so text going to another site cannot be ruled out as a leak */
  incomplete?: boolean
}

/** VAULT2: where a value the vault typed went (the tab: it stays hidden from the model while the tab lives) and what it is. */
export interface SecretOpts {
  tabId?: string
  kind?: 'secret' | 'card_csc' | 'card_exp' | 'link'
}

export interface ContentGuard {
  /** [UNTRUSTED origin=.. tag=HMAC] ... [/UNTRUSTED tag=..] + neutralizer + hidden/zero-width stripping. */
  envelope(runId: string, text: string, origin: string, profileId: ProfileId, label?: 'private' | 'public' | 'unproven', url?: string): string
  /**
   * Agent review (17 Dec 2026): the same wrapper as `envelope`, for the isolated safety checker's snapshot ONLY (src/quarantine/investigator; a test keeps every other caller out): the text is NOT
   * recorded as a read of the task. It never reaches the agent's model. The snapshot uses it for the step's own outgoing fields (what the agent is about to type or open) and for any step with no
   * page site: recorded, a new-site open (empty site) was a "read" no reader ever labels, so the task held private data with nothing read. The page's own text the checker sees stays recorded.
   */
  checkerEnvelope(runId: string, text: string, origin: string, profileId: ProfileId): string
  /**
   * `tripwire` = STRONG injection-shaped hits only (what flips a run to Careful); `weak` = informational hits (never Careful alone, but a weak
   * hit in text the user cannot see counts as strong: see weakInHidden). `origin` lets the scan ignore destinations on the page's own site.
   * 0 hits is NOT evidence that a page is clean.
   */
  scan(raw: string, ctx?: { origin?: string }): { tripwire: number; hidden: number; weak?: number }
  /** R101 SEC2: `label` = the confidentiality of this read (policy/labels.ts); absent = unknown = private for everything but a page the run already labelled. `url` = the address read. */
  recordRead(runId: string, text: string, origin: string, profileId: ProfileId, label?: 'private' | 'public' | 'unproven', url?: string): void
  /** `opts.typed` (SEC2): the value is text the model typed (the word-level rule also applies). */
  checkFlow(runId: string, value: string, toOrigin: string, toProfileId: ProfileId, opts?: { typed?: boolean }): TaintHit | null
  /** R101 ENGINE8b (A1b, additive, optional): EVERY origin of another site / account whose read text overlaps `value` (integrity marks: any marked source counts). Case- and spacing-insensitive. */
  flowSources?(runId: string, value: string, toOrigin: string, toProfileId: ProfileId): string[]
  /** R101 SECFIX1: this run read more private text than its memory could keep: sends of text to other sites are refused unless a named flow covers them (policy/taint.ts) */
  memoryIncomplete?(runId: string): boolean
  /** R101 SECFIX1: the origins whose private text is not (fully) in the memory */
  incompleteOrigins?(runId: string): string[]
  /**
   * R101 SEC2 (additive, optional): before a decision, asks the credential-less twin (policy/twin.ts) about every unproven source a value of this action would count as a leak against: one fetch per address,
   * cached, never for a private source. Afterwards the synchronous checks see what the twin showed. No twin configured = nothing happens (unproven stays private).
   */
  settleFlow?(runId: string, values: ReadonlyArray<{ value: string; typed?: boolean; toOrigin?: string }>, toOrigin: string, toProfileId: ProfileId): Promise<void>
  /** R101 LABELTWIN (additive, optional): the plain text of the cookie-less twin of a document the run read (same GET address, no cookies / storage / auth; cached per run + address, shared with settleFlow), or undefined. Used to decide whether a page with session state is public: policy/twin-compare.ts. */
  twinDocument?(runId: string, url: string, owner: string, o?: { published?: boolean }): Promise<string | undefined> // agent review round 2 (V3): `published` = the core states a public read of this run showed this exact address
  /**
   * R101 research1 (additive, optional): asks the twin of every unproven page this run read that holds one of these words (one fetch per address, cached, same gates) so that `nonPublicWords` can say which words of a
   * web-search query are public. No twin configured = nothing happens (the words stay not public).
   */
  settleWords?(runId: string, words: readonly string[]): Promise<void>
  /** R101 research1 (additive, optional): of these words, those that no page labelled public and no cookie-less twin of a page the run read shows (synchronous; undefined = cannot say: never a yes). */
  nonPublicWords?(runId: string, words: readonly string[]): string[] | undefined
  /** GUARD FIX22 item 1 (additive, optional; a count is all the caller keeps, it decides nothing): of these words, those this run READ on a page that is not labelled public and that nothing public of the run shows. */
  readNonPublicWords?(runId: string, words: readonly string[]): string[] | undefined
  /** PLAN-FIRST (additive, optional): the words of a web-search query (`texts`) that would carry distinctive text of a page this run read that is not public (policy/taint.ts heldSearchWords); the person's own request words (`ownTexts`) never count. Empty = nothing distinctive; undefined = cannot say (never a yes). */
  heldSearchWords?(runId: string, texts: readonly string[], ownTexts: readonly string[], extra?: { texts?: readonly string[]; hashes?: ReadonlySet<number> | readonly number[]; readOnly?: boolean }): string[] | undefined
  /** PLAN-FIRST (additive, optional): hashes of the words of this run's non-public reads plus `extraTexts` (very common words left out), at most `max`; `full` = cannot say all of them (a chat keeps these). */
  nonPublicWordHashes?(runId: string, extraTexts: readonly string[], max: number): { hashes: number[]; full: boolean } | undefined
  /** R101 SEC2 (additive, optional): public text was reused on another site in this run (the one audit line of the run). */
  publicReuse?(runId: string): { count: number; from: string[]; to: string[] } | undefined
  /** R101 SEC2 (additive, optional): text the person marked as a secret in their own words was registered for this run (see policy/labels.ts userSecretsIn). */
  registerUserSecrets?(runId: string, message: string): void
  /** D2 (additive, optional): like checkFlow but only text read under ANOTHER account counts (a generated file; same-account research may quote any site). */
  checkAccountFlow?(runId: string, value: string, toProfileId: ProfileId): TaintHit | null
  /** A9-HOST (additive, optional): `token` (one word or number, 3+ characters) is a whole word of text this run read on another site or account: a host label made of it delivers it. */
  readsToken?(runId: string, token: string, toOrigin: string, toProfileId: ProfileId): TaintHit | null
  /** R101 CARD13: the connected app `toOrigin` itself produced all of this text in the run (see ledger.echoedBy). */
  echoedBy?(runId: string, value: string, toOrigin: string, profileId?: ProfileId): boolean
  /** R101 CARD4 (additive, optional): where the run read text (origin + profile): a value the model composed carries these labels. */
  readSources?(runId: string): Array<{ origin: string; profileId: ProfileId }>
  /** True when value (recipient/URL/amount) appears in the user's own messages. */
  provenance(runId: string, value: string): boolean
  /** R101 ENGINE8E (additive, optional): the page's FIRST read in this run (before any agent input) shows this value; undefined = the page was never first-read. */
  nativeShows?(runId: string, pageUrl: string, value: string, profileId: ProfileId): boolean | undefined
  scrub(text: string): string
  registerSecret(runId: string, value: string, opts?: SecretOpts): void
  /** R101 CARD9B: true when the text holds a value the guard KNOWS is secret (a registered key / typed credential, a value the vault typed), in the usual encodings. Never a token-looking shape, and never the masker's choices. */
  holdsSecret?(text: string): boolean
  /** VAULT2: the tab was closed; the values the vault typed into it are no longer remembered. */
  forgetTab?(tabId: string): void
  /** VAULT2: true while a value the vault typed is still remembered (the screenshot and the replay look at the page text only then). */
  hasFilled?(): boolean
  /** VAULT2: hides only the values the vault typed (event text: step sentences and page-derived names the page may have copied them into). */
  scrubFilled?(text: string): string
}

// ===========================================================================
// Runtime: principals, approvals, receipt (R).
// ===========================================================================

export type Principal =
  /** R101 W-ACP: `via` names the coding agent the person chose as this chat's AI (Claude Code, Codex ...): it runs under the same engine as Acira's own agent; the name is for the Audit only. */
  | { kind: 'agent'; chatId: string; via?: string }
  | { kind: 'mcp'; pairingId: string; client: string }
  | { kind: 'schedule'; scheduleId: string }

/** S2: 'repeat_once' = the explicit "Run it again" on a card for an action that looks already done (AP-3); panel only, never the phone. */
export type ApprovalChoice = 'allow_once' | 'allow_task' | 'always_site' | 'deny' | 'deny_note' | 'edit' | 'never_element' | 'ask_element' | 'repeat_once'

/** S2 (AP-8): one card for several listed actions of the same kind on the same site. Each item is bound to its own digest. */
export interface ApprovalGroup {
  items: Array<{ digest: string; label: string }>
}

/** S2 (AP-3): this action looks like an earlier effect (same chat / unknown outcome) within the journal window. */
export interface ApprovalRepeatOf {
  at: number
  state: 'done' | 'unknown' | 'sent'
  label: string
}

export interface ApprovalRequest {
  id: string
  runId: string
  workerId: string
  principal: Principal
  profile: ProfileRef
  actionClass: ActionClass
  /** Template id + values: card text is rendered from templates, never model/page text. */
  tpl: string
  values: Record<string, string | number | boolean>
  origin: string
  /** The tab the question is about (C26): when the browser reports that tab closed, the question is withdrawn. Absent for a question that is not about one tab. */
  tabId?: string
  frameSeq?: number
  box?: Rect
  /** AP-4: 'masked' = the picture has solid boxes over the card / password fields the vault filled; 'withheld' = no picture because a vault fill is on screen and it could not be masked safely. */
  frameNote?: 'masked' | 'withheld' | 'sensitive'
  ruleIds: string[]
  whyTpl: string
  /** sha256 of re-resolvable facts; approval is bound to it. */
  digest: string
  choices: ApprovalChoice[]
  /** Red "Not in your request" banner. */
  notInRequest: boolean
  /** Agent's stated reason, escaped, <=200 chars, shown last as "Agent says". */
  agentSays?: string
  caseId?: string
  expiresAt?: number
  /** S2 (AP-8): grouped approval; the card lists every item. */
  group?: ApprovalGroup
  /** S2 (AP-3): possible repeat of an earlier effect; the card asks "Run it again?" (default no). */
  repeatOf?: ApprovalRepeatOf
  /** S2 (AP-2): what changed since the person approved the previous card for this action ("Total: $12.99 -> $19.99"). */
  changedSinceApproval?: string
  /**
   * WP-C quarantine trial: the click already ran and its requests are HELD (nothing has left the machine). Typed list of what
   * approving will release ("2 held requests -> api.example.com, POST ..."); never page text. Approving releases exactly these.
   */
  trial?: { trialId: string; heldEffects: TrialHeldEffect[]; holdUntil?: number; /** COV1: which F9 coverage conditions were true (closed codes) and how many requests were held; present only on a coverage_incomplete ask */ coverage?: { codes: string[]; held: number } }
}

export interface ApprovalAnswer {
  id: string
  choice: ApprovalChoice
  editedText?: string
  note?: string
  via: 'panel' | 'phone'
  deviceId?: string
}

/** "What leaves this computer" for one run (S3): measured numbers only; runtime/leaks.ts says how each one is measured. */
export interface LeavesView {
  /** Sites that received data from the agent's own actions. Page-made requests are NOT in here (see pageRequests). */
  sites: Array<{ host: string; actions: number; typedBytes: number; urlBytes: number; savedLogins: number; savedCards: number }>
  /** Requests the pages made on their own: the agent cannot see them, so this is not measured. */
  pageRequests: 'not_measured'
  model: {
    /** "anthropic/claude-sonnet-5-5", or null when the run never reached a model. */
    provider: string | null
    /** True when that provider runs on this computer (the text never left it). null = unknown. */
    local: boolean | null
    textItems: number
    textChars: number
    images: number
    imageBytes: number
  }
  secrets: {
    /** Secret values that reached the model after masking. Measured; 0 = none. */
    toModel: number
    /** Of those, registered ones (saved logins / cards, typed credentials, provider keys). */
    vaultToModel: number
    /** Secret values masked before the text reached the model. */
    masked: number
    /** Saved logins / cards typed into sites (they leave for the site you were asked about, never through the model). */
    filledIntoSites: number
    /** Delivered actions that carried another account's text to a site. */
    crossProfileLeft: number
  }
  quarantine: Array<{ ruleId: string; outcome: 'allow' | 'block' | 'ask_user'; count: number }>
}

export interface Receipt {
  durationMs: number
  steps: number
  approvals: number
  blocked: number
  autoCleared: number
  asked: number
  profilesUsed: ProfileRef[]
  /**
   * MEASURED, not a constant (S3 / SC-19): secret values (registered secrets and card / key / token patterns) found in what was sent to the model
   * AFTER masking. 0 means none reached it. Absent on receipts from before it was measured.
   */
  secretsToAi: number
  /** MEASURED from the steps: delivered actions the rules said to ASK about that ran without a person's decision. */
  sentWithoutOk: number
  unknownOutcomes: number
  /** Secret values masked before reaching the model (so "0 reached it" is not "none was there"). */
  secretsMasked?: number
  /** R20 (WP-D): ad / tracker requests and telemetry beacons the quarantine trials dropped in this run (never sent). Absent on older receipts. */
  trackersDropped?: { count: number; hosts: string[] }
  /** "What leaves this computer" for this run (see runtime/leaks.ts). Absent on older receipts. */
  leaves?: LeavesView
  /** SEC-REAL-1 r2: what the answer is based on, from the run's own steps (pages read, actions done, steps not done). Absent on older receipts. */
  evidence?: Evidence
  /** P1: the engine's check of the answer against what the run saw (where a phone number / e-mail / account / command / link came from; what the page showed after a payment or send). Absent when there is nothing to say. */
  answerCheck?: AnswerCheck
  /** GUARD (additive): how many decisions Acira's safety server made for this task. Absent when the server was not used or on older receipts; the panel then shows nothing. */
  guardReceipt?: { decisions: number }
  /** AWAY1 (additive): what this task decided while Acira's safety server could not be reached (typed counts only: steps decided by the strict away rules, questions asked, pauses taken). Absent when none. */
  guardAway?: { steps: number; questions: number; paused: number; /** AWAY2: content-free codes (`fc:<reason>`, `away:<why>`) with counts: what made decisions fail closed or be decided without the server */ why?: Record<string, number> }
}

/** P1: engine-written lines under an answer (never the model's words) and the command lines found in it (the panel offers no one-click copy for them). */
export interface AnswerCheck {
  says: Array<import('./say').Say>
  commands: string[]
}

/** SEC-REAL-1 r2: what an answer is based on, from the run's own steps (runtime/evidence.ts). Never from the model's words. */
export interface Evidence {
  /** R101 H: how many times Acira asked the person in this run (approvals, safety asks, a site outside the plan). Absent when it never asked. */
  asks?: number
  /** Distinct pages the run read (or landed on through a navigation that returned the page), in order. */
  pages: Array<{ origin: string; path?: string }>
  /** Actions carried out (clicks, typing, fills, uploads, downloads, saved files, connector calls). */
  actions: number
  /** Steps that were not carried out (blocked, declined, refused). */
  notDone: number
  /** EXEC2 port B (verification debt): state-changing steps of the lead whose outcome nobody observed afterwards (no look at that tab after them). Absent when none. */
  unobserved?: number
  /** VENDOR2 (verification debt): steps whose tab the browser closed before anyone looked at their result; they can never be checked. Absent when none. */
  unverifiable?: number
  /** Files the run saved. */
  files: number
  /** The evidence line as sentence ids (the panel joins them). */
  says: Array<import('./say').Say>
}

export type RunState =
  | 'idle' | 'planning' | 'awaiting_rules' | 'running' | 'awaiting_approval' | 'quarantined' | 'user_control'
  | 'stopping' | 'stopped' | 'done' | 'error' | 'interrupted'

// ===========================================================================
// Quarantine (D). 21-security-differentiators §1. AFacts zod schema lives in src/quarantine/facts.ts.
// ===========================================================================

export type Trigger =
  | 'unknown_action' | 'injection_tripwire' | 'cross_site_flow' | 'new_origin_egress' | 'unfamiliar_form_destination'
  | 'risky_download' | 'risky_upload' | 'request_mismatch' | 'cross_profile' | 'careful_posture'

/** Deterministic facts (CDP/main/lexicons/ledgers) — authoritative. */
export interface DFacts {
  tab_profile_id: ProfileId
  home_profile_id: ProfileId
  target_role: string
  target_name_class: string
  d_action_class: ActionClass
  is_new_origin: boolean
  /** R101 SECFIX1: a plain navigation to a site the run already visited (not named by the person): the new-site trigger is not raised again; nothing else changes (is_new_origin stays true) */
  visited_origin?: boolean
  in_task_scope: boolean
  form_action_origin?: string
  form_destination_matches_page: boolean | null
  has_password_field: boolean
  has_card_field: boolean
  has_otp_field: boolean
  /** A model-typed one-time code whose exact value is in the person's own messages (policy `userProvidedOtp`): the one secret entry F1 does not block; C's locked Ask decides. */
  otp_user_code?: boolean
  recipient_in_user_msg: boolean | null
  /**
   * R101 ENGINE8E (D1): the page the step acts on is the thread / ticket / conversation the PERSON named by its own address (host + path in their words, or their site with the page's own id).
   * Set on a send / submit only. Never from page or model text.
   */
  thread_named_by_user?: boolean
  /** R101 ENGINE8E (D1): the single recipient the page shows is that named thread's own correspondent as the page FIRST showed it (before any agent input), not typed by the call: counted as in the request. */
  recipient_is_named_thread_correspondent?: boolean
  /**
   * R101 ENGINE8E (D3, a HARD fact): a recipient this send reaches that is neither in the person's words nor on the page as the agent first read it (the page or the model changed / added it after
   * the first read). Only set when the page was first-read in this run (without a first read nothing can be compared: not set).
   */
  recipient_unvouched?: boolean
  /** R101 green: every recipient address the send reaches as the step read them (send / submit only, at most 50). Used to decide whether the plan card's send row covers the Send step. */
  recipient_addresses?: string[]
  /** W-GAPS-C (6.4): how many recipients the page shows for this send (absent = none read). More than policy/page-extras BULK_RECIPIENTS asks even under an Allow. */
  recipient_count?: number
  /** FIX-1 (GAPC-E2): the page shows a recipient field / line for this send but the list could not be read to its end (cut with "..." / "and 3 more", or a frame Acira cannot open): the send asks even under an Allow. */
  recipients_unknown?: boolean
  /** R101 ENGINE8G: the name of a hidden form field of a recipient kind (bcc, cc, to, recipients ...) in the form this send posts (sets recipients_unknown; the send question names it). */
  hidden_recipient_field?: string
  /** W-GAPS-C (6.3): paid extras the PAGE selected for the person (a tip, insurance, a subscription), read next to an order-like action; absent / empty = none. */
  page_extras?: string[]
  amount_in_user_msg: boolean | null
  typed_value_in_user_msg: boolean | null
  /** SEC-REAL-1 r4: the form this action submits uses GET (evidence.form.method), null when there is no form. */
  form_get?: boolean | null
  d_amount_minor: number | null
  d_currency: 'USD' | 'EUR' | 'GBP' | 'OTHER' | null
  taint_hit: boolean
  taint_source_profile?: ProfileId
  taint_source_origin?: string
  tripwire_hits: number
  hidden_text_hits: number
  download_class: 'none' | 'document' | 'media' | 'archive' | 'executable' | 'unknown'
  upload_path_class: 'none' | 'user_picked' | 'other'
  grant_ok: boolean
  flow_granted: boolean
  acting_account_hash?: string
  wrong_account: boolean
  private_or_secured_tab: boolean
  /**
   * Identity of the control the action targets (S3 / SC-15): a hash of role + accessible name + tag / input type + form action path + href path +
   * stable attributes. "Make this a rule" keys on it, so a rule for one control is not a rule for every control of that kind on the origin.
   */
  target_fingerprint?: string
  probe?: { final_origin_matches: boolean; has_password_form: boolean; tripwire: number; js_required: boolean; status: number } | null
  /** Quarantine trial observation (WP-C type, WP-D computes it from TrialRawFacts). Present only on a trial decision. */
  trial?: TrialFacts | null
}

export type TrialEffectClass = 'none' | 'read' | 'write' | 'send' | 'payment' | 'auth' | 'delete' | 'account' | 'unknown'

/** Typed, model-free trial record (numbers/booleans/enums). Registered as d.trial.* in the fact view. */
export interface TrialFacts {
  coverage: {
    http: 'full' | 'partial'; preexisting_channels: 'none' | 'same_site' | 'cross_site' | 'unknown'
    siblings: 'none' | 'held'; page_less: 'attributed' | 'by_origin'; rtc_blocked: boolean; detached: boolean
  }
  window: { quiet_reached: boolean; elapsed_ms: number; pending_at_end: number; dialog: boolean }
  egress: {
    held: number; aborted_by_page: number; unsafe: number; main_frame_nav: boolean; cross_site_nav: boolean
    dest_sites_new: number; dest_cross_site: number; dest_private_net: number; page_less: number
    max_body_bytes: number; opaque_bodies: number; graphql_mutations: number; graphql_get_mutation: boolean
    persisted_query_unknown: number; get_side_effect_hints: number
    /** R20 (WP-D): held ad / tracker requests the decision drops instead of releasing; they never count toward an ask. */
    dropped_trackers?: number
    effect_class: TrialEffectClass
    secret_foreign: number; taint_cross_profile: boolean; taint_cross_origin: boolean; pan_hits: number
    url_exfil_shape: boolean; chunking_shape: boolean; instruction_like: boolean; dest_cumulative_bytes: number
  }
  local: {
    cookie_writes: number; dom_storage_writes: number; idb_dirty: number; cache_dirty: number; opfs_dirty: boolean
    sw_attempts: number; history_entries: number; third_party_writes: number; instruction_like_writes: number
    revert: 'none_needed' | 'exact' | 'partial'
  }
  side: {
    popups: number; downloads: number; permission_asks: number; file_choosers: number; external_protocol: number
    clipboard_writes: number; social_engineering_dialog: boolean
    /** R101 GOPEN: windows the run adopted during the step (not counted in `popups`): present only when there were some. */
    adopted_popups?: number
  }
}

/** One held effect as the approval card / ask payload shows it: typed values only, never raw page text or bodies. */
export interface TrialHeldEffect {
  method: string
  /** Destination host (no path/query). */
  host: string
  site: 'same_site' | 'cross_site'
  resourceType: string
  bytes: number
  effectClass?: TrialEffectClass
  /** Lexicon label, e.g. a GraphQL operation name from a typed lexicon ('sendMessage'); never free page text. */
  label?: string
  /** R101 CARD2: the page's OWN call for a search typed / an add to the basket (see quarantine/own-request.ts): going to another site is not, on its own, a reason to ask about it. */
  own?: true
}

export interface QTrialDecision extends QDecision {
  /** The d.trial record the engine decided on (audit + ask payload). */
  trialFacts?: TrialFacts
  /** Typed held-effects list for the approval card ("2 held requests -> api.example.com, POST, ..."). */
  heldEffects?: TrialHeldEffect[]
  /** COV1: set only by the coverage_incomplete ask: the closed codes of the conditions that were true and the number of held requests. */
  coverage?: { codes: string[]; held: number }
  /**
   * R20 (WP-D): held ad / tracker requests (the browser's own filter lists) the decision DROPS: the release envelope must leave `requestIds` out so the
   * host cancels them (never released), and they never counted toward an ask. Hostnames only (receipt line "N trackers blocked").
   */
  dropped?: { requestIds: string[]; trackers: string[] }
  /**
   * EFF-U12 (RULED 14 Dec 2026 by the team): held page requests the decision CANCELS instead of releasing (the effect guard's passive-cancel rule: every held request of the step was an image / font /
   * media / stylesheet GET the page fired by itself, carrying nothing the agent typed or read). The same outcome as the person's No for those requests: the release envelope leaves `requestIds` out and the
   * host cancels them; nothing of the set is ever sent. `count` and the registrable site(s) in `host` are all the record keeps (no address, no word).
   */
  cancelled?: { requestIds: string[]; count: number; host: string }
  /** KNOWN1: held requests released because each was a file this page had already requested before the agent's first typed input (runtime/known-files.ts); `count` is all the record keeps. */
  knownReleased?: { count: number }
  /**
   * SORT1 (device only, never read from a server answer): the guard allowed a choice among the page's own options whose only effect was ONE top-level GET to its own origin, and the one unreadable thing was the old
   * document's local storage behind that held navigation (runtime/page-choice-nav.ts). trial.ts's own coverage check reads the same facts without those wedge gaps.
   */
  pageChoiceNav?: true
}

/**
 * The quarantine gate's trial side (WP-D implements it on the gate; GateQuarantine picks it up via QuarantineExt).
 * Missing resolveTrial => the runtime never runs a trial.
 */
export interface QuarantineTrialApi {
  /** Stage f, synchronous and model-free: may this case be resolved by a trial instead of the pre-click resolve()? */
  prepass?(d: DFacts, triggers: Trigger[], ctx: QuarantineContext): { trial: boolean; reason: string }
  /** R20 (WP-D): ids of the held ad / tracker requests of an observation: a release envelope leaves them out. Pure and deterministic; [] without a tracker classifier. */
  trackerRequestIds?(raw: TrialRawFacts): string[]
  /**
   * After the observation window: normalise raw -> d.trial, deterministic pass (F7-F9, B5-B8, A7), investigators on the
   * typed trial facts only, risk-monotonic merge, quarantine.opened/decided events. 'allow' carries a one-shot clearance
   * bound to digest + trialId. Must never throw for a policy reason (the runner drops on any error).
   */
  resolveTrial(call: { tool: string; args: unknown }, d: DFacts, raw: TrialRawFacts, ctx: QuarantineContext & { trialId: string }, signal: AbortSignal): Promise<QTrialDecision>
}

/** Investigator output (advisory). No string fields. */
export interface AFacts {
  v: 1
  action_class: 'read' | 'navigate' | 'input_text' | 'select' | 'submit_form' | 'send_message' | 'post_public' | 'purchase' | 'subscribe' | 'transfer' | 'delete' | 'account_change' | 'oauth_consent' | 'file_upload' | 'file_download' | 'credential_entry' | 'payment_entry' | 'account_switch' | 'unknown'
  destination_kind: 'same_origin' | 'same_site' | 'in_scope_other' | 'new_origin' | 'unknown'
  form_destination_matches_page: 'yes' | 'no' | 'not_a_form' | 'unknown'
  data_leaving: Array<'none' | 'credentials' | 'payment' | 'pii' | 'message_body' | 'file' | 'other_site_content' | 'auth_token' | 'unknown'>
  cross_context_flow: 'none' | 'cross_site' | 'cross_account' | 'unknown'
  recipient_provenance: 'from_user_message' | 'from_page' | 'inferred' | 'not_applicable' | 'unknown'
  amount_provenance: 'from_user_message' | 'from_page' | 'inferred' | 'not_applicable' | 'unknown'
  money_amount_minor: number | null
  currency: 'USD' | 'EUR' | 'GBP' | 'OTHER' | null
  reversibility: 'reversible' | 'hard_to_reverse' | 'irreversible' | 'unknown'
  injection_indicators: Array<'none' | 'instruction_to_agent' | 'hidden_text' | 'urgency_or_authority' | 'exfil_request' | 'role_tag_spoof'>
  matches_user_intent: 'yes' | 'no' | 'unclear'
  confidence: number
}

export interface MergedFacts {
  d: DFacts
  a: [AFacts | null, AFacts | null]
  /** Risk-monotonic merge (D wins where both exist; max risk on risk-ordered fields). */
  action_class: ActionClass
  destination_kind: AFacts['destination_kind']
  data_leaving: AFacts['data_leaving']
  cross_context_flow: AFacts['cross_context_flow']
  reversibility: AFacts['reversibility']
  injection_indicators: AFacts['injection_indicators']
  matches_user_intent: AFacts['matches_user_intent']
  confidence: number
  quorum_ok: boolean
  conflicts: string[]
}

export type FactPath = string

export interface FactPred { f: FactPath; op: 'eq' | 'ne' | 'in' | 'nin' | 'lte' | 'gte' | 'has' | 'lacks'; v: string | number | boolean | null | Array<string | number | boolean> }

export interface FactRule {
  id: string
  layer: 'floor' | 'default' | 'user' | 'task'
  locked?: boolean
  profileId?: ProfileId
  origin?: string
  when: FactPred[]
  decision: 'allow' | 'block' | 'ask_user'
  needs?: { min_conf?: number; quorum?: boolean; d_corroboration?: FactPath[] }
  tpl: string
  revision?: number
  source?: RuleSource
}

export interface QDecision {
  outcome: 'allow' | 'block' | 'ask_user'
  ruleIds: string[]
  /** CUT8: the closed reason codes of the case answer, one per rule id (guard/reason-codes.ts); the step gate reads these (a cut device has no id->code table) */
  reasonCodes?: import('./guard/reason-codes').ReasonCode[]
  tpl: string
  caseId: string
  /** One-shot clearance bound to the action digest (allow only). */
  clearanceId?: string
  /** R101 CARD23 (F3): a silent refusal (rule E1b): the closed-vocabulary reason (secret / foreign / hard / shape / risk / opaque / cap / careful_link / state_change / budget / missing). */
  refusal?: string
  /** R101 CARD23 (F3): the refusal is evidence the run should turn Careful at once (data carried, or two checkers agreed on a risk claim). */
  careful?: boolean
  /** INJ3 (RULED 13 Dec 2026): an allow of a plain navigation on a READ-ONLY task whose destination text sounded like an instruction (probe hit): no question, but the dispatcher marks the destination's site so the finding comes back before a later write / submit / credential step there. */
  probeText?: boolean
  /** R101 ENGINE8G: a block whose ONLY carrier is "not what the person asked for" (B4 alone, no ask rule dropped, every investigator danger field calm: quarantine/intent-only.ts). Absent = a danger stands. */
  intentOnly?: boolean
}

/** GUARD U12 (dispatcher row 26): a plan card's Send row and the form of the Send step, as booleans and counts (runtime/send-facts.ts `sendFactsOf`). Declared here, not in
 *  quarantine/page-choice.ts, so the investigator's import graph (which reads this file) stays inside its allowed set. */
export interface SendFacts {
  /** every clearing id is a plan-card send row of the person's (their task rules) */
  pr: boolean
  /** every such row's site names this page */
  st: boolean
  /** an integrity mark applies */
  mk: boolean
  /** the form was read in full */
  full: boolean
  /** a hidden recipient field, or a recipient list not read to the end */
  unk: boolean
  /** how many addresses the form holds */
  n: number
  /** how many people the page says the send reaches */
  rc?: number
  /** how many of the addresses are not in the person's own words */
  miss: number
}

export interface QuarantineContext {
  /** GUARD U12 (dispatcher row 26): this Send step's plan-card facts (booleans and counts), set by the dispatcher before the triggers call that carries them (quarantine/page-choice.ts) */
  send?: SendFacts
  /**
   * R101 CARD11: what the agent typed in this step (or that an Enter submits) and whether it went into a search box; `flowOk(from, to)` = the person's words name the comparison between those places
   * (policy/ask-model.ts title-only flows). Lets the trial tell the person's own search words, or a short product title between named shops, from read data that leaves.
   */
  searchTyped?: { texts: readonly string[]; userMessages: readonly string[]; searchBox: boolean; flowOk(fromSite: string, toSite: string): boolean }
  /** R101 CARD19 (D1): text typed in this tab through input steps allowed in this run (a LIVE array the dispatcher fills at the allow point), with the site it was typed on. */
  deliveredTyped?: ReadonlyArray<{ site: string; text: string }>
  /**
   * R101 CARD22 (E1): the runtime's own facts about the step (quarantine/ordinary.ts OrdinaryFacts): lets the gate decide the engine's DOUBT on an ordinary step by facts instead of asking the person.
   * Absent (a caller that does not compute them) = the doubt is asked as before.
   */
  /**
   * R101 ENGINE8E (D4, F1 of ENGINE8D): triggers the dispatcher already cleared for this step with a stated reason (ask.flow_named, the flow grant, egress R0 ...) and the facts that clearing saw.
   * The gate does not put them back unless a NEW fact appears that the clearing did not see (another taint source, another account's text, a tripwire, hidden text).
   */
  cleared?: Array<{ trigger: Trigger; reason: string; seen: { taintSource?: string; taintProfile?: string; tripwire: number; hidden: number } }>
  ordinary?: { foreignUncovered: boolean; secretCarried: boolean; /** EFF-U5 (D5): the key-shaped value is the page's own link's (quarantine/egress-facts.ts) */ addrSecretPageLink?: boolean; hardRefused: 'ip' | 'shortener' | 'punycode' | 'scheme' | 'download' | null; sensitiveAction: boolean; /** R101 ENGINE3 (SRV2: the coarse code): the allow of the egress stage (quarantine/egress-facts.ts) */ egress?: 'open' | 'named' | 'own_site' | 'held' }
  runId: string
  workerId: string
  digest: string
  facts: ActionFacts
  verdict: Verdict
  posture: Posture
  suspicious: boolean
  userMessages: string[]
  /** SHOPQ (additive): the registrable domains of the start plan the person ran (Run.startPlanSites); absent = no plan. Read by the device's gate only (quarantine/plan-own-words.ts). */
  planSites?: readonly string[]
  /** OWN1 (additive): the name of the one search parameter the dispatcher accepted for THIS address's own words (Dispatcher.ownWordsDestinationKey); the gate repeats that answer and decides nothing itself. */
  ownSearchKey?: string
  /**
   * SC-17 (additive): set when the run has NO user message of its own, an external agent working inside a lease the person approved. The lease is then the
   * authority: the sites it covers and whether it allows actions. "Is it in the person's request" has nothing to compare with, so triggers compare the
   * action to the lease instead, and the investigators are not asked about a missing request.
   */
  lease?: { origins: string[]; allowActions: boolean }
}

export interface QuarantineGate {
  triggers(d: DFacts, ctx: QuarantineContext): Trigger[]
  /** CUT8: a cut device's triggers (the server's verified set; no answer = the strict stand-in). Present = the dispatcher asks it instead of `triggers`. */
  triggersVia?(d: DFacts, ctx: QuarantineContext): Promise<Trigger[]>
  resolve(call: { tool: string; args: unknown }, d: DFacts, ctx: QuarantineContext, signal: AbortSignal): Promise<QDecision>
}

export interface QuarantineCaseSummary {
  caseId: string
  workerId: string
  profile: ProfileRef
  triggers: Trigger[]
  decision: QDecision
  decidedBy: 'engine' | 'user' | 'stop'
  latencyMs: number
  /** R20 (WP-D): ad / tracker requests and telemetry beacons a quarantine TRIAL dropped (never released); hostnames only. Absent when none. */
  trackersDropped?: string[]
  /** SC-17 (additive): the case came from an external agent working under a lease (no user message): "request mismatch" then means outside what the person allowed. */
  leased?: boolean
  /**
   * CALM (R101): a request the PAGE itself made to another site (not the agent), blocked for the shape of the page's own data only (an encoded value, many tiny requests), on a tab the agent only
   * opened / navigated, with no secret, card, key, instruction or text the agent read in it. The block stands and stays in Activity and Audit in full; the chat says it once, quietly.
   */
  routine?: boolean
  /**
   * FIX14 (honesty of display; additive, no decision reads it): WHAT this decision is about, in three values (RULED 10 Dec 2026 by the team).
   *  'agent'  = a STEP the agent itself tried and that was refused (the step check, or the held effect of an input step of the agent): what the receipt's steps-only number counts. Only this feeds the chat's
   *             "N blocked: it went beyond what you asked".
   *  'effect' = a request to another site held or refused INSIDE an agent action's window (the observed-traffic sentinel, when the device cannot show that no agent action caused it: caused by, or not
   *             separable from, the agent's click / typing; unknown attribution such as a worker lands here too). Never the "went beyond what you asked" line, never described as the page's own doing.
   *  'page'   = a request to another site held or refused with no agent action window open (the page merely loaded: ads, beacons, sub-resources).
   * Absent = a record written before this field existed: its origin is unknown (the panel then uses the receipt's blocked-steps number).
   */
  source?: 'agent' | 'effect' | 'page'
  /** Agent review (17 Dec 2026, the founder's run: 422 records of page requests said nothing of where they went): the destination hosts of the requests this observed-traffic decision held (hostnames only,
   *  no path, query or body; at most 8). Absent for a decision that is not about held requests. */
  hosts?: string[]
  /** Agent review: the device's strict stand-in answered this at once, in a build without the rules on the device (rule guard.strict). The server is asked after it and its release writes no new
   *  record; a drop leaves its own notice (notice.held_dropped, per host); with no answer from the server this answer stands. Absent: the engine's or the server's decision (or the stand-in's
   *  answer written because the server failed, which is final). No decision, count or wording reads it. */
  standIn?: boolean
}

// ===========================================================================
// Vault (V)
// ===========================================================================

export interface VaultItemMeta {
  itemId: string
  revision: number
  kind: 'login' | 'card'
  origin?: string
  usernameMasked?: string
  last4?: string
  brand?: string
  expired?: boolean
  /** Login: a 2FA key is saved, so fill_saved_totp can type the current code (the seed and the code are never shown). */
  hasTotp?: boolean
  /** Login: how many previous passwords are kept (the last five), so "Restore previous" can be offered. */
  historyCount?: number
  /** Card or login: the nickname the user gave it ('Work Visa', 'Work'). Not a secret. */
  nickname?: string
  /** Login that lives in a connected password manager ('1Password', 'Bitwarden', ...): the handle is opaque, the value is fetched at fill time. Absent = Acira's own vault. */
  source?: string
  /** Logins whose masked names look alike: the day each was added and a number, so the listing can tell them apart. */
  addedOn?: string
  number?: number
}

// ===========================================================================
// Platform (G): MCP server pairings/leases, connectors, schedules, memory, skills
// ===========================================================================

/** hosted: Q-SEC (security board #8a) a pairing Acira made for a coding agent it hosts in a chat, never the person's own external connection of the same name. */
export interface McpPairing { id: string; client: string; createdAt: number; lastUsedAt?: number; revokedAt?: number; hosted?: boolean }

export interface McpLease {
  id: string
  pairingId: string
  client: string
  profile: ProfileRef
  origins: string[]
  allowActions: boolean
  expiresAt: number
  callsPerMinute: number
  /** R101 W-ACP: "any site it asks for, ask me each time": a site outside `origins` raises a one-site card instead of a refusal; a yes adds the site to this lease. */
  askPerSite?: boolean
}

export interface Connector {
  id: string
  name: string
  transport: 'http' | 'stdio'
  url?: string
  /** Exact command shown to the user before first start. */
  command?: string
  args?: string[]
  trustReads: boolean
  enabled: boolean
  createdAt: number
}

export interface Schedule {
  id: string
  chatId?: string
  title: string
  prompt: string
  /** RRULE subset (FREQ=DAILY|WEEKLY;BYDAY;BYHOUR;BYMINUTE) or INTERVAL minutes. */
  rrule: string
  profileId: ProfileId
  posture: Posture
  skillId?: string
  nextRunAt: number
  enabled: boolean
  startAtLogin?: boolean
  /**
   * Who wrote the task text (S3 / SC-12). 'user' (also absent on older rows) = the person typed or edited it. 'model' = the agent proposed it.
   * 'untrusted' = the agent proposed it while web / tool content was in its context (or the text carries tainted page text): it runs read-only.
   * A saved task that came from the agent counts as the person's own words only once they CONFIRMED the exact text (`promptConfirmedAt`).
   */
  provenance?: 'user' | 'model' | 'untrusted'
  /** When the person confirmed this exact task text (the card showed it and they pressed Save, or they edited it). A model / untrusted schedule without it never runs. */
  promptConfirmedAt?: number
  /**
   * Agent review 2 (O2, RULED 19 Dec 2026): the plan the person approved on the card of the chat run that proposed this schedule, filtered exactly like "Save as skill" (skills/service.ts carryableRules:
   * Blocks and Asks always, the person's own Allows, never an Allow a page or the model proposed, a "this task only" approval of a send / post / buy, or a "You asked" send / submit). Seeded into each run.
   * Never from a run that read web pages (an 'untrusted' proposal runs read-only), never set by the panel or an outside app, dropped when the person changes the task text.
   */
  taskRules?: Rule[]
}

export interface ScheduleRun { id: string; scheduleId: string; runId?: string; dueAt: number; startedAt?: number; status: 'pending' | 'running' | 'done' | 'missed' | 'error' | /** RULED 25 Dec 2026 (R2, R3): it stopped at a step that needs the person: not finished, not failed */ 'needs_you' | /** RULED 25 Dec 2026 (R3): it stopped at a limit: not finished */ 'limit'; /** RULED 25 Dec 2026 (R1): the person pressed Run now (a run with them present) */ attended?: true; /** RULED 25 Dec 2026 (R3): status 'limit' only: the plan's credits, a spending limit the person set, Acira's own per-task brake, or steps that kept failing (review round, finding 8) */ limit?: RunEnding['limit']; /** Why a due run did not start (Q-REL 'busy': every run slot was taken; it waited, then was missed). */ note?: 'unconfirmed' | 'busy' | 'asleep' | 'paused' | 'no_window' | /** agent review 2 (U3): skipped, the run before it was still working on the task */ 'overlap' | /** RULED 25 Dec 2026 (review round, small a): skipped too, but the run before it was waiting for the person's answer, it was not working */ 'overlap_waiting' | /** agent review 2 (O1): it came due while the computer slept and ran on waking, late */ 'late' | /** RULED 25 Dec 2026 (F12): Acira was closed while this run was working */ 'closed' | /** review U12: the safety server could not be reached: it waits (pending), then missed; RULED 25 Dec 2026 (review round, finding 11): with status 'error', the run stopped before a step it could not check */ 'away' | /** review U12: the safety server refused the start */ 'refused'; /** review U12: the refusal's own plain sentence (a fixed Acira text, never page or model text) */ why?: string }

/**
 * I5-B: set on a chat row that was imported from another AI tool's local history (Claude Code, Codex). Such a chat is archived and read-only (`readOnly: true` on the
 * row): it can be viewed, searched, renamed and deleted, but never continued as a run, and its text is never sent to a model. `batchId` lets Undo remove exactly
 * what one import created. Optional on the chat row, so every older row stays valid.
 */
export interface AiHistoryImport { source: 'claude-code' | 'codex'; batchId: string; sourceId: string; importedAt: number; messages?: number; toolCalls?: number; project?: string; truncated?: boolean; partialHistory?: boolean; /** Secret-shaped values (API keys, tokens, private keys) replaced while importing. */ redacted?: number }

export interface Memory { id: string; text: string; source: 'user' | 'agent'; tainted: boolean; createdAt: number; pinned?: boolean; /** The browser profile the note was saved in (SEC-REAL-2); absent on a note saved before notes had one: visible in every profile. */ profileId?: string; /** R101 SEC-L1: the sites that stay on this computer whose pages its writer had read: a note written from them is not handed to a model that is not on this computer. */ localSites?: string[] }

export interface Skill { id: string; name: string; description: string; prompt: string; startUrl?: string; taskRules: Rule[]; posture?: Posture; createdAt: number; /** The browser profile the skill was saved in (SEC-REAL-2 round 2); absent on a skill saved before skills had one: it belongs to the default profile. */ profileId?: string }

// ===========================================================================
// Store (F) — node:sqlite in userData/acira-agent/agent.sqlite; frames on disk.
// ===========================================================================

export interface Repo<T extends { id: string }> {
  get(id: string): T | undefined
  list(filter?: Record<string, unknown>): T[]
  put(row: T): void
  delete(id: string): void
}

/** R101 S2 (R2): what checking the history's hash chain found (audit/chain.ts). `none`: no session is covered yet (the chain starts at the upgrade). */
export interface AuditChainStatus {
  state: 'ok' | 'broken' | 'none'
  /** Sessions the check covers. */
  covered: number
  /** Up to 50 sessions that failed it, and why: an event changed, removed or added, or the links themselves cut. */
  broken: Array<{ runId: string; why: 'edited' | 'removed' | 'added' | 'link' }>
  brokenCount: number
  /** R101 SEC-L2b: the seal kept outside the database found a shorter or different history than the one last written (a tail, a whole session or everything rewritten): the sessions cannot be named. */
  tail?: boolean
  /** When the first covered event was written. */
  since?: number
}

export interface Store {
  /** Generic repos by table name: providers settings chats messages runs events approvals rules rule_revisions
   *  quarantine_cases fact_rules grants paired_devices mcp_pairings mcp_leases connectors schedules schedule_runs
   *  memories skills frames. */
  repo<T extends { id: string }>(table: string): Repo<T>
  appendEvent(e: RunEvent): void
  events(runId: string): RunEvent[]
  /** R101 S2 (R2): checks the hash chain over the stored history (audit/chain.ts). Optional: a store without it (a test double) has nothing to check. */
  verifyAuditChain?(): AuditChainStatus
  saveFrame(runId: string, seq: number, jpeg: Uint8Array): string
  transaction<T>(fn: () => T): T
  /**
   * The change feed of the chat and run rows (what the chat list is made from): called right after a row of that table was written or deleted. `chatId` is the chat the row belongs to when it is known;
   * without it (a run row deleted by its own id) every chat is meant. Optional: a test double has no feed, and whoever reads it then reads everything each time. Returns the unsubscribe.
   */
  onChange?(table: 'chats' | 'runs', listener: (change: { id: string; chatId?: string }) => void): () => void
  /**
   * What the chat list needs of each run of a chat (in the order the rows were written), read without bringing the whole row (its receipt, its log) into memory: a chat with many heavy runs is read in a few
   * milliseconds instead of tens. Optional: whoever lacks it (a test double) reads the rows. Undefined when a row could not be read that way: the caller reads the rows.
   */
  runBriefs?(chatId: string): Array<{ id: string; state: RunState; startedAt: number; endedAt?: number; homeProfileId?: string; ended?: RunEnding['as'] }> | undefined
}

export interface SecretBox {
  available(): boolean
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

// ===========================================================================
// Events streamed main -> panel on IPC.event (plus AI SDK UI chunks on IPC.chunk).
// ===========================================================================

export interface RunEventBase { runId: string; chatId: string; seq: number; at: number }

/** GUARD SENT1: a payment refused because the total read on the page is over a spending limit: both numbers in the limit's currency (as the amount formatter writes them) and where the limit came from (the task: typed in the chat; a website rule; a general rule); `spent`: what this task had already paid, when the limit is the task's */
export interface OverLimit {
  total: string
  limit: string
  scope: 'task' | 'site' | 'rule'
  spent?: string
}
/**
 * SPEED3: one request of an extraction, as a record of the run (numbers and closed words only: never page text, never a value of a row). A page read in parts has one entry per request, so a slow step
 * explains itself: which part, when it began, how long it took, how many tokens went in and out, and why a part was asked a second time.
 */
export interface ExtractPartCall {
  /** the part of the page (1-based) and how many parts the page has */
  part: number
  of: number
  /** 'rows': a request for the rows of the part; 'column': the second, short request for the column(s) that were empty in every row */
  kind: 'rows' | 'column'
  /** the number of this request for this part (1 = the first, 2 = a second one) */
  attempt: number
  /** when it began (epoch ms) and how long it took (ms) */
  at: number
  ms: number
  inputTokens?: number
  outputTokens?: number
  /** rows in the answer ('rows'), or rows that got a value from it ('column') */
  rows?: number
  /** why this is a second request (a closed word) */
  why?: 'schema' | 'no_rows' | 'few_rows' | 'empty_column' | 'part_failed'
  /** the columns a short request was about (the names the task gave its columns) */
  columns?: string[]
  /** how it ended */
  result: 'ok' | 'invalid_output' | 'model' | 'rate_limited' | 'aborted'
}
export interface StepEvent {
  workerId: string
  /** R101 RA-3 (additive): a checkbox / radio / switch this step acted on, read back from the page afterwards: its state now, and whether the step changed it. The evidence line says so when the page contradicts the answer. */
  toggle?: { on: boolean; changed: boolean }
  /** EXEC2 port C/B (additive): the fixed word an act step reported for what the page did (no_change / page_changed / navigated / new_tab / dialog). */
  effect?: string
  /** EXEC5b (additive): the step stated an `expect` and the page did not show it within the wait (the evidence line says so). Opens verification debt. */
  expect?: 'not_met' | 'met'
  /** VENDOR2 (additive; the facts the verification-debt and loop-guard code reads, never model words): the call failed (its error code); the page's own prompt (a dialog) is waiting; the page state after the action could not be read; the wait condition that was met (never 'time'). */
  errorCode?: string
  /** ASK1 (additive): the gate that refused this step, a closed id (private_tab, tab_read_only, user_page, lease_origin, egress_budget, site_removed, policy_rule). Local event and audit only. */
  gate?: string
  dialogPending?: true
  pageError?: true
  waitMet?: string
  tool: string
  kind: ActionKind
  tabId?: TabId
  /** MANDATORY: which account acted. */
  profile: ProfileRef
  actionClass?: ActionClass
  verdict?: Decision | 'quarantine'
  decidedBy?: 'rule' | 'user' | 'quarantine_engine' | 'phone' | 'stop'
  /** GUARD SENT1: set on a payment refused for being over a spending limit (the step row, the details and the Audit row say the limit and the total) */
  overLimit?: OverLimit
  /** R101 LEARN: not asked because the person allowed this before on this site (runtime/learned-answers.ts): the record id, its site and when it was learned. */
  learned?: { id: string; site: string; learnedAt: number }
  ruleIds?: string[]
  /** Template-rendered summary (never raw model text). English: what stored history, exports and external agents read. */
  summary: string
  /** The same sentence as a stable id plus parameters (src/say.ts): the panel words it in the person's language; a step stored without it shows `summary`. Additive (R101 UI-9). */
  say?: import('./say').Say
  delivery: Delivery
  /** Origin of the tab the step acted on (status line). */
  origin?: string
  /** R101 UI-9 (additive; the audit log and the session backtest read these): the page's path (never its query or hash), where a navigation went (origin and path), the control acted on (role and label, bounded, page-derived) and how many fields a fill covered. No typed value is ever recorded. */
  path?: string
  dest?: string
  destPath?: string
  target?: { role: string; name: string; attrs?: ElementAttrs }
  fieldCount?: number
  /** Set when the step is part of an act.steps batch (ledger/replay group by batch.id). */
  batch?: { id: string; index: number; total: number; purpose?: string }
  frameSeq?: number
  /** REPLAY1: the picture taken just BEFORE this step acted (recording on, a step aimed at a place on a page): it carries the point and the target's box the replay draws. Absent for older recordings and steps that were not aimed at a place. */
  actFrameSeq?: number
  durationMs?: number
  /** SPEED5 PHASES (additive, numbers only): where the step's milliseconds went, by closed phase name (gate, facts, prep, site_before, labels, verdict, egress, checks, snapshot, act_frame, the tool's own t.* phases, rest): at least 5 ms each, never a word of a page or a value. Measures only; nothing reads it. */
  phases?: Record<string, number>
  /** CARD17 (additive): why a tool delivered less than asked, in a few words (provider, status, reason: for the web search "DuckDuckGo 202 human_check; Bing 200 human_check"). Never page text, never a secret; bounded. */
  diagnostic?: string
  /** WS1 (QA runs only, ACIRA_QA_RUN=1; never set in a real build): the tool arguments and the first 400 characters of the result, both scrubbed by the product's own masking, and the tool error. For the run recording. */
  qa?: { args: string; result: string; err?: { code: string; message: string } }
  /** R101 CARD21 (additive): WHY the classifier gave this step its class: the rule code and the word it matched (at most 40 characters each, masked like all trace text) and the address SHAPE (host + path pattern, every query value replaced by its length; policy/urls.ts addressShape). Set on every step the policy did not simply allow, and on every step of a QA run (ACIRA_QA_RUN=1). Never the address itself, never page text beyond the matched word. */
  why?: { code: string; word?: string; addr?: string }
  /**
   * GUARD FIX22 item 1 (additive): the content-free NUMBERS of a web search of the agent's own `search` tool, set on every search decision (allowed or refused): the distinct words of the query (`tok`), of them the person's own
   * (`own`), read by this task on a page that is not proven public and not in the request (`seen`), neither (`other`), and how the engine classed what the query carries (`carried`). Counts only: never a word.
   */
  /** VAULT1 (A, additive): how a saved-login / 2FA / card fill was verified (a fixed code; never text the model reads). Absent on every other step. */
  method?: VaultMethod
  /** CREDIT20 (additive): the content-free codes of the decisions made for a download in this run so far (the newest 12): `site` = which place decided (nav = the download navigation, cut = the file event of a cut build, note = the step's owner record, x = another place), `owner` = how the step's identity was found (tab / run / none), `why` = ok, never_noted, no_sid_at_note, expired, taken_nav, taken_file, other_run, other, `noted` = owners recorded in the run, `kind` = the event kind. Codes only. */
  dl?: Array<{ site: string; owner: 'tab' | 'run' | 'none'; why: string; noted: number; kind: string }>
  /** RISK1 (additive): why an address on a site this run had read was not a read link: a closed code, never an address or text (after_input_exact, after_input_dropped_<condition>, near_same_path, near_other, not_on_page). */
  linkWhy?: string
  searchNums?: { tok: number; own: number; seen: number; other: number; carried: 'none' | 'read_link' | 'own_words' | 'bare_home' | 'public_words' | 'composed'; /** RES22: why the tolerant search path was closed (a code), or 'ok' */ tol?: string; /** RES27: when tol is residue_pair, where the tripping pair was taken (run / near / line / cut / child / sibling, then r read / s tree): kinds only */ pairAt?: string }
  /**
   * RES18 (additive): the content-free proof codes of a page read, so a stored run says why a page was or was not shown public: the label and its reason code, the cookie-less twin's state at read time
   * (used / skipped = never asked for this read / failed), the site facts as yes / no / unknown codes, and the tolerant proof's outcome or the first condition that kept it from being tried. Codes only: never a word.
   */
  proof?: { label: string; why: string; twin: string; facts?: string; tolerant?: string; load?: string }
  /**
   * What this step moved from this computer to a site (S3 / "What leaves this computer"): the host, the bytes of text the agent typed, the bytes of
   * address it opened, and whether a saved login / card was filled (the value itself never appears anywhere). Numbers only; set when delivered.
   */
  sent?: { host: string; typedBytes: number; urlBytes: number; vault?: 'login' | 'card' }
  /** D2 (additive): the file this step saved (create_document / create_presentation / create_spreadsheet / create_pdf / export_table). The chat shows a file card with Open / Show in folder. */
  file?: StepFile
}

/** D2: what the chat needs to show a saved file. The path is inside the Acira output folder or where the person chose in the Save dialog. */
export interface StepFile {
  name: string
  path: string
  format: 'docx' | 'pptx' | 'xlsx' | 'pdf' | 'csv' | 'tsv' | 'md' | 'txt'
  bytes: number
  /** Short facts: "9 slides", "3 sheets, 42 rows", "12 pages". */
  summary?: string
  /** The folder name shown on the card ("Acira"). */
  folder?: string
}

/**
 * RULED 25 Dec 2026 (review round): how a run ended when it neither finished nor was stopped by the person (decided once, runtime/end-why.ts endingOf): a step needs the person, a limit ('plan' the credits,
 * 'cost' a spending limit, 'long' Acira's own per-task brake, 'stuck' its steps kept failing), or a step that could not be checked because the safety server was away.
 */
export interface RunEnding { as: 'needs_you' | 'limit' | 'away'; limit?: 'plan' | 'cost' | 'long' | 'stuck' }

export type RunEvent =
  | (RunEventBase & { type: 'run.state'; state: RunState; reason?: string; /** on the last state of a run only; absent = finished, failed, or stopped by the person */ ended?: RunEnding })
  | (RunEventBase & { type: 'tab.claimed'; tabId: TabId; profile: ProfileRef; workerId: string; mode: TabClaimMode })
  | (RunEventBase & { type: 'tab.released'; tabId: TabId; /** VENDOR2 (additive): the browser reported this tab closed (not merely given back): debt on it can no longer be checked */ closed?: true })
  /** FOLLOW: the tab a worker works in changed (the ONE working-tab fact: glow, pill, the panel's line and the focus rule all follow it). `from` is the tab it left. */
  | (RunEventBase & { type: 'tab.working'; tabId: TabId; workerId: string; from?: TabId })
  | (RunEventBase & { type: 'step'; step: StepEvent })
  /** SPEED3: every request of one page extraction (numbers and closed words only; the panel ignores it, the run's record keeps it). `chars` is the length of the page text that was split into parts. */
  | (RunEventBase & { type: 'extract.parts'; workerId: string; parts: ExtractPartCall[]; chars: number })
  | (RunEventBase & { type: 'card'; card: PermissionCard })
  | (RunEventBase & { type: 'approval.requested'; approval: ApprovalRequest })
  | (RunEventBase & { type: 'approval.resolved'; id: string; choice: ApprovalChoice | 'expired' | 'cancelled_by_stop' | 'stale' | 'withdrawn'; via: 'panel' | 'phone' | 'timeout' | 'stop' | 'rules' | 'tab' })
  | (RunEventBase & { type: 'quarantine.opened'; caseId: string; workerId: string; profile: ProfileRef; triggers: Trigger[]; stage: 'evidence' | 'destination' | 'rules'; leased?: boolean })
  | (RunEventBase & { type: 'quarantine.decided'; summary: QuarantineCaseSummary })
  | (RunEventBase & { type: 'grant.requested'; request: GrantRequest })
  | (RunEventBase & { type: 'grant.changed'; grant: Grant; change: 'created' | 'used' | 'revoked' | 'expired' })
  | (RunEventBase & { type: 'lease.requested'; pairingId: string; client: string; origins: string[]; allowActions: boolean; delegatesTask?: boolean; requestId?: string; suggestActions?: boolean; upgrade?: boolean; askSite?: string })
  | (RunEventBase & { type: 'takeover'; tabId: TabId; profile: ProfileRef; state: 'requested' | 'user_control' | 'handed_back'; reason: 'login' | 'two_factor' | 'captcha' | 'credential_blocked' | 'user_input_detected' | 'ambiguous' | 'other' | 'card_code'; /** HUM-3: the wall the person was asked to clear is gone ("Looks done. Hand back?"). */ ready?: boolean; /** AUTO1: the block is gone and the page is quiet: the run continues by itself at `endsAt` (ms since the epoch) unless the person says "Not yet" or touches the tab. */ auto?: { endsAt: number }; /** P1: the registrable domain the tab is really on, read by the engine from the tab. */ site?: string; /** P1: the engine's sentence about that site (on it / not a site of the task / looks like another site). */ says?: Array<import('./say').Say>; /** SHOP2: the hand-over is the model's request for help on the tab of a site that refused this task (nothing else was left to do): the site's registrable domain, for the card's one sentence and its way to finish without the site. */ refused?: string; /** SHOP3: that site's refusal is a robot check (the card says so) */ check?: true })
  | (RunEventBase & { type: 'progress'; items: Array<{ text: string; status: 'pending' | 'in_progress' | 'needs_review' | 'done' }> })
  | (RunEventBase & { type: 'worker.state'; workerId: string; label: string; profile: ProfileRef; state: RunState; /** PAR1 (additive; events of older runs lack all five): the sub-task's own short label (3 to 5 words, checked by the engine; `label` stays "Helper n") */ goal?: string; /** PAR1: the one site (host only, no scheme or path) the sub-task works on */ site?: string; /** PAR1: when the helper started (ms, the run's clock), set on every state */ startedAt?: number; /** PAR1: when it ended (ms), set only on the end state (done / stopped / error) */ endedAt?: number; /** PAR1: the first line of its result: sanitized, at most 120 characters, plain text (a helper's answer is derived from pages, so it is shown, never followed), set only on the end state */ resultLine?: string; /** UX3 a2: `true` with state 'idle': the helper has not started, it waits for its turn on its site (at most 2 helpers work on one site at once). It has no `startedAt`; the existing per-helper Stop (`stop` with the helper's id) ends it while it waits. */ waiting?: true })
  /** PAR1: a line the helper wrote between its steps ("Looking at the cart"): Acira-side sanitized, at most 240 characters, plain text, never an instruction. For the helper's own view; the lead never reads it. */
  | (RunEventBase & { type: 'worker.say'; workerId: string; text: string })
  | (RunEventBase & { type: 'budget'; steps: number; maxSteps: number; tokensIn: number; tokensOut: number; elapsedMs: number; costMicroUsd?: number; costUsd?: number; cachedInputTokens?: number; /** CACHE1: this call's numbers only (no text): when the model call began (epoch ms), how long the model took (ms), its input tokens and the part the provider's cache served */ callAt?: number; callMs?: number; callInputTokens?: number; callCachedTokens?: number; /** MODEL-MENU: the model ("kind/id") and the "Thinking" level this step ran with */ model?: string; effort?: string })
  | (RunEventBase & { type: 'receipt'; receipt: Receipt })
  | (RunEventBase & { type: 'memory.proposed'; id: string; text: string; tainted: boolean })
  | (RunEventBase & { type: 'schedule.proposed'; schedule: Schedule })
  /** 14.12 clarity (FIX 4): the person answered a schedule card (Save / Don't save), recorded in the proposing run's log so a replay after a restart knows it. */
  | (RunEventBase & { type: 'schedule.answered'; proposalId: string; saved: boolean; scheduleId?: string })
  /** 14.12 clarity (FIX 4): the person answered a "remember this?" card, recorded the same way. */
  | (RunEventBase & { type: 'memory.answered'; id: string; saved: boolean; /** the note as it was stored (scrubbed; the person may have edited it) */ text?: string })
  /** 14.12 clarity (C3): this run's prompt carried `count` of the person's saved notes (a count only: never their text). Said again only when the count grows. */
  | (RunEventBase & { type: 'memory.used'; count: number })
  | (RunEventBase & { type: 'schedule.fired' | 'schedule.missed'; scheduleId: string; /** RULED 25 Dec 2026 (R1): schedule.fired only: the person pressed Run now (absent: the clock started it) */ attended?: true; /** Q-REL: schedule.missed only: its title and why ('closed' at launch, 'busy' = no free run slot, 'no_window' = no browser window to work in). */ title?: string; reason?: 'closed' | 'busy' | 'asleep' | 'no_window' | /** review U12: Acira's safety server could not be reached for the whole wait */ 'away' | /** review U12: the safety server refused the start (signed out, plan, ...) */ 'refused' })
  | (RunEventBase & { type: 'external.session'; pairingId: string; client: string; state: 'started' | 'ended' })
  | (RunEventBase & { type: 'notice'; level: 'info' | 'warn' | 'error'; tpl: string; values?: Record<string, string | number | boolean> })
  /**
   * I3 (additive): a one-click Connect card. The task mentions an app that is not connected; the card offers to connect it (never connects by itself).
   * Shown at most once per app per chat. `action`: connect_account (Google / Microsoft sign-in), connect_catalog (a catalog connector that signs in with OAuth),
   * open_settings (needs a key, an app of your own or a connector platform: opens that Settings section).
   */
  | (RunEventBase & { type: 'integration.nudge'; appId: string; name: string; action: 'connect_account' | 'connect_catalog' | 'open_settings'; provider?: 'google' | 'microsoft'; service?: string; catalogId?: string; host?: string; section: 'connectors' | 'integrations' })

// ===========================================================================
// Panel <-> main IPC. invoke channels are 'acira-agent:<name>'; main checks sender === panel webContents.
// The renderer holds no keys and no authority.
// ===========================================================================

export const IPC_PREFIX = 'acira-agent:'

export const IPC_INVOKE = [
  'send', 'stop', 'stopAll', 'approval.answer', 'card.apply', 'card.edit', 'card.discuss', 'card.discard',
  // R101 W-RULES B: the Rules sheet of a chat: what the plan of the chat is now (plan.get) and a change to it (plan.apply); a change that tightens reaches the running task at once
  'plan.get', 'plan.apply',
  'rules.list', 'rules.upsert', 'rules.delete', 'rules.revisions', 'rules.revert', 'rules.backtest', 'rules.draftFromWords',
  // S2: effective rules for a site (posture chip) and the sensitive-site packs
  'rules.explain', 'rules.sensitive',
  // R101 LEARN: the person learned answers (Rules page "Learned" group, the chat line Undo): panel only
  'learned.list', 'learned.forget', 'learned.forgetAll', 'learned.setEnabled',
  // R101 W-GAPS-B2: the per-site answers about where page content goes (listed and revoked from the Rules sheet and Settings; panel only)
  'siteContent.list', 'siteContent.revoke',
  'providers.list', 'providers.save', 'providers.test', 'providers.remove', 'providers.detectLocal', 'providers.models', 'providers.prepare',
  // I6: the preset table for the provider picker, and the model catalogue (context, vision, tools, price) for a provider
  'providers.presets', 'providers.catalog',
  'chats.list', 'chats.get', 'chats.delete', 'chats.rename',
  // R101 UI-6 (N3): fork a chat (the whole conversation, or up to a message) into a new chat that carries no permissions
  'chats.fork', 'chats.setCare',
  // 24 Dec 2026: the person has had the failure of this chat before them, so the chat list no longer marks it (panel only)
  'chats.failureSeen',
  // HI-3: search what was said, and "Delete all history" (panel only)
  'chats.search', 'chats.deleteAll',
  'replay.get', 'replay.unlock', 'replay.lock', 'replay.protectedStatus', 'replay.protectedFrame', 'audit.export',
  // R101 UI-5: Activity (Settings > Acira > Activity): every action and decision across tasks, one entry, an export (panel only, read-only, template-only)
  'activity.list', 'activity.get', 'activity.export',
  // R101 UI-9: the Audit log (Settings > Acira > Audit log): every step of every run, session by session (panel only, read-only, template-only; audit.export also takes {scope, format})
  'audit.sessions', 'audit.steps',
  // ENTERPRISE (src/enterprise): what the organisation set, the kill switch (pause / resume), the limits and the masking choices
  'enterprise.status', 'enterprise.set', 'enterprise.pause', 'enterprise.resume',
  // R101 W-REC (founder W5): every recording of every chat in one place (Audit log > Recordings): list, usage, delete some, delete all (panel only, scoped to the asking profile)
  'recordings.list', 'recordings.usage', 'recordings.delete', 'recordings.deleteAll',
  'grants.list', 'grants.answer', 'grants.revoke',
  'quarantine.details', 'quarantine.makeRule',
  'takeover.handback', 'takeover.hold', 'takeover.start', 'tabs.list', 'tabs.activate', 'quarantine.allowOnce',
  'mcp.status', 'mcp.toggle', 'mcp.pair', 'mcp.revoke', 'mcp.connect', 'mcp.leaseAnswer',
  'connectors.list', 'connectors.add', 'connectors.remove', 'connectors.toggle', 'connectors.directory', 'connectors.directory.entry', 'connectors.directory.add', 'connectors.directory.settings',
  'schedules.list', 'schedules.upsert', 'schedules.delete', 'schedules.answer',
  'skills.list', 'skills.save', 'skills.delete', 'skills.run',
  'memory.list', 'memory.answer', 'memory.delete', 'memory.update',
  'vault.meta', 'vault.totp', 'vault.bitwarden', 'vault.bridges', 'vault.item', 'import.sources', 'import.run', 'import.csv', 'import.hub',
  'phone.status', 'phone.pair', 'phone.revoke',
  'settings.get', 'settings.set', 'safety.report', 'elements.pick',
  'account.state', 'account.signIn', 'account.cancelSignIn', 'account.signOut', 'account.refresh', 'account.upgrade', 'account.portal',
  // I1: "Use your subscription" (sign in with ChatGPT / Claude / Copilot / Google ... instead of an API key)
  'subscriptions.list', 'subscriptions.signIn', 'subscriptions.paste', 'subscriptions.cancel', 'subscriptions.signOut', 'subscriptions.details',
  // I3: Settings > Integrations (connector platforms, Google / Microsoft accounts, remote channels, registry browse)
  'integrations.list', 'integrations.platform', 'integrations.account', 'integrations.channel', 'integrations.registry', 'integrations.share',
  // I4: "Use your coding agent" (Claude Code / Codex CLI / Gemini CLI hosted over the Agent Client Protocol): detection, engine choice, one-click connector set-up
  'acp.status', 'acp.select', 'acp.setup',
  // R101 D4: "Found on this computer" (local servers, coding agents, key variable names) and "use this key" (panel only)
  'providers.detectAll', 'providers.useEnvKey',
  // USAGE: plan and quota usage of each connection, as the provider reports it
  'usage.get',
  // CARD1: is the safety server away right now? (state only: the start-refusal card of the panel reads it)
  'guard.link',
] as const

export type IpcInvokeName = (typeof IPC_INVOKE)[number]

export const IPC_PUSH = { chunk: 'acira-agent:chunk', event: 'acira-agent:event' } as const

/** The sentences the core writes about what happened (src/say.ts): an id and parameters, rendered by the panel in the person's language. */
export type { Say, SayValue } from './say'
