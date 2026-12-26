'use strict';
// Test and QA hooks (environment variables and debugging switches) are for development checkouts, the QA twin ("Acira Browser QA",
// never published) and runs on an isolated test profile (ACIRA_BROWSER_TEST_DATA, a folder that is not the person's own profile).
// A real, packaged Acira started on the person's own profile drops the ones that weaken it, first thing in main.cjs, so nothing in the
// environment or on a command line can load the interface from another server, point updates at another feed, pretend to be an older
// version, run with no window on screen, or open a debugging port into the person's browser. Chrome does the same since 136: its
// remote debugging switches only work on a profile folder that is not the default one.
// Kept everywhere because they only move what is timed or logged: ACIRA_STARTUP_TRACE / _PROFILE / _REQUIRES (timing files where asked) and the
// console-only debug logs (ACIRA_PERF, ACIRA_EDGE_TRACE, ACIRA_QA_VIEW_LOG ...): KEPT_ENV below. ACIRA_BROWSER_TEST_DATA and _DOWNLOAD_DIR stay only
// on a test profile (TEST_PROFILE_ENV), which on a packaged Mac build also gets the mock keychain. The table of every hook is in docs/launch/TEST_HOOKS.md.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const HOOK_ENV = Object.freeze([
  'ACIRA_AGENT_GLOW', // 'off': no agent glow window (agent/agent-main.cjs; a rig measures without it): test mode only, a real build always shows the working light
  'ACIRA_AGENT_PILL', // 'page': Acira's pill drawn in the page as before the glow window (agent/browser-host.cjs): test mode only, a real build keeps it out of captures
  'ACIRA_AGENT_INPUT_GUARD', // 'off': the page is not held while the agent drives it (agent/agent-main.cjs, glow-window.cjs): test mode only, a real build always guards
  'ACIRA_PAGE_TIMING', // JSON {seenMs, afterReadMs}: the settle times of the page-timing check (agent/browser-host.cjs; read only when ACIRA_AGENT_TEST=1): test mode only
  'ACIRA_OVERLAY_REST_MS', // how long the window must be hidden, minimised or out of the keyboard's focus before the popup layer's renderer rests (desktop/main.cjs overlay lifecycle; a rig sets seconds instead of the 10 minutes): test mode only
  'ACIRA_JOBS_IN_WORKER', // 1 = the list jobs (engine build, threat-list parses) on a worker thread of main, not in a utility process (desktop/browser-services/job-process.cjs; a rig forces the old path): test mode only
  'ACIRA_QA_PAGER', // 1 = the interface takes the workspace-swipe video rig's frame-by-frame steps (--acira-qa-pager; src/components/sidebar/AciraSidebar.tsx, qa/b1411-swipe-follow): test profile only
  'ACIRA_TEST_WEB_SWIPE', // a scripted run on a Mac drives the Windows / Linux two-finger swipe too (desktop/main.cjs webSwipe; the preloads hear --acira-web-swipe): test profile only
  'ACIRA_PAGE_LEAD_FRAMES', // the page's wait when a sidebar column opens, in display frames (desktop/page-motion.cjs; a rig sets 0 to measure without it): test mode only
  'ACIRA_PAGE_STEP_FRAMES', // how many display frames after its curve an edge that gives room takes each whole point (desktop/page-motion.cjs D97; a rig sets 0 for the before): test mode only
  'ACIRA_PAGE_LAND_FRAMES', // how many display frames after its curve's end that edge takes its place (desktop/page-motion.cjs D97; a rig sets 0 for the before): test mode only
  'ACIRA_PAGE_REFRESH_LOCK', // 0 = a growing page's steps on main's timer as before, not on the display's refresh (desktop/page-motion.cjs D112; a rig sets it for the before): test mode only
  'ACIRA_DIALOG_CARD', // Beta 14 AK: the old card view for a question (the interface's own dialog is the default; this is the fallback)
  'ACIRA_DEV', // the interface from the dev server at http://127.0.0.1:5194, which the browser bridge then trusts
  'ACIRA_PREVIEW_RECORD', // preview build records and process metadata written into the profile
  'ACIRA_UPDATE_TEST', 'ACIRA_UPDATE_FEED', 'ACIRA_UPDATE_FEED_FALLBACK', 'ACIRA_UPDATE_STUB', 'ACIRA_UPDATE_STUB_VERSION', 'ACIRA_UPDATE_STUB_NOTES', // another update feed, a stand-in updater
  'ACIRA_UPDATE_TEST_VERSION', 'ACIRA_UPDATE_TEST_ARCH', 'ACIRA_UPDATE_TEST_PLATFORM', // a pretend version (an older one would be offered a downgrade), arch or platform
  'ACIRA_UPDATE_TEST_FRESH_MS', // how long a feed answer counts as fresh (test mode only), so a rig can rehearse the Windows quit check at once
  'ACIRA_UPDATE_TEST_PRIMARY_WITHIN_MS', 'ACIRA_UPDATE_TEST_FALLBACK_WITHIN_MS', // how long each feed address is given before the next is asked (test mode only), so a rig need not wait 15 s for a silent one
  'ACIRA_SPELLCHECK_DICTIONARY_URL', // spelling dictionaries from another server
  'ACIRA_SAFE_BROWSING_KEY', // a Safe Browsing key that replaces the one saved in Settings
  'ACIRA_KEEP_ELECTRON_UA', // Electron's own user agent, which names Acira's engine to every site
  'ACIRA_BROWSER_TEST_HIDDEN', 'ACIRA_TEST_APP_DIALOG', 'ACIRA_TEST_SHARE_PICKER', // no window on screen; dialogs answered without the person
  'ACIRA_QA_RUN', 'ACIRA_QA_LIVE_GOOGLE', // QA host rules
  'ACIRA_GUARD_ENDPOINT', 'ACIRA_GUARD_ROOTS', 'ACIRA_GUARD_MODE', 'ACIRA_GUARD_CALL_TIMEOUT_MS', 'ACIRA_GUARD_TEST_SESSION_FILE', // the agent's safety server: another address, other pinned roots, another mode, a shorter call wait, a test session (packages/agent-core/src/guard/build-config.ts reads them in a development build only; scripts/check-agent-release-bundle.mjs GUARD_DEV_ENV): a real build never honours them
  'ACIRA_TEST_ACP_FAKE', // a fake coding agent for ONE agent id in a QA run (agent/agent-main.cjs): it replaces the person's CLI, so a real build must never read it
  'ACIRA_SITE_COLOR_PROBE', 'ACIRA_SITE_COLOR_PROBE_LOG', // the site-colour research probe (desktop/site-color-probe.cjs): reads page pixels and colours for a research log; a test profile only
  'ACIRA_SIMULATE_SYSTEM_THEME', // a pretend Linux desktop theme ({"dark":true,"accent":"#9141ac"}) for pictures and tests of Match my system theme
  // These already need a test profile where they are read; dropped too, so a later change that forgets that check stays safe.
  'ACIRA_TEST_QUIET_NETWORK', 'ACIRA_TEST_TOR_SIMULATE_BLOCK', 'ACIRA_TEST_PASSKEY_STUB', 'ACIRA_TEST_DATABASE_CHOICE', 'ACIRA_TEST_SERVICES_DELAY_MS', 'ACIRA_TEST_SHOW_LAST_RESORT_MS' /* the window's last-resort show (show-fallback.cjs): shorter than 45 s, test profile only */,
  'ACIRA_TEST_LIVE_PRS', 'ACIRA_TEST_LIVE_PRS_TRACE', 'ACIRA_TEST_PRIVATE_PREPARE', 'ACIRA_PASSWORDS_TEST_GATE', 'ACIRA_PASSWORDS_TEST_FILES', 'ACIRA_MASKS_TEST_ORIGINS', 'ACIRA_METRICS_ENDPOINT', 'ACIRA_SITE_REPORT_ENDPOINT', 'ACIRA_TRANSFER_ENDPOINT',
  'ACIRA_FEEDBACK_REPORT_ENDPOINT', 'ACIRA_FEEDBACK_CONTRIBUTOR_ENDPOINT', 'ACIRA_FEEDBACK_DELETE_ENDPOINT', 'ACIRA_ACCOUNT_ENDPOINT', 'ACIRA_SYNC_ENDPOINT' /* the address list (browser-services/endpoints.cjs): the other services' test addresses; a test profile never fetches the list */, 'ACIRA_FEEDBACK_DISCORD_INVITE', // Beta 14 feedback: where reports go and the Discord invitation; read only on a test profile (feedback-client.cjs endpoints()), dropped in real builds
  'ACIRA_THEME_PACKS_ENDPOINT', /* 14.9: the theme packs' test address (theme-packs.cjs; read only on a test profile, this machine or https) */ 'ACIRA_THEME_PACKS_ASK_MS', /* 14.9: a rig asks for the remote pack index sooner than Themes' 5 minutes (main.cjs theme-packs.refresh; read only on a test profile) */ 'ACIRA_INSIDER_ENDPOINT', 'ACIRA_INSIDER_FEED', 'ACIRA_INSIDER_PUBLIC_KEY', 'ACIRA_INSIDER_AUTO_ENROLL', 'ACIRA_INSIDER_INVITES_OPEN', // Beta 14 Insider programme: the functions' address, the Insider feed and the test public key(s); read only on a test profile (insider-config.cjs), dropped in real builds
  'ACIRA_ACCOUNT_ENABLED', 'ACIRA_ACCOUNT_URL', 'ACIRA_ACCOUNT_KEY', 'ACIRA_ACCOUNT_SIGNUP_URL', 'ACIRA_ACCOUNT_PROVIDERS', 'ACIRA_ACCOUNT_PUBLIC', 'ACIRA_ACCOUNT_COMPUTERS', 'ACIRA_ACCOUNT_SECURITY' /* round 4: Your computers and two-step / recovery key; off unless a test profile says 1 (account-config.cjs) */, // Launch plan accounts: the test profile's on switch (the shipped one is false), the service's address, its public key and the account-signup function; read only on a test profile (account-config.cjs), dropped in real builds
  'ACIRA_SYNC_PASSWORDS', 'ACIRA_SYNC_HISTORY', 'ACIRA_SYNC_SIGNINS', 'ACIRA_SYNC_IDENTITY', // Round 4 sync: 1 turns that kind on for a test profile (desktop/sync/sync-config.cjs kindEnabled); the shipped switches are off; read only on a test profile, dropped in real builds
  'ACIRA_SYNC_FAVORITES', // Round 4 (S2): 1 turns the Favorites sync section on for a test profile (desktop/sync/sync-config.cjs favoritesSyncEnabled); shipped on (a real build follows the constant in sync-config.cjs); dropped in real builds
  'ACIRA_SYNC_CUSTOMIZE', // Round 4 (S2): 1 turns the Customize layouts sync section on for a test profile (customizeSyncEnabled); shipped on (a real build follows the constant in sync-config.cjs); dropped in real builds
  'ACIRA_SYNC_TABS', // Round 4 (S2): 1 turns the tabs-on-other-computers section on for a test profile (tabsSyncEnabled); shipped on (a real build follows the constant in sync-config.cjs); dropped in real builds
  'ACIRA_SYNC_ENABLED', // Launch plan sync: 1 turns sync on for a test profile (desktop/sync/sync-config.cjs syncEnabled); the shipped switch is off; read only on a test profile, dropped in real builds
  'ACIRA_RETURNING_MARK_FILE', // Beta 14 B9: a file that stands in for the "installed here before" registry value / preferences value in a test profile (install-mark.cjs createReturningMark); a test profile never touches the real registry or preferences; dropped in real builds
  'ACIRA_RANK_EMBLEM', // Beta 14 rank emblems (a proposal): the drawing a test profile shows instead of the dots (feedback-service.cjs emblem()); dropped in real builds
  'ACIRA_FRESH_WELCOME', // Beta 14 fresh-install welcome: lets a test profile be treated as a first run (main.cjs, beside markWelcomeOwed); read only together with ACIRA_BROWSER_TEST_DATA; dropped in real builds, where a first run is fresh by itself
  
  'ACIRA_SITE_ALLOWLIST_ENDPOINT', 'ACIRA_SITE_ALLOWLIST_FILE', 'ACIRA_EXT_NOTIFICATIONS_NATIVE', 'ACIRA_WINDOWS_BUILD',
  'ACIRA_BOOKMARK_TRACE', // logs each extension bookmark-store change (extension-bookmark-buffer.cjs), for rigs only
  'ACIRA_QA_CAPTURE_STAY_HIDDEN', // 1 = the agent's capture of a tab that is not shown keeps it hidden (capturePage {stayHidden: true}; desktop/main.cjs agentCapture), for the Windows laptop's visibilitychange count (problem 10): test profile only
  'ACIRA_QA_FAST_SWITCH', // keeps an in-memory audit of every fast tab switch (fast-switch.cjs): what main presented against what the interface then sent; rigs only
  'ACIRA_POPUP_HOST', // 'window' | 'parent': an extension's toolbar popup as a window of its own or as a view inside the browser window (extension-popup-host.cjs), for rigs on a Mac; read only on a test profile
  'ACIRA_TEST_PASSWORD_STORE', // basic_text | unknown: the run sees Linux with no keyring, so website-session restore is off (session-cookie-restore.cjs storageForRun); read only on a test profile
  'ACIRA_APPICON_URL', 'ACIRA_APPICON_FIRST_MS', 'ACIRA_APPICON_RUNNING_VERSION', // the app icon that changes without a new installer (desktop/app-icon-host.cjs): another address for the daily file (plain http on 127.0.0.1 only), a quick first look, and a pretended running version (for minVersion); each is read only on a test profile and dropped in a real build
  'ACIRA_BILLBOARD_URL', 'ACIRA_BILLBOARD_TEST_KEY', 'ACIRA_BILLBOARD_EVERY_MS', // the billboard (browser-services/billboard.cjs): another address for the signed announcements file, an extra public key that would make a file signed by someone else count, a quick fetch rhythm; each is read only on a test profile and dropped in a real build, so neither an address nor a key can be overridden there
  'ACIRA_UNSEEN_GATE_DEBUG', // logs each step of the unseen-page gate (desktop/unseen-media-gate.cjs: held, released, seen) to the console, for rigs only; dropped in a real build on the person's own profile
  'ACIRA_LOAD_AHEAD_DEBUG', // logs each load-ahead step ("When Acira starts, load ahead", desktop/load-ahead.cjs) to the console, for rigs only; dropped in a real build on the person's own profile
  'ACIRA_POINTER_SOURCE', // 'events' | 'screen': where the edge reveal reads the pointer, the window's own pointer events (what Wayland needs) or screen.getCursorScreenPoint() (desktop/pointer-point.cjs); lets a Mac run the Wayland path in the real app; read only on a test profile
  // The agent (desktop/agent/*, stream F): development and test switches of the v2 agent stack. Every one is dropped in a real build.
  'ACIRA_AGENT_STACK', // 'legacy' picks the frozen Python-backed panel instead of the v2 agent in a development checkout; a real build is always v2
  'ACIRA_AGENT_TEST', // '1': globalThis.__aciraAgentTest = {invoke, events, host, store, ...} in the main process, and the agent starts at once (QA harness)
  'ACIRA_DOCUMENTS_DIR', // a folder for the Word / Excel / PowerPoint / PDF files the agent writes (agent/documents.cjs): tests use it; a real build writes to Downloads\Acira, so the environment cannot redirect where the agent writes files
  'ACIRA_AGENT_TRIAL', // 'off': the quarantine trial host is not created (agent-main.cjs): a real build must never let the environment switch the trial off, so it is dropped
  'ACIRA_AGENT_MOCK_MODEL', // path of a scripted model (packages/agent-core/src/providers/mock-model.ts): no network, no key
  'ACIRA_AGENT_CORE_FILE', // another agent-core bundle to load (development only: ignored when packaged)
  'ACIRA_AGENT_PANEL_ROOT', // another folder to serve the panel from (development only: ignored when packaged)
  'ACIRA_AGENT_DEVTOOLS', // '1': open DevTools for the agent panel
  'ACIRA_AGENT_ENV_KEYS', // '1': when no provider is saved, use a model key from the environment (never stored, never shown)
  'ACIRA_AGENT_LOG_FILE', // a file the agent shell also appends its log lines to (the dev launcher sets it); never secrets
  'ACIRA_AGENT_TRACE', // '1': log every panel IPC channel name
  // Enterprise / QA switches of the agent core (read inside agent-core.cjs; the core also ignores each of them without ACIRA_AGENT_TEST or a test profile, and a real build drops them here as well):
  'ACIRA_MANAGED_POLICY_DIR', // TEST ONLY: a test profile's own folder that replaces the machine-wide place of managed-policy.json (agent/managed-policy.cjs; ignored without ACIRA_BROWSER_TEST_DATA): a person must never be able to redirect the administrator's policy
  'ACIRA_QA_TRIPWIRE_TEXT', // TEST ONLY: '1' prints the sentences of the tripwire rules that fired into the console log (core runtime/dispatcher.ts); a real log carries rule ids only
  'ACIRA_MASK_MOCK', 'ACIRA_CONTENT_GATE_MOCK', // TEST ONLY: 'cloud' makes the scripted model count as a cloud model so the masking door and the content gate are exercised end to end (core providers/factory.ts; only ever stricter)
  'ACIRA_ASK_RECORD', // TEST ONLY: a file the decision record (shapes, reason codes, never values) is appended to (core runtime/ask-gate.ts)
  'ACIRA_AUDIT_MAX_FILE_BYTES', // TEST ONLY: a smaller size at which the audit export starts a new file (core enterprise/index.ts; ignored without ACIRA_BROWSER_TEST_DATA)
  'ACIRA_TEST_VISION', // TEST ONLY: '1' lets a test profile's scripted model count as seeing pictures (core providers/models.ts; ignored without ACIRA_BROWSER_TEST_DATA)
  'ACIRA_SHOW_OURS_ONLY', // '1': shows the items hidden for the first release (core ours-only.ts; tests of the dormant engine)
  'ACIRA_TEST_ENTITLEMENTS', // TEST ONLY: 'pro' counts as the Pro plan for the real-browser QA (agent core compose.ts); never read in a packaged build
  'ACIRA_TEST_PAYMENT_HOSTS', // TEST ONLY: a comma list of host names the payment-frame check treats as vetted processors (agent core policy/payment-frames.ts)
  'ACIRA_MAIL_FIXTURE_BASE', 'ACIRA_MAIL_WAIT_MS', // TEST ONLY: the fixture webmail's address for the sign-in-code reader (agent/mail-reader-gmail.cjs fixtureBaseFrom, honoured only on a disposable test profile for an http *.test / localhost host) and a short wait for its mail (agent/agent-main.cjs); a real build never reads either
  'ACIRA_TEST_PUBLIC_HOSTS', // TEST ONLY: host-name suffixes (the fixture world's -fx.test) whose 127.0.0.1 answer the agent's private-network check treats as public (agent/browser-host.cjs testPublicSuffixes); read only with ACIRA_QA_RUN / ACIRA_AGENT_TEST
  // Acira Cloud (agent/cloud-auth.cjs, phone-relay.cjs, vault-fill.cjs): where the account, billing, included-AI and phone-relay calls go. A real build takes these from the
  // release's own desktop/agent/cloud-config.json, never from the environment, so nothing in the environment can point a person's session at another server.
  'ACIRA_QUARANTINE_TRIAL', // 'off': the agent's quarantine trial was switched off (agent core): a real build must never let the environment switch it off
  'ACIRA_QA_TWIN_DEBUG', // '1': prints text of the page the agent reads to the console (agent core)
  'ACIRA_FIELD_FACTS', 'ACIRA_PAGE_GEOMETRY', 'ACIRA_WINDOWED_SNAPSHOT', // changes what the agent reads from a page (agent core observer; '0' leaves a check out)
  'ACIRA_APPROVAL_EXPIRY_MS', 'ACIRA_WAIT_EXPIRY_MS', // TEST ONLY: how long an approval or a wait lasts (agent core; also ignored without ACIRA_AGENT_TEST)
  'ACIRA_USAGE_TEST_FRACTION', 'ACIRA_USAGE_TEST_VIEWS', // TEST ONLY: made-up usage figures (agent core; also ignored without ACIRA_AGENT_TEST)
  'ACIRA_TEST_SUBSCRIPTION_ENDPOINTS', 'ACIRA_TEST_SUBSCRIPTION_PORTS', 'ACIRA_TEST_SUBSCRIPTION_WIRELOG', // TEST ONLY: sends subscription sign-ins and calls to local stand-in servers and logs the shape of the requests (agent core; also ignored outside an unpackaged test profile)
  'ACIRA_EXTRACT_PARALLEL', // how many pages the agent reads at once in a list extraction (agent core)
  'ACIRA_EXTRACT_REQUESTS', // how many requests the agent's list extraction keeps in flight at once, 1 to 8 (agent core, runtime/extract-tools.ts; default 3): dropped like ACIRA_EXTRACT_PARALLEL
  'ACIRA_EXTRACT_LANES', // how many page loads of one site the agent's read-only walk runs at once, 1 to 3 (agent core, runtime/extract-tools.ts; default 1, the lanes are opt-in): dropped like ACIRA_EXTRACT_PARALLEL
  'ACIRA_SAFETY_REPORT', // another safety report file for the agent (agent core)
  'ACIRA_MCP_REGISTRY_URL', // TEST ONLY: another connector directory (agent core; also ignored outside a test profile inside a .scratch folder)
  'ACIRA_ACP_BUNDLED_DIR', // another folder of the coding-agent adapters Acira runs (agent core): the environment must not choose what code runs
  'ACIRA_ACP_ENTRY', 'ACIRA_MCP_TOKEN', // set by Acira itself for a coding agent's own process (agent core); never taken from the environment Acira was started with
  'ACIRA_GOOGLE_CLIENT_ID', 'ACIRA_GOOGLE_CLIENT_SECRET', 'ACIRA_MICROSOFT_CLIENT_ID', 'ACIRA_MICROSOFT_TENANT', // another sign-in application for the agent's Google and Microsoft connectors (agent core): a real build takes its own configuration
  'ACIRA_SEARCH_PROVIDER', 'ACIRA_SEARCH_API_KEY', // a search service and key that replace the ones saved in Settings (agent core)
  'ACIRA_CAPTCHA_PROVIDER', 'ACIRA_CAPTCHA_SITE_KEY', 'ACIRA_CAPTCHA_PAGE_URL', // the optional sign-in CAPTCHA, its page address included (agent/cloud-auth.cjs): a real build takes these from desktop/agent/cloud-config.json
  'ACIRA_LEGAL_TERMS_URL', 'ACIRA_LEGAL_PRIVACY_URL', 'ACIRA_LEGAL_REFUND_URL', 'ACIRA_SUPPORT_EMAIL', 'ACIRA_SUPPORT_URL', // the legal and support links a development run may take from .env.local (agent/cloud-auth.cjs)
  'ACIRA_CLOUD_URL', // the Acira Cloud project URL
  'ACIRA_CLOUD_ANON_KEY', // its public (anon) key
  'ACIRA_CLOUD_FUNCTIONS_URL', // another address for its edge functions
  'ACIRA_AUTH_PROVIDERS', // which sign-in providers the panel offers
  'ACIRA_PHONE_PAGE_URL', // where the phone approval page is served from (the phone relay)
  'ACIRA_PASSWORDS_TEST_SEED', // TEST ONLY: a JSON file of fixture logins and cards put into the vault (passwords/test-seed.cjs); works only unpackaged, with ACIRA_PASSWORDS_TEST_GATE=allow and a test profile inside a .scratch folder
  'ACIRA_VAULT_LIST_PROMPT', // '1': ask Windows Hello before listing saved logins for a fill (a stricter test setting)
  'ACIRA_SEAMLESS_GLASS', // '0': Beta 14.1: the glass float (the Seamless sidebar and top bar over the LIVE page, src/ui/chromeEdge.ts, data-seamless-glass-preview) is the default; '0' brings the 14.0 picture float back for a whole test run. Dropped in real builds
  'ACIRA_EASY_FILES_SCREENSHOTS', 'ACIRA_EASY_FILES_CLIPBOARD', 'ACIRA_EASY_FILES_DIALOG_OK', 'ACIRA_EASY_FILES_LOG', // Easy Files (desktop/easy-files.cjs): the folder it lists instead of the system Screenshots folder, the picture it offers instead of the real clipboard, the rig's own stand-in for the system file window, a debug log; for rigs on a test profile only, dropped in real builds
]);
// The other ACIRA_ names the shipped code reads, and why a real build keeps them (tests/test-hooks-packaged.test.cjs makes every new one
// pick a list).
const KEPT_ENV = Object.freeze({
  ACIRA_SUBSCRIPTIONS: "'0' turns the agent's subscription sign-ins off (agent core): it only removes a feature, never adds authority",
  ACIRA_SUB: "the stem of ACIRA_SUB_<NAME>: '0' or 'false' turns that one subscription sign-in off (agent core): it only removes a feature",
  ACIRA_NO_TOUCHPAD_SWIPE: 'turns the Windows / Linux two-finger swipe off whatever the setting says (a person\'s own off switch)',
  ACIRA_TOUCHPAD_LOG: 'writes a local recording of the swipe\'s scroll numbers (no page data) for a person whose swipe misbehaves; desktop/touchpad-log.cjs',
  ACIRA_BROWSER_TEST_DATA: 'moves the profile to a test folder; dropped (TEST_PROFILE_ENV) when the folder is the person\'s own profile, inside it or a link to it',
  ACIRA_BROWSER_TEST_DOWNLOAD_DIR: 'moves downloads into a folder inside the test profile; dropped with ACIRA_BROWSER_TEST_DATA',
  ACIRA_VAULT_BRIDGES: "'0' turns the password-manager bridges (Bitwarden, 1Password, ...) off (vault-fill.cjs): it only removes a feature, never adds authority",
  ACIRA_MCP_CLIENT: 'read only by agent/acira-mcp-bridge.cjs, the stdio program an external agent starts (not by the browser): the client name the bridge announces when it pairs',
  ACIRA_MCP_DISCOVERY: 'read only by agent/acira-mcp-bridge.cjs: which discovery file the bridge reads to find the running browser; the browser itself never reads it',
  ACIRA_QUICK_ASK: "'off' removes the Ask Acira global shortcut; 'on' only matters on a test profile (agent/quick-ask.cjs, panel.cjs): it claims no authority and weakens nothing",
  ACIRA_STARTUP_TRACE: 'writes start-up timing marks to the file the launcher names',
  ACIRA_STARTUP_PROFILE: 'writes an in-process start-up CPU profile to the file the launcher names (no debugging port)',
  ACIRA_STARTUP_REQUIRES: 'writes module load times to the file the launcher names',
  ACIRA_PERF: 'keeps background throttling on for timing runs on a test profile',
  ACIRA_BLOCK_PROBE: 'a measuring switch of content blocking (cosmetic or requests), read only on a test profile; with none it is empty and nothing changes',
  ACIRA_DISSOLVE: 'chooses the page dissolve style (looks only)',
  ACIRA_MATERIAL: 'turns the window material off (looks only)',
  ACIRA_NO_SPLASH: 'skips the start-up splash (looks only)',
  ACIRA_QA_NO_NTP_STILL: 'skips the new tab still picture (looks only)',
  ACIRA_MEMORY_SAVER_IDLE_MS: 'tab sleep timing',
  ACIRA_MEMORY_SAVER_FREEZE_MS: 'tab sleep timing',
  ACIRA_MEMORY_SAVER_TICK_MS: 'tab sleep timing',
  ACIRA_MEMORY_SAVER_THAW_EVERY_MS: 'tab sleep timing',
  ACIRA_MEMORY_SAVER_THAW_FOR_MS: 'tab sleep timing',
  ACIRA_MEMORY_SAVER_BUSY_SPAN_MS: 'tab sleep timing',
  ACIRA_RATING_QUIET_MS: 'rating prompt timing, read only on a test profile',
  ACIRA_MEMORY_SAVER_DEBUG: 'console log only',
  ACIRA_PM_LOG: 'console log only',
  ACIRA_EDGE_TRACE: 'console log only',
  ACIRA_EDGE_RASTER: 'chooses how the reveal\'s layers are rastered ahead (will, sliver, both, off; looks only)',
  ACIRA_EDGE_WARM: 'chooses the first-transition warm-up (src/ui/edgeWarm.ts: real (the default), layers, root, blur, off); invisible either way, so a looks-only switch',
  ACIRA_CAPTURE_DEBUG: 'console log only',
  ACIRA_STORE_BAR_DEBUG: 'console log only',
  ACIRA_NO_FAST_SWITCH: 'turns the fast tab switch (fast-switch.cjs) off, a rig\'s "before"; the switch then waits for the interface as it did, never ends differently',
  ACIRA_QA_VIEW_LOG: 'console log only',
  ACIRA_QA_DISSOLVE_TRACE: 'console log only',
});
// 14.9 (release hardening, the guard team's report of 10 Dec): what a build with the REAL identity (the one that ships) keeps on an isolated test
// profile. A test profile is any folder that is not the person's own, so a person or a program could live in one with the released program and
// switch the agent's checks, an entitlement, an extra trusted key or the update feed (which installs into the program the person's own profile runs)
// with the environment. The released program keeps only what Acira's own release gates give it, besides the profile and downloads folders
// (TEST_PROFILE_ENV) and Chromium's switches below:
//   scripts/build-windows.mjs -> qa/release-fresh-profile.mjs, release-browser-journeys, release-profile-settings, release-profile-cleanup,
//   release-private-close, release-package-launch, release-packaged-filtering, release-external-url, accounts-private-worker(-source);
//   qa/release-gate.mjs -> qa/d-harness.mjs startApp, coord-fresh-start, release-identity; qa/release-alive.ps1; qa/coord-packaged.ps1.
// Each of the three only hides the run, keeps QA runs off Google and YouTube, or writes a record into the test profile. The QA twin and a test
// copy (build-identity.cjs: never published, a data folder of their own, the mock keychain) and a development checkout keep every hook, as before;
// rigs that need another hook on a packaged build use one of those (qa/agent-ui-shell/make-try.mjs makes a test copy). docs/launch/TEST_HOOKS.md.
const RELEASE_GATE_ENV = Object.freeze(['ACIRA_BROWSER_TEST_HIDDEN', 'ACIRA_QA_RUN', 'ACIRA_PREVIEW_RECORD']);
// Chromium's DevTools server switches. Removed before 'ready', so the server never starts. (Node's --inspect is an Electron fuse,
// packaging/fuses.cjs.) This is Chromium's own rule (chrome/browser/devtools/remote_debugging_server.cc, since Chrome 136): the port and the pipe
// are refused on the default profile folder, and a folder Chromium cannot tell counts as the default one. Here: refused unless the run is on an
// isolated test profile (isolatedTestProfile), which is how the release rigs drive the packaged app.
const DEBUG_SWITCHES = Object.freeze(['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-debugging-io-pipes', 'remote-allow-origins']);
// Chromium's switches that accept a certificate it would refuse (any certificate, or one whose key is on the list). The release gates use the list
// for their local test server on a test profile; on the person's own profile they would silently let a wrong certificate through on every site.
// Chromium honours the list only with a profile folder named on the command line (services/network/ignore_errors_cert_verifier.cc).
const CERT_SWITCHES = Object.freeze(['ignore-certificate-errors', 'ignore-certificate-errors-spki-list']);
const caseless = platform => platform === 'win32' || platform === 'darwin';
const sameName = (a, b, platform) => caseless(platform) ? a.toLowerCase() === b.toLowerCase() : a === b;
// "." and ".." in a test profile path are refused: path.resolve folds them away as text, while the system follows a link first (link/.. is the link
// target's parent), so the folder judged and the folder used could differ.
const dotted = folder => folder.split(/[\\/]+/).some(part => part === '.' || part === '..');
// A folder's identity: device and inode (volume and file ID on Windows). It sees through what path text does not: links, APFS firmlinks
// (/System/Volumes/Data/Users/...) and Windows \\localhost\C$ paths.
function folderId(folder) { try { const stat = fs.statSync(folder, { bigint: true }); return stat.isDirectory() ? stat.dev + ':' + stat.ino : null; } catch { return null; } }
// The folder as the system will use it: the deepest folder that exists resolved (links, /tmp to /private/tmp, Windows short names and \\?\
// prefixes) and the rest of the path put back.
function physical(folder) {
  const rest = [];let resolved = path.resolve(folder);
  for (let current = resolved; ;) {
    try { resolved = path.join(fs.realpathSync.native(current), ...rest); break; } catch { /* not there yet: try its parent */ }
    const parent = path.dirname(current); if (parent === current) break;
    rest.unshift(path.basename(current)); current = parent;
  }
  return resolved;
}
const comparable = (folder, platform) => { const resolved = physical(folder); return caseless(platform) ? resolved.toLowerCase() : resolved; };
/** True when `folder` is `profile` or a folder inside it: by resolved path, and by the identity of `folder` and of each folder above it (the profile
 *  itself, or the folder that holds it followed by the profile's name, for a profile that does not exist yet). */
function sameOrInside(folder, profile, platform = process.platform) {
  const a = comparable(folder, platform), b = comparable(profile, platform);
  if (a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep)) return true;
  const own = folderId(profile), holder = folderId(path.dirname(profile)), name = path.basename(profile), below = [];
  for (let current = path.resolve(folder); ;) {
    const id = folderId(current);
    if (id && (id === own || id === holder && below.length > 0 && sameName(below[0], name, platform))) return true;
    const parent = path.dirname(current); if (parent === current) return false;
    below.unshift(path.basename(current)); current = parent;
  }
}
/** An isolated test profile: ACIRA_BROWSER_TEST_DATA set to an absolute folder, with no "." or "..", that is not the person's own profile (or inside it). */
function isolatedTestProfile(env, realProfile, platform = process.platform) {
  const folder = env.ACIRA_BROWSER_TEST_DATA;
  return typeof folder === 'string' && path.isAbsolute(folder) && !dotted(folder) && [].concat(realProfile).every(profile => !sameOrInside(folder, profile, platform));
}
/** Where the person's own profile is. On a Mac, appData follows CFFIXED_USER_HOME, which anything that starts Acira can set; the account's home
 *  from the user database cannot be moved that way, so the profile there counts as the person's own as well. */
function ownProfiles({ app, identity, platform, homedir }) {
  const list = [path.join(app.getPath('appData'), identity.dataFolder)];
  if (platform === 'darwin') { try { const home = homedir === undefined ? os.userInfo().homedir : homedir; if (home) list.push(path.join(home, 'Library', 'Application Support', identity.dataFolder)); } catch { /* no account record: appData alone */ } }
  return list;
}
const hooksAllowed = ({ isPackaged, qa, env, realProfile, platform = process.platform }) => !isPackaged || Boolean(qa) || isolatedTestProfile(env, realProfile, platform);
// Only meaningful on a test profile: without one they would move the person's own profile (a link, a folder inside it) or mark it as a test run
// (updates off), so a real build drops them too.
const TEST_PROFILE_ENV = Object.freeze(['ACIRA_BROWSER_TEST_DATA', 'ACIRA_BROWSER_TEST_DOWNLOAD_DIR']);
// Chromium's stand-in for the macOS Keychain: Safe Storage (cookies, saved passwords, the vault) gets a fixed key instead of the app's Keychain item.
const MOCK_KEYCHAIN = 'use-mock-keychain';
/** A test profile a packaged build accepts is used exactly as judged: judged by the path the system will use, made, judged again by its real path,
 *  and that real path is what Acira then uses (main.cjs sets userData from ACIRA_BROWSER_TEST_DATA; downloads follow). 'own' when it turns out to be
 *  the person's own profile (Acira then drops the hooks and stays on it), 'failed' when it cannot be made or resolved. */
let judged = null;
function settleTestProfile(env, realProfile, platform) {
  let real;
  try {
    const folder = physical(env.ACIRA_BROWSER_TEST_DATA);
    if (!isolatedTestProfile({ ACIRA_BROWSER_TEST_DATA: folder }, realProfile, platform)) return 'own';
    fs.mkdirSync(folder, { recursive: true }); real = fs.realpathSync.native(folder);
  } catch { return 'failed'; }
  if (!isolatedTestProfile({ ACIRA_BROWSER_TEST_DATA: real }, realProfile, platform)) return 'own';
  const id = folderId(real); if (!id) return 'failed';
  env.ACIRA_BROWSER_TEST_DATA = real; judged = { folder: real, id };
  const downloads = env.ACIRA_BROWSER_TEST_DOWNLOAD_DIR;
  if (typeof downloads === 'string') { if (path.isAbsolute(downloads) && !dotted(downloads)) env.ACIRA_BROWSER_TEST_DOWNLOAD_DIR = physical(downloads); else delete env.ACIRA_BROWSER_TEST_DOWNLOAD_DIR; }
  return 'ok';
}
/** Called in main.cjs once userData is set, just before Acira takes its profile lock: the folder it is about to use must still be the one lockDown
 *  judged (same path, same identity), not one swapped for a link to the person's profile meanwhile. Stops Acira otherwise. */
function checkJudged(app, exit = code => process.exit(code)) {
  if (!judged) return true;
  const folder = app.getPath('userData');let now = null;
  try { now = fs.realpathSync.native(folder); } catch { /* gone: not the folder judged */ }
  if (now === judged.folder && folderId(folder) === judged.id) return true;
  console.error('Acira stopped: its test profile folder changed after it was checked.'); exit(1); return false;
}
/** Runs first thing in main.cjs, before anything reads a hook or uses the Keychain. Returns what it removed (env, switches; empty when the hooks stay
 *  available) and the switches it added. */
function lockDown({ app, identity, env = process.env, platform = process.platform, homedir, exit = code => process.exit(code) }) {
  const removed = { env: [], switches: [], added: [] };
  const realProfile = ownProfiles({ app, identity, platform, homedir });
  const testProfileOnly = app.isPackaged && !identity.qa;
  const allowed = hooksAllowed({ isPackaged: app.isPackaged, qa: identity.qa, env, realProfile, platform });
  const settled = allowed && testProfileOnly ? settleTestProfile(env, realProfile, platform) : 'ok';
  // A test profile that cannot be made (a read-only volume, a missing disk) must not turn into a run on the person's own profile: stop instead.
  if (settled === 'failed') { console.error('Acira stopped: its test profile folder could not be made or checked:', env.ACIRA_BROWSER_TEST_DATA); removed.stopped = true; exit(1); return removed; }
  if (allowed && settled === 'ok') {
    // A packaged Mac build allows the hooks here only because of a test profile. Its Safe Storage key is the app's Keychain item, not the profile's,
    // so a copy of the person's profile run as a "test profile" with a debugging port would show their cookies and vault decrypted, with no Keychain
    // prompt. A test profile gets the mock keychain instead (every release rig already asks for it), so such a copy stays unreadable. os_crypt
    // reads the switch when it first makes its key, after this (tests/test-hooks-keychain.test.cjs runs it in Electron).
    if (testProfileOnly && platform === 'darwin' && !app.commandLine.hasSwitch(MOCK_KEYCHAIN)) { app.commandLine.appendSwitch(MOCK_KEYCHAIN); removed.added.push(MOCK_KEYCHAIN); }
    // The released program on a test profile: only the release gates' hooks (RELEASE_GATE_ENV). The QA twin and a test copy keep them all.
    if (testProfileOnly && !identity.test) {
      for (const name of HOOK_ENV) if (!RELEASE_GATE_ENV.includes(name) && name in env) { delete env[name]; removed.env.push(name); }
      if (removed.env.length) console.warn('Acira ignored test hooks that a released build does not take, even on a test profile:', removed.env.join(', '));
    }
    return removed;
  }
  for (const name of [...HOOK_ENV, ...TEST_PROFILE_ENV]) if (name in env) { delete env[name]; removed.env.push(name); }
  // On the person's own profile the mock keychain would make their saved sign-ins, passwords and vault unreadable (and write new ones with its key).
  for (const name of [...DEBUG_SWITCHES, ...CERT_SWITCHES, MOCK_KEYCHAIN]) if (app.commandLine.hasSwitch(name)) { app.commandLine.removeSwitch(name); removed.switches.push(name); }
  if (removed.env.length || removed.switches.length) console.warn('Acira ignored test hooks on this profile:', [...removed.env, ...removed.switches.map(name => '--' + name)].join(', '));
  return removed;
}
/** Bridge mode (main.cjs `--acira-mcp-bridge`, agent/bridge-mode.cjs) starts before lockDown and has no test profile: it runs on the program's
 *  default profile folder, where Chromium's rule allows no debugging server. A packaged build drops the debugging and certificate switches there.
 *  Returns the switches it removed. */
function closeBridgeDebugging(app) {
  const removed = [];
  if (!app || !app.isPackaged || !app.commandLine) return removed;
  for (const name of [...DEBUG_SWITCHES, ...CERT_SWITCHES]) if (app.commandLine.hasSwitch(name)) { app.commandLine.removeSwitch(name); removed.push(name); }
  return removed;
}
module.exports = { HOOK_ENV, KEPT_ENV, TEST_PROFILE_ENV, RELEASE_GATE_ENV, DEBUG_SWITCHES, CERT_SWITCHES, MOCK_KEYCHAIN, sameOrInside, isolatedTestProfile, hooksAllowed, lockDown, checkJudged, closeBridgeDebugging };
