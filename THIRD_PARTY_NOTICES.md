# Acira Browser source and third-party notices

Acira's application source is distributed under **GNU Affero General Public License version 3 only (AGPL-3.0-only)**; see LICENSE. Third-party components retain their own copyrights, licenses and notices. The root application license does not relicense service trademarks, quoted research, artwork or upstream dependencies.

The independent browser foundation is user-authorized Acira light-glass source from revision `a788a450753b0f47fbba1767ca6e91bb15c63a68`. Original source/profile directories were preserved. Historical source includes removed agent implementation; those features are outside the independent browser's product scope.

| Component | Version/source | License and retained notice |
|---|---|---|
| Electron / Chromium and bundled platform libraries | Electron 44.9.3, exact package-lock resolution | Electron MIT plus Chromium/third-party licenses; runtime LICENSE and LICENSES.chromium.html must accompany binaries. Source packet: docs/research/privacy-feature-audit/LICENSE.electron. |
| NSIS installer core/compression notices | Compiler3.0.4.1 selected by exact electron-builder26.15.3; resources3.4.1 | Unchanged compiler COPYING retained at packaging/LICENSE.NSIS.txt and with newly generated packages/installers. It records zlib/libpng, bzip2 and Common Public License1.0 terms. Individual plugin notices are a separate distribution inventory. |
| Hunspell spelling dictionaries (served beside the update feed, not in the installer) | Chromium 156.0.8078.75's compiled `.bdic` files (Electron 45.2.1), unchanged, from chromium/deps/hunspell_dictionaries at cee14e319bb7603a1157bb4d1e216be64ee82b77; served at update.acirabrowser.com/spellcheck-dictionaries/ and fetched by Chromium's spell checker only for a language a person checks | Each dictionary keeps its authors' copyright and licence (Chromium's summary: MPL 1.1 / GPL 2.0 / GPL 3.0 / LGPL 2.1 / LGPL 3.0; some Apache-2.0, BSD, MIT, CC or public domain). The file-by-file list, every dictionary's README and the licence texts are served in spellcheck-dictionaries/licenses/; the .dic/.aff source is the revision above. |
| React / React DOM | 19.3.1, package-lock.json | MIT; upstream package LICENSE files retained in package notices. |
| Motion | 12.43.0 | MIT; package LICENSE retained. |
| Lucide React | 0.468.0 | ISC; package LICENSE retained. |
| Ghostery adblocker and Electron adapter/preload | Electron adapter2.17.3; preload2.20.1, exact transitive versions in package-lock.json | MPL-2.0; docs/research/privacy-feature-audit/LICENSE.ghostery and dependency licenses. Acira integrates real network/cosmetic blocking; this is not a Safe Browsing/reputation service. |
| DuckDuckGo autoconsent (cookie banners answered "reject") | @duckduckgo/autoconsent 17.2.0 (exact, package-lock.json); its content script is bundled into desktop/browser-services/autoconsent-preload.cjs at build time and its compact rules into the main process | MPL-2.0; full licence in desktop/browser-services/LICENSE.autoconsent.txt (copied to source-licenses/autoconsent-MPL-2.0.txt in release builds); unmodified source at https://github.com/duckduckgo/autoconsent. Acira asks only for opt-out, turns off its hide-only (cosmetic) rules and the `sourcepoint-top` rule, and never opts in. |
| electron-chrome-extensions | 4.9.0 | Dual GPL-3.0/patron distribution; the open-source GPL option is selected. LICENSE.md and LICENSE-GPL from the exact package must be retained. No patron license is claimed. |
| electron-chrome-web-store | 0.13.0 | MIT; exact package license retained. Package presence does not establish universal Chrome API compatibility. |
| htmlparser2 | 10.0.0 | MIT; package LICENSE retained. |
| adm-zip | 0.6.1, direct pin and transitive override in package-lock.json | MIT; full package license retained. Archive path/size/signature review remains in Acira's native adapter. |
| tldts | 7.4.19 lockfile resolution | MIT; package LICENSE retained. |
| jsQR (2FA QR enrollment) | 1.4.0, exact pin in package.json and package-lock.json | Apache-2.0, Copyright Cosmo Wolfe; package LICENSE retained (node_modules/jsqr/LICENSE). Pure JavaScript, used in the main process by desktop/passwords/totp-qr.cjs to read an otpauth:// QR code from an image the person picks or from the clipboard; nothing is sent anywhere. |
| TweetNaCl.js (KeePassXC vault bridge crypto) | tweetnacl 1.0.3, exact pin in package.json and package-lock.json | Unlicense (public-domain dedication; the package metadata says "Unlicense", not MIT); package LICENSE retained (node_modules/tweetnacl/LICENSE). Pure JavaScript port of TweetNaCl (curve25519-xsalsa20-poly1305 `box`), used in the main process by desktop/agent/vault-bridges/keepassxc.cjs to talk to the user's own KeePassXC over its local browser-integration pipe/socket; nothing is sent anywhere else. |
| Tor client (tor.exe) | Tor Expert Bundle from Tor Browser 15.0.26 (tor 0.4.9.14), fetched by scripts/fetch-tor.mjs from dist.torproject.org, SHA-256 pinned and signature-checked against the Tor Browser Developers key EF6E286DDA85EA2A4BA7DE684E2C6E8793298290; shipped unmodified as resources/tor/tor.exe | BSD-3-Clause (this Windows build reports GPL-3.0 for linked components; Acira is AGPL-compatible). LICENSE.tor.txt ships beside it. |
| Tor bridge clients (lyrebird.exe, conjure-client.exe) and built-in bridge list | Tor Browser 15.0.25 windows-x86_64 program files (Browser/TorBrowser/Tor/PluggableTransports/, Docs/Licenses/, chrome://global/content/pt_config.json), SHA-256 pinned in desktop/browser-services/tor-engine/tor-version.json; shipped unmodified as resources/tor/pluggable_transports/ | lyrebird: BSD-2-Clause with its Go dependencies' notices (LICENSE.lyrebird.txt); conjure-client: Apache-2.0 with its dependencies' notices (LICENSE.conjure.txt); both licence files ship beside the clients. |
| Native Mac Tor bridge clients and GeoIP | Official Tor Expert Bundle macos-aarch64 / macos-x86_64 15.0.26; archive, file SHA-256 and OpenPGP verification recorded in tor-mac-version.json | Native lyrebird (BSD-2-Clause), conjure-client (Apache-2.0), their dependency notices and configuration are shipped from the verified archive; local code signatures are recorded separately. |
| Helium source references/adaptations | imputnet/helium f29a25968e483f8bb85e47829ccd487bbe229199 | GPL-3.0; docs/research/privacy-feature-audit/LICENSE.helium, LICENSE.ungoogled_chromium and per-file source manifests. Specific actual adaptations are documented by their implementation owner. |
| Helium location bar progress painter | imputnet/helium f29a25968e483f8bb85e47829ccd487bbe229199 patches/helium/ui/progress-bar.patch | GPL-3.0; adapted to a canvas painter in src/components/NavigationProgress.tsx (geometry, opacities, gradient stops and timings kept). Patch retained at docs/research/helium-ui/progress-bar.patch. |
| Helium onboarding flow/import capability source | imputnet/helium-onboarding64257c5ea5b04c551305120eef5a495046f4e1fa | GPL-3.0; exact small upstream files/license are retained in src/features/onboarding/upstream. Local-only Acira traversal/capability adaptations delegate native imports and profiles. |
| Helium services optional annoyance list | imputnet/helium-services c3fd78227d84a78dedac48aa8380b08e540e4b17 | AGPL-3.0; exact small list and full license in desktop/browser-services. Its current one-rule Brave promotion coverage is not comprehensive banner filtering. |
| Optional EasyList Cookie List | The EasyList authors, official secure.fanboy.co.nz/fanboy-cookiemonster.txt snapshot, last modified 2026-10-23 16:50 UTC; SHA-256 a1e14dab7d026c64f1cdcb207b7ca44e1911da39a216966411693511f4c02575 | Creative Commons Attribution 3.0, as declared by the unmodified upstream list header. Attribution/source/adapter limits and full legal text are retained under desktop/browser-services/annoyance-lists/. No endorsement is implied. Acira uses a compatible subset without consent clicks, scriptlets or universal banner coverage. |
| Tab freezing and discard eligibility rules | Chromium chromium/src main, read 24 Oct 2026: chrome/browser/performance_manager/policies/discard_eligibility_policy.{h,cc}, cannot_discard_reason.cc, memory_saver_mode_policy.cc, background_tab_loading_policy.cc; components/performance_manager/freezing/freezing_policy.cc, cannot_freeze_reason.cc | BSD-3-Clause, Copyright The Chromium Authors. Rules, protections and timings (visible, recently audible 1 minute, audible, picture-in-picture, PDF, non-web pages, notifications, capture, pinned, DevTools, background title/icon activity, form edits) are re-implemented in desktop/tab-sleep.cjs and desktop/main.cjs; no source is copied. |
| Extension download rules (13.8) | Chromium 152.0.7977.167 (the Chromium inside Electron 44.9.3): chrome/browser/extensions/api/downloads/downloads_api.cc, chrome/browser/download/chrome_download_manager_delegate.cc, chrome/browser/download/download_request_limiter.cc, url/url_canon_path.cc | BSD-3-Clause, Copyright The Chromium Authors. Logic re-implemented in desktop/browser-services/ext-api/downloads/{pairing,determine,item}.cjs and download-engine.cjs: the path characters Chromium escapes (kPathCharLookup) when pairing an extension's download to its transfer; onDeterminingFilename's base-name item, its 15 s limit and the removal of a listener that went away; "%" taken out of downloads.download's filename. No source text is copied. |
| Keyboard routing (13.8) | Chromium 152.0.7977.167: chrome/browser/ui/browser_command_controller.cc (IsReservedCommandOrKey), chrome/browser/ui/views/frame/browser_view.cc (PreHandleKeyboardEvent, HandleKeyboardEvent), ui/views/controls/webview/unhandled_keyboard_event_handler.cc, content/browser/renderer_host/render_widget_host_impl.cc (ForwardKeyboardEvent, OnKeyboardEventAck) | BSD-3-Clause, Copyright The Chromium Authors. The reserved-command list, the page-first rule for every other browser shortcut, the fullscreen exception and the handling of a key the page did not consume are re-implemented in desktop/key-routing.cjs, desktop/page-input-preload.cjs and desktop/main.cjs shortcut(). No source text is copied. |
| Extension one-time message delivery (tabs.sendMessage to a script injected after a click) | Chromium chromium/src tag 152.0.7977.167 (the version Electron 44.9.3 ships), read 12 Nov 2026: extensions/renderer/api/messaging/{one_time_message_handler.cc, native_renderer_messaging_service.cc, messaging_util.cc, message_target.h}, extensions/renderer/bindings/event_emitter.cc, chrome/renderer/extensions/api/tabs_hooks_delegate.cc, extensions/browser/api/messaging/{message_service.cc, extension_message_port.cc} | BSD-3-Clause, Copyright The Chromium Authors. The receiving side's order of steps (listeners run in order, first sendResponse wins, `return true` or a returned promise keeps the channel open, a throwing listener or rejected promise closes it with the error text), the frame targeting, the channel-closing rules and the error texts and limits (64 MiB, "Could not establish connection. Receiving end does not exist.", "A listener indicated an asynchronous response ...") are re-implemented in JavaScript in desktop/browser-services/ext-api/content/world.cjs and ext-api/tabs-renderer.cjs; no C++ is copied. |
| Extension lazy event dispatch (a toolbar press before the extension's worker has registered its listener) | Chromium chromium/src tag 152.0.7977.167 (the version Electron 44.9.3 ships), read 12 Nov 2026: extensions/browser/event_router.cc (AddLazyEventListenerImpl, GetRegisteredEvents / SetRegisteredEvents, OnExtensionLoaded, DispatchPendingEvent), extensions/browser/service_worker/service_worker_task_queue.cc (AddPendingTask, RendererDidStartServiceWorkerContext) | BSD-3-Clause, Copyright The Chromium Authors. The recording of the events a service worker registered (per profile, reset when the extension's version changes), the holding of an event for one extension until its worker has registered the listener, and the drop when the worker cannot start are re-implemented in JavaScript in desktop/browser-services/ext-api/events/lazy.cjs; no C++ is copied. |
| Extension auto-update (13.8) | Chromium 152.0.7977.167: chrome/browser/extensions/updater/extension_updater.cc (Start, ScheduleNextCheck, NextCheck, CheckSoon, CheckNow, EraseUnupdatableIds), extensions/browser/delayed_install_manager.cc | BSD-3-Clause, Copyright The Chromium Authors. The schedule (first check at start, then 5 h +/- 20%, clamped 30 s to 7 days), the set of extensions that may update and the hold of an update for an extension in use are re-implemented in desktop/browser-services/extension-auto-update.cjs and extension-manager.cjs. No source text is copied. |
| Optical sheet response adaptation | peteropensource/iPhone-Solo at2e708f72bbf5, code only | MIT, Copyright (c)2026Peter Lee; full notice src/ui/LICENSE.iphone-solo.txt and packaged licenses/iphone-solo-MIT.txt. No Apple artwork, media or trademarks are included by this adaptation. |
| Local Reader extraction | Mozilla Readability0.6.0, commit ab4027a8b37669745016869a37a504727992b2ba | Apache-2.0; unmodified small source/license/metadata under desktop/browser-services/vendor/readability. Native adapter executes locally in an isolated world; unsupported pages are reported. |
| Local Reader sanitizer | DOMPurify3.4.17, commit a77a3e78b59f72fa4d1c83f22e121ad9cc7d3575 | Apache-2.0 OR MPL-2.0; this distribution selects Apache-2.0. Unmodified source/full dual-license text under desktop/browser-services/vendor/dompurify. |
| BrowserOS source references (the per-chat tab-group queue in desktop/agent/browser-host.cjs follows apps/server/src/api/services/mcp/conversation-tab-groups.ts, Copyright 2025 BrowserOS) | browseros-ai/BrowserOS 9d952411bdac0601353690c8af08e6018cba01af | AGPL-3.0; docs/research/privacy-feature-audit/LICENSE.browseros. Chromium C++ patches are references unless a specific adapter is recorded. |
| Bookmark bar folder names and id (13.8) | Chromium chromium/src main, read 13 Nov 2026: components/strings/components_strings_<locale>.xtb (the 81 translations of IDS_BOOKMARK_BAR_FOLDER_NAME, message ids 8349305172487531364 and 5190835502935405962, from components/bookmark_bar_strings.grdp), components/bookmarks/browser/bookmark_uuids.cc (kBookmarkBarNodeUuid), bookmark_node.cc, bookmark_codec.cc | BSD-3-Clause, Copyright The Chromium Authors. The translated folder names and the bar's fixed id are copied as data into src/runtime/bookmarkBarRoots.ts, so a bookmarks bar imported under its translated name becomes Acira's bar; no source code is copied. |
| EasyList, EasyPrivacy | Bundled in resources/filters, downloaded 24 Oct 2026 from easylist.to; refreshed in the app every four days unless turned off | GPL-3.0-or-later / CC-BY-SA 3.0 as declared in each list header; headers retained unmodified. See resources/filters/NOTICE.md for sources and dates. |
| uBlock Origin filter lists (unbreak, filters, quick fixes) and scriptlet resources | Bundled in resources/filters, downloaded 24 Oct 2026 from github.com/uBlockOrigin/uAssets; scriptlet resources converted for the Ghostery engine by github.com/ghostery/adblocker (resources.json, bundled only) | GPL-3.0-or-later (uBlock Origin / uAssets contributors); list headers retained unmodified. |
| Inter font (the only typeface) | public/fonts/InterVariable.woff2: the unmodified official variable InterVariable.woff2 from github.com/rsms/inter v4.1 | SIL Open Font License 1.1; notice in public/fonts/inter-LICENSE.txt (shipped unmodified). |
| Member card typefaces (Beta 14; artwork only: the five member cards are drawn in them, and since 14.9 the Themes shop cards' printed lettering is baked in them once per theme at build time (qa/templates/bake-shop-cards.py, public/templates/*/shop/card-print*.png); the interface stays Inter) | src/features/memberCard/fonts/: Oxanium, Geist, Geist Mono and Architects Daughter, the latin woff2 files fonts.googleapis.com served on 16 Nov 2026 | SIL Open Font License 1.1; notices beside the files (OFL-oxanium.txt, OFL-geist.txt, OFL-geist-mono.txt, LICENSE-architects-daughter.txt) |
| Theme display faces (Beta 14.9; each theme's own name only, in the shop, the new tab's credit and the saved share picture; the interface stays Inter) | src/templates/faces/: the Latin-subset woff2 files fonts.googleapis.com / fonts.gstatic.com served on 8 Dec 2026 (fetched by the coordinator on the founder's yes), unmodified, one file per family, each named in the app for the theme it serves (the interface's one typeface stays Inter, founder 2 Nov): Instrument Serif (400; faces/instrumentserif.woff2, SHA-256 60c06664b5a95c7de6cc3e00d1f9034d78bd1e40b564016b241674449a067d4d; licence faces/OFL-instrumentserif.txt); IBM Plex Sans Condensed (500; faces/ibmplexsanscondensed.woff2, SHA-256 98ee889126fecbce6d97f156ad4fbff1806be7bcc8afa4c688848738ec121d0a; licence faces/OFL-ibmplexsanscondensed.txt); EB Garamond (variable; faces/ebgaramond.woff2, SHA-256 68fd4b247dde89984ee835d99953d235e4927be2b1b732ad81173b519869cee8; licence faces/OFL-ebgaramond.txt); Newsreader (variable; faces/newsreader.woff2, SHA-256 2a69ec1c0fb79a464de0e19957cdb3a65b5f626d85fffd164f9de557d3a64878; licence faces/OFL-newsreader.txt); IBM Plex Mono (400; faces/ibmplexmono.woff2, SHA-256 52de70091213c9eab340e2a7ac59e7b6b2b94e089bf69ef38479b22cfde4274c; licence faces/OFL-ibmplexmono.txt); Shippori Mincho (500; faces/shipporimincho.woff2, SHA-256 7e2b2f7dffbc18bebdd739c1d580243b892447465cd33627d7510f8ef50ae962; licence faces/OFL-shipporimincho.txt); Libre Franklin (variable; faces/librefranklin.woff2, SHA-256 d21d1545591ddfa2ce9c208879298e9086b1a8dba7c81d50b686c70a259e91e8; licence faces/OFL-librefranklin.txt); Space Grotesk (variable; faces/spacegrotesk.woff2, SHA-256 a0d054c4af557de20afd6ca59f47ab353bcaec49c63ff04b6c9d39d0f8910557; licence faces/OFL-spacegrotesk.txt) | SIL Open Font License 1.1 (each file's name table points to the OFL; each family's OFL.txt from github.com/google/fonts shipped unmodified beside its file) |
| Hands on the Founding Contributor card (Beta 14): Michelangelo, The Creation of Adam, fresco, Sistine Chapel ceiling, c. 1508-1512 | Wikimedia Commons file Michelangelo - Creation of Adam (cropped).jpg (https://commons.wikimedia.org/wiki/File:Michelangelo_-_Creation_of_Adam_(cropped).jpg), 3524 x 1599 px, 2,163,447 bytes, SHA-256 84de5f36ccae94dfa52275b30b4b3df00b740162be8e55be541ea171df6f095f, fetched 16 Nov 2026 by the co-founder | Public domain: {{PD-Art\|PD-old-auto-expired\|deathyear=1564}} on Commons (the artist died in 1564). Image data only: the two hands and forearms were isolated from the scan and drawn again as our own line engraving (src/features/memberCard/assets/hands/DB_*.png, four layers). No pixel of the scan is printed on the card or shipped, and nothing is fetched from Commons at run time. |
| three.js 0.170.0 (Beta 14; draws the member cards) | the npm package three, loaded only when a card is shown | MIT License, Copyright 2010-2024 three.js authors |
| Text shimmer (R101 UI-7; the words that mean "working right now" in the agent panel and the Connect component: src/ui/ShimmerText.tsx, src/ui/shimmer.css; the same technique is the browser's inherited `.ed-shimmer` rules in src/frost-preview.css) | ElevenLabs UI `ShimmeringText` (apps/www/registry/elevenlabs-ui/ui/shimmering-text.tsx), github.com/elevenlabs/ui, read 21 Nov 2026; only the technique and its shape are used (a 250%-wide gradient clipped to the text, background-position sliding, the 0.3 s arrival), rewritten as plain CSS and a small React component without the `motion` library | MIT, Copyright (c) 2025 Eleven Labs Inc.; the complete permission notice follows this table ("ElevenLabs UI licence"). The ElevenLabs name and marks are not licensed by it. |
| Profile transfer code words | The BIP-39 English word list (2,048 words, first four letters unique), bitcoin/bips bip-0039/english.txt, SHA-256 2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda, as packaged by @scure/bip39 | The list is data used as the vocabulary of the 5-word transfer code (desktop/transfer/words.json). BIP-39 is BSD-2-Clause; @scure/bip39 is MIT. Nothing else from either project is included. |
| Offline starter paintings | The Metropolitan Museum of Art objects436535 and435877; individual hashes, source and metadata URLs in public/artwork/museum-catalog.json | CC0 1.0. The Met official API independently confirms isPublicDomain=true and matching image URLs; its [Open Access policy](https://www.metmuseum.org/hubs/open-access) covers public-domain artwork images. No endorsement is implied. |
| Website destination icons | public/site-icons/ | Service marks and source URLs/hashes in its README.md; no affiliation or ownership claim. |
| Search-engine marks (Google, DuckDuckGo, Microsoft Bing) | src/features/onboarding/marks.tsx — paths from Simple Icons (simple-icons@13.21.0; microsoftbing from simple-icons@11.0.0) | CC0-1.0 (Simple Icons). Trademarks belong to their owners; shown only to identify each engine in first-run setup, no affiliation or endorsement implied. Installed browsers' icons are read from the local executables at run time and are not bundled. |
| AI provider marks (Anthropic, Claude, OpenAI, Gemini, OpenRouter, GitHub Copilot, Ollama, LM Studio, Azure, Amazon Bedrock, Google Vertex AI, Mistral, Groq, Cerebras, Together AI, Fireworks, Baseten, NVIDIA, DeepSeek, xAI, Grok, Moonshot, Kimi, Z.ai, MiniMax, Qwen, Cohere, DeepInfra, Nebius, Perplexity, SambaNova, Poe, Novita, OpenCode, Xiaomi MiMo, Ling (Ant Ling), Hugging Face, Vercel, Cloudflare, vLLM, Meta; Claude Code, Codex, Gemini CLI use the Claude, OpenAI and Gemini marks) | apps/acira-browser/src/features/connect-ai/markPaths.ts (and the same paths, generated, in packages/agent-core/src/providers/subscriptions/landing-marks.ts for the sign-in landing page): the monochrome SVG paths of @lobehub/icons-static-svg 1.104.0 (https://github.com/lobehub/lobe-icons), vendored as path data in a 24-unit viewBox; the npm package itself is not a dependency | MIT License, Copyright (c) 2023 LobeHub (https://github.com/lobehub/lobe-icons). Permission is granted, free of charge, to any person obtaining a copy of these icons and associated files, to use, copy, modify, merge, publish, distribute, sublicense and/or sell copies, subject to this copyright and permission notice being included in all copies or substantial portions, and the icons are provided "as is" without warranty of any kind. The marks are trademarks of their owners; shown unmodified (single colour `currentColor`) only to identify the model provider the person chose, nominative use, no affiliation or endorsement implied. |
| pi (badlogic/pi-mono): ChatGPT / Codex sign-in and request shapes | packages/agent-core/src/providers/subscriptions/{flows,fetch,verify,landing,oauth-util}.ts follow pi's packages/ai/src/auth/oauth/openai-codex.ts, openai-chatgpt.ts, github-copilot.ts (the model policy step), openrouter.ts (the one-time callback path), callback-server.ts (the page says the result of the exchange), providers/xai.ts and api/openai-codex-responses.ts (reference, re-implemented); the loopback's `GET /cancel` nudge on the Codex port follows BrowserOS's callback-server.ts (AGPL-3.0-or-later, Copyright 2025 BrowserOS) | MIT License, Copyright (c) 2025 Mario Zechner (https://github.com/badlogic/pi-mono). Permission is granted, free of charge, to use, copy, modify, merge, publish, distribute, sublicense and/or sell copies, subject to this copyright and permission notice being included in all copies or substantial portions; provided "as is" without warranty of any kind. |
| cua-driver (trycua/cua): the agent cursor | apps/acira-browser/desktop/agent/glow/glow.html (the dart outline of libs/cua-driver/rust/crates/cursor-overlay/assets/build_default_theme.py (trycua/cua commit 9b6ddb4c; the pointer Hermes Agent shows through cua-driver): its eight bezier vertices and tangents, turned 20 degrees about the hotspot exactly as that script's UPRIGHT_DEGREES does, translated so the rounded apex is the origin, on the same 128-unit canvas shown at 42 px, drawn as one SVG path with the 8-stroke bloom widths and opacities and the 1.64 px white rim) and apps/acira-browser/src/agentGlow/glowPage.ts (the motion: an arc, a sine ease of at least 600 ms, the tip turning toward its heading and upright on arrival, a 4 s idle float that eases to nothing before every action, no click ripple) follow cua-driver's cursor theme and its @trycua/cursor-motion planner; Acira tints it with the window's accent and draws it in its own page overlay | MIT License, Copyright (c) trycua (https://github.com/trycua/cua). Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND. |
| pi (badlogic/pi-mono): the names of the environment variables that hold each provider's API key | packages/agent-core/src/providers/detect.ts (ENV_KEY_SOURCES) follows packages/ai/src/env-api-keys.ts (the variable names and which cloud-wide logins are only reported, not copied), extended with the providers in presets.ts | MIT License, Copyright (c) 2025 Mario Zechner (https://github.com/badlogic/pi-mono). Permission is granted, free of charge, to use, copy, modify, merge, publish, distribute, sublicense and/or sell copies, subject to this copyright and permission notice being included in all copies or substantial portions; provided "as is" without warranty of any kind. |
| BrowserOS (AGPL-3.0-or-later): the connector list and provider options Acira matches | packages/agent-core/src/mcp/connector-catalog.ts (R101 additions: the apps of BrowserOS's apps/server/src/api/services/klavis/catalog.ts that have a vendor MCP server, at the vendor's own address; no BrowserOS code), providers/presets.ts "custom" preset (the extra-headers idea of apps/app/screens/ai-settings/ProviderHeadersFields.tsx; own code), acp/types.ts (opencode, Hermes: the popular ACP agents of apps/app/screens/ai-settings/popular-acp-agents.ts) | AGPL-3.0-or-later, https://github.com/browseros-ai/BrowserOS; this repository keeps AGPL-3.0-only for Acira's own files. Listed for provenance, not for code copied. |
| uBlock filters - Cookie Notices | uBlockOrigin/uAssets filters/annoyances-cookies.txt, downloaded 24 Oct 2026, SHA-256 7f59adba7ee2bc99... | GPL-3.0 (uAssets LICENSE). desktop/browser-services/annoyance-lists/ubo-annoyances-cookies.txt, used for banner hiding only (no scriptlets). |
| Brave Cookie-snippet list | brave/adblock-lists brave-lists/brave-cookie-specific.txt, downloaded 24 Oct 2026, SHA-256 bf1c3fa19ed1732a... | MPL-2.0. desktop/browser-services/annoyance-lists/brave-cookie-specific.txt. |
| Phishing URL Blocklist (downloaded at run time, not shipped) | malware-filter/phishing-filter, https://gitlab.com/malware-filter/phishing-filter; curated from OpenPhish, IPThreat and PhishTank | Filter data CC BY-SA 4.0 (credit required; share-alike applies to copies of the data, and Acira keeps none: it downloads the list daily). OpenPhish and PhishTank: free of charge per their terms. desktop/browser-services/threat-lists.cjs. Verified 24 Oct 2026. |
| Phishing.Database active phishing domains (downloaded at run time, not shipped) | mitchellkrogza/Phishing.Database phishing-domains-ACTIVE.txt, https://github.com/mitchellkrogza/Phishing.Database | MIT, Copyright (c) 2018-2025 Mitchell Krog and Nissar Chababy. Kept as a hashed index on this computer. desktop/browser-services/threat-lists.cjs. Verified 25 Oct 2026. |
| Online Malicious URL Blocklist (downloaded at run time, not shipped) | malware-filter/urlhaus-filter, https://gitlab.com/malware-filter/urlhaus-filter; data from abuse.ch URLhaus | CC0 1.0 and MIT; URLhaus data CC0. desktop/browser-services/threat-lists.cjs. Verified 24 Oct 2026. |
| CNAME uncloaking flow | brave/brave-core@1e6f002 browser/net/brave_ad_block_tp_network_delegate_helper.cc (logic re-implemented in JavaScript) | MPL-2.0. desktop/browser-services/cname-uncloak.cjs. |
| Tracking-redirect debouncing | brave/brave-core@1e6f002 components/debounce/core/browser/debounce_rule.cc (ported to JavaScript); rules brave/adblock-lists brave-lists/debounce.json -> resources/filters/debounce.json | MPL-2.0. desktop/browser-services/debounce.cjs. |
| Fingerprint farbling | brave/brave-core@1e6f002 third_party/blink/renderer/core/farbling/brave_session_cache.cc (PerturbPixelsInternal, lfsr_next), third_party/blink/renderer/platform/brave_audio_farbling_helper.cc, ios/browser/brave_shields/resources/farbling.ts (ported to JavaScript) | MPL-2.0. desktop/browser-services/fingerprint-farbling.cjs. |
| Safe Browsing Update API v4 client | Google Safe Browsing API v4 documentation (https://developers.google.com/safe-browsing/v4); no Google code | Protocol implementation only. Terms: non-commercial use of the v4 API; see docs/launch/research/SAFE_BROWSING_SETUP.md. desktop/browser-services/safe-browsing.cjs. |
| Ad-blocker benchmark harness | brave/adblock-rust (adblock-rs 0.13.3, MPL-2.0) and brave/adblock-resources/adblock-lists lists, used only by qa/adblock-bench and not shipped | Nothing from them is bundled in the app. |

Build/dev tools and transitive dependencies are pinned through package-lock.json. Generated release notices inventory every dependency actually included in the artifact and retain its full license text; this summary is not a replacement for those texts.

The inherited `public/workspace-coast.png` has unresolved creator/license evidence and is deleted from this source milestone. Its original is preserved privately; historical Git objects and earlier qualified test packages still contain it and have no artwork redistribution approval. New artifacts must independently prove its filename and bytes absent. Reference screenshots/research are development material and are not runtime resources. Public research quotations and linked third-party content retain their original rights.

Dia, Apple and ElevenLabs visuals/behavior may be used as design references. Their private production source, proprietary services, logos and sample artwork are not licensed by this file. Any later adopted public motion implementation needs its exact commit/file/license and adaptation evidence; no Apple artwork may enter the package.

| Query-parameter stripping | brave/brave-core@1e6f002 components/query_filter/browser/utils.cc (ported to JavaScript); rules brave/adblock-lists@ff303c3 brave-lists/query-filter.json -> resources/filters/query-filter.json | MPL-2.0. desktop/browser-services/navigation-clean.cjs. |
| De-AMP page detection | brave/brave-core@1e6f002 components/de_amp/browser/de_amp_util.cc (AMP and canonical-link rules, ported to a frame preload) | MPL-2.0. desktop/browser-services/de-amp-preload.cjs, navigation-clean.cjs. |
| Zap (Beta 14): removing a part of a page for good | Studied, written anew; no source copied. Read on 13 Nov 2026: uBlock Origin 1.76.0 (aa9236cb, `src/js/scriptlets/epicker.js`, `epicker-ui.js`, `contentscript*.js`, `cosmetic-filtering.js`, uBO Lite `platform/mv3/extension/js/scripting/*`), Zen Browser cad6b2f7 (`src/zen/boosts/*`), brave-core 02d0302b (`components/cosmetic_filters/*`) and adblock-rust 4548e1e0, AdGuard Assistant b1e6b789, Ghostery extension 8854d665 and @ghostery/adblocker v2.20.1 (already a dependency, see above), @medv/finder a8d83110, css-selector-generator fe89b3e1, optimal-select 722d220d, unique-selector dbbb4a90, Playwright selectorGenerator 0ad21f1d, eemeli/kill-sticky 47bed994 | Ideas only (a plain selector per site hidden by a user-origin `display:none !important` sheet put in before the first paint; a picker that widens by ancestor; candidate selectors tested against the page; a filter for names a build generates; releasing a scroll lock with the removal). uBlock Origin and AdGuard's Assistant are GPL-3.0 (uBlock Origin "3 or later"): GPLv3 section 13 and AGPLv3 section 13 would allow combining them with this AGPL-3.0 work, but copied files would stay GPL, so their ideas were reimplemented and none of their code is here. Zen, brave-core, adblock-rust and Ghostery's adblocker are MPL-2.0, the selector libraries MIT, Playwright Apache-2.0: nothing from them is included either. Acira's own code: desktop/browser-services/zap.cjs, zap-preload.cjs, desktop/zap-session.cjs, zap-layer.html. Zap does not store its rules in the Ghostery engine: probed 13 Nov 2026, @ghostery/adblocker 2.20.1 joins a host's selectors into one comma list (one selector the page does not understand would switch off every removal on the site) and does not validate selectors outside a page, so each removal is its own rule in Acira's own store. |

**ElevenLabs UI licence** (github.com/elevenlabs/ui, LICENSE.md, retained for the text shimmer row above):

```
MIT License

Copyright (c) 2025 Eleven Labs Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

<!-- agent-notices:begin -->
## Acira agent (v2): BrowserOS-derived code and bundled packages

Generated by `apps/acira-browser/scripts/agent-notices.mjs`. Do not edit between the markers.

### BrowserOS-derived source (AGPL-3.0-or-later, modified for Acira)

Reference: browseros-ai/BrowserOS, commit a7e536e. Every file below carries the BrowserOS copyright notice and the `Adapted from` / `Ported from` line in its own header; the whole agent keeps AGPL-3.0-only (compatible with AGPL-3.0-or-later). 105 files in 14 areas: `apps/agent-panel/src` (18), `desktop/agent/overlay.cjs` (1), `packages/agent-core/src/acp` (4), `packages/agent-core/src/agent` (10), `packages/agent-core/src/cdp` (28), `packages/agent-core/src/mcp` (2), `packages/agent-core/src/ours-only.ts` (1), `packages/agent-core/src/policy` (5), `packages/agent-core/src/providers` (15), `packages/agent-core/src/replay` (2), `packages/agent-core/src/runtime` (4), `packages/agent-core/src/tools` (7), `packages/agent-core/test` (7), `scripts/agent-notices.mjs` (1).

| Acira file | BrowserOS source |
|---|---|
| `apps/agent-panel/src/chat/ChatError.tsx` | `apps/app/screens/sidepanel/index/ChatError.ts` |
| `apps/agent-panel/src/chat/ChatView.tsx` | see file header |
| `apps/agent-panel/src/chat/ChipRow.tsx` | see file header |
| `apps/agent-panel/src/chat/Composer.tsx` | `apps/app/screens/sidepanel/index/ChatInput.ts` |
| `apps/agent-panel/src/chat/Dock.tsx` | see file header |
| `apps/agent-panel/src/chat/getMessageSegments.ts` | `packages/browseros-agent/apps/app/screens/sidepanel/index/getMessageSegments.ts` |
| `apps/agent-panel/src/chat/Messages.tsx` | see file header |
| `apps/agent-panel/src/chats/NeedsYouBanner.tsx` | see file header |
| `apps/agent-panel/src/features/about/AboutSection.tsx` | see file header |
| `apps/agent-panel/src/features/agents/AgentsSection.tsx` | see file header |
| `apps/agent-panel/src/features/import/import-more-browsers.test.tsx` | see file header |
| `apps/agent-panel/src/features/model/providerTemplates.ts` | `apps/app/lib/llm-providers/providerTemplates.ts` |
| `apps/agent-panel/src/features/replay/plan.ts` | see file header |
| `apps/agent-panel/src/features/replay/PlaybackTransport.tsx` | `apps/claw-app/screens/replay/PlaybackTransport.ts` |
| `apps/agent-panel/src/features/replay/ReplayView.tsx` | `apps/claw-app/screens/replay/ReplayPanel.ts` |
| `apps/agent-panel/src/features/replay/use-playback.ts` | `apps/claw-app/screens/replay/use-playback.ts` |
| `apps/agent-panel/src/run/StatusLine.tsx` | see file header |
| `apps/agent-panel/src/run/WorkLog.tsx` | see file header |
| `desktop/agent/overlay.cjs` | `apps/app/entrypoints/glow.content/index.ts` |
| `packages/agent-core/src/acp/client.ts` | `apps/server/src/api/services/acpx-probe/probeAgent.ts` |
| `packages/agent-core/src/acp/launch.ts` | see file header |
| `packages/agent-core/src/acp/model-names.ts` | see file header |
| `packages/agent-core/src/acp/types.ts` | see file header |
| `packages/agent-core/src/agent/compaction-content.ts` | `packages/browseros-agent/apps/server/src/agent/compaction/content.ts` |
| `packages/agent-core/src/agent/compaction-tokens.ts` | `packages/browseros-agent/apps/server/src/agent/compaction/tokens.ts` |
| `packages/agent-core/src/agent/compaction.ts` | `packages/browseros-agent/apps/server/src/agent/compaction.ts` |
| `packages/agent-core/src/agent/create-agent.ts` | `packages/browseros-agent/apps/server/src/agent/ai-sdk-agent.ts` |
| `packages/agent-core/src/agent/limits.ts` | `packages/shared/src/constants/limits.ts` |
| `packages/agent-core/src/agent/message-normalization.ts` | `packages/browseros-agent/apps/server/src/agent/message-normalization.ts` |
| `packages/agent-core/src/agent/prompt.ts` | `packages/browseros-agent/apps/server/src/agent/prompt.ts` |
| `packages/agent-core/src/agent/repair.ts` | see file header |
| `packages/agent-core/src/agent/sanitize.ts` | `packages/browseros-agent/apps/server/src/agent/format-message.ts` |
| `packages/agent-core/src/agent/tool-adapter.ts` | see file header |
| `packages/agent-core/src/cdp/annotate.ts` | see file header |
| `packages/agent-core/src/cdp/content-markdown.ts` | `packages/browser-core/src/content-markdown.ts` |
| `packages/agent-core/src/cdp/human-check.ts` | `crates/neo-sdk/neo-captcha/src/detect.rs` |
| `packages/agent-core/src/cdp/input/geometry.ts` | `packages/browser-core/src/core/input/geometry.ts` |
| `packages/agent-core/src/cdp/input/input.ts` | `packages/browser-core/src/core/input/input.ts` |
| `packages/agent-core/src/cdp/input/keyboard.ts` | `packages/browser-core/src/core/input/keyboard.ts` |
| `packages/agent-core/src/cdp/input/mouse.ts` | `packages/browser-core/src/core/input/mouse.ts` |
| `packages/agent-core/src/cdp/navigation.ts` | `packages/browser-core/src/core/navigation.ts` |
| `packages/agent-core/src/cdp/observer/ax-tree.ts` | `packages/browser-core/src/core/observer/ax-tree.ts` |
| `packages/agent-core/src/cdp/observer/cursor-augment.ts` | `packages/browser-core/src/core/observer/cursor-augment.ts` |
| `packages/agent-core/src/cdp/observer/frames.ts` | `packages/browser-core/src/core/observer/frames.ts` |
| `packages/agent-core/src/cdp/observer/observer.ts` | `packages/browser-core/src/core/observer/observer.ts` |
| `packages/agent-core/src/cdp/observer/resolve.ts` | `packages/browser-core/src/core/observer/resolve.ts` |
| `packages/agent-core/src/cdp/overlay-paint.ts` | see file header |
| `packages/agent-core/src/cdp/page-port.ts` | see file header |
| `packages/agent-core/src/cdp/page-sessions.ts` | see file header |
| `packages/agent-core/src/cdp/protocol.ts` | `packages/cdp-protocol/src/generated/create-api.ts` |
| `packages/agent-core/src/cdp/screenshot-frame.ts` | `packages/browser-core/src/core/screenshot-frame.ts` |
| `packages/agent-core/src/cdp/screenshot-geometry.ts` | `packages/browser-core/src/core/screenshot-geometry.ts` |
| `packages/agent-core/src/cdp/screenshot-overlay.ts` | `packages/browser-core/src/core/screenshot-overlay.ts` |
| `packages/agent-core/src/cdp/screenshot-queue.ts` | `packages/browser-core/src/core/screenshot-queue.ts` |
| `packages/agent-core/src/cdp/screenshot.ts` | `packages/browser-core/src/core/screenshot.ts` |
| `packages/agent-core/src/cdp/snapshot/ax-types.ts` | `packages/browser-core/src/core/snapshot/ax-types.ts` |
| `packages/agent-core/src/cdp/snapshot/compact.ts` | see file header |
| `packages/agent-core/src/cdp/snapshot/diff.ts` | `packages/browser-core/src/core/snapshot/diff.ts` |
| `packages/agent-core/src/cdp/snapshot/refs.ts` | `packages/browser-core/src/core/snapshot/refs.ts` |
| `packages/agent-core/src/cdp/snapshot/render.ts` | `packages/browser-core/src/core/snapshot/render.ts` |
| `packages/agent-core/src/cdp/snapshot/roles.ts` | `packages/browser-core/src/core/snapshot/roles.ts` |
| `packages/agent-core/src/mcp/hygiene.ts` | see file header |
| `packages/agent-core/src/mcp/integrations/platforms/klavis-catalog.ts` | see file header |
| `packages/agent-core/src/ours-only.ts` | see file header |
| `packages/agent-core/src/policy/build-lexicons.mjs` | `crates/browseros-decide/src/vocabulary.rs` |
| `packages/agent-core/src/policy/labels.ts` | see file header |
| `packages/agent-core/src/policy/lexicons.generated.ts` | `crates/browseros-decide/src/vocabulary.rs` |
| `packages/agent-core/src/policy/sanitize.ts` | `packages/browser-mcp/src/tools/trust-boundary.ts` |
| `packages/agent-core/src/policy/tokens.ts` | see file header |
| `packages/agent-core/src/providers/catalog.ts` | see file header |
| `packages/agent-core/src/providers/chat-error.ts` | `packages/browseros-agent/apps/server/src/agent/chat-error.ts` |
| `packages/agent-core/src/providers/factory.ts` | `packages/browseros-agent/apps/server/src/agent/provider-factory.ts` |
| `packages/agent-core/src/providers/openrouter-fetch.ts` | `packages/browseros-agent/apps/server/src/lib/openrouter-fetch.ts` |
| `packages/agent-core/src/providers/preset-factory.ts` | see file header |
| `packages/agent-core/src/providers/presets.ts` | `apps/app/lib/llm-providers/providerTemplates.ts` |
| `packages/agent-core/src/providers/reasoning.ts` | `packages/browseros-agent/apps/server/src/agent/reasoning-config.ts` |
| `packages/agent-core/src/providers/redact.ts` | `packages/browseros-agent/apps/server/src/agent/chat-error.ts` |
| `packages/agent-core/src/providers/subscriptions/defs.ts` | `packages/browseros-agent/apps/server/src/lib/clients/oauth/providers.ts` |
| `packages/agent-core/src/providers/subscriptions/fetch.ts` | `apps/server/src/lib/clients/oauth/codex-fetch.ts` |
| `packages/agent-core/src/providers/subscriptions/flows.ts` | see file header |
| `packages/agent-core/src/providers/subscriptions/landing.ts` | see file header |
| `packages/agent-core/src/providers/subscriptions/oauth-util.ts` | `packages/browseros-agent/apps/server/src/lib/clients/oauth/token-manager.ts` |
| `packages/agent-core/src/providers/subscriptions/verify.ts` | `packages/ai/src/api/openai-codex-responses.ts` |
| `packages/agent-core/src/providers/test-connection.ts` | `packages/browseros-agent/apps/server/src/lib/clients/llm/test-provider.ts` |
| `packages/agent-core/src/replay/plan.ts` | `apps/claw-app/screens/replay/session-replay.ts` |
| `packages/agent-core/src/replay/recorder.ts` | see file header |
| `packages/agent-core/src/runtime/chunk-buffer.ts` | `apps/server/src/api/services/conversation-runs.ts` |
| `packages/agent-core/src/runtime/ledger.ts` | see file header |
| `packages/agent-core/src/runtime/output-spill.ts` | `packages/browseros-agent/packages/browser-mcp/src/tools/output-file.ts` |
| `packages/agent-core/src/runtime/run-manager.ts` | `apps/server/src/api/services/conversation-runs.ts` |
| `packages/agent-core/src/tools/act.ts` | `packages/browser-mcp/src/tools/act.ts` |
| `packages/agent-core/src/tools/format.ts` | see file header |
| `packages/agent-core/src/tools/navigate.ts` | `packages/browser-mcp/src/tools/navigate.ts` |
| `packages/agent-core/src/tools/observe.ts` | see file header |
| `packages/agent-core/src/tools/screenshot.ts` | `packages/browser-mcp/src/tools/screenshot.ts` |
| `packages/agent-core/src/tools/tabs.ts` | see file header |
| `packages/agent-core/src/tools/transfer.ts` | see file header |
| `packages/agent-core/test/acp/more-agents.test.ts` | see file header |
| `packages/agent-core/test/mcp/catalog-parity.test.ts` | `apps/server/src/api/services/klavis/catalog.ts` |
| `packages/agent-core/test/mcp/endpoint-security.test.ts` | see file header |
| `packages/agent-core/test/providers/ours-only.test.ts` | see file header |
| `packages/agent-core/test/providers/parity-real-shapes.test.ts` | see file header |
| `packages/agent-core/test/providers/subscriptions/chatgpt-reference.test.ts` | see file header |
| `packages/agent-core/test/providers/subscriptions/signin-truth.test.ts` | see file header |
| `scripts/agent-notices.mjs` | see file header |

### Packages bundled into the agent core (desktop/agent/agent-core.cjs)

100 packages (from the esbuild metafile of packages/agent-core). License texts ship in each package's own LICENSE file; the installer's resources include this list.

| Package | Version | License | Source |
|---|---|---|---|
| @ai-sdk/amazon-bedrock | 5.0.142 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/anthropic | 4.0.105 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/azure | 4.0.126 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/baseten | 2.1.71 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/cerebras | 3.0.93 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/deepseek | 3.0.87 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/fireworks | 3.0.96 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/gateway | 4.0.146 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/google | 4.0.121 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/google-vertex | 5.0.141 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/groq | 4.0.84 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/mistral | 4.0.87 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/openai | 4.0.118 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/openai-compatible | 3.0.92 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/provider | 4.0.38 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/provider-utils | 5.0.81 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/togetherai | 3.0.94 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/xai | 5.0.46 | Apache-2.0 | https://github.com/vercel/ai |
| @fast-csv/format | 4.3.5 | MIT | https://github.com/C2FO/fast-csv |
| @fast-csv/parse | 4.3.6 | MIT | https://github.com/C2FO/fast-csv |
| @hono/node-server | 2.1.8 | MIT | https://github.com/honojs/node-server |
| @modelcontextprotocol/sdk | 1.32.2 | MIT | https://github.com/modelcontextprotocol/typescript-sdk |
| @openrouter/ai-sdk-provider | 3.1.0 | Apache-2.0 | https://github.com/OpenRouterTeam/ai-sdk-provider |
| @smithy/core | 3.40.0 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript |
| @smithy/eventstream-codec | 4.5.2 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript |
| @smithy/types | 4.20.0 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript |
| @smithy/util-utf8 | 4.5.2 | Apache-2.0 | https://github.com/smithy-lang/smithy-typescript |
| @vercel/oidc | 3.2.0 | Apache-2.0 | https://github.com/vercel/vercel |
| @workflow/serde | 4.1.0 | Apache-2.0 | https://github.com/vercel/workflow |
| agent-base | 7.1.4 | MIT | https://github.com/TooTallNate/proxy-agents |
| ai | 7.0.173 | Apache-2.0 | https://github.com/vercel/ai |
| ajv | 8.20.0 | MIT | ajv-validator/ajv |
| ajv-formats | 3.0.1 | MIT | https://github.com/ajv-validator/ajv-formats |
| aws4fetch | 1.0.20 | MIT | https://github.com/mhart/aws4fetch |
| base64-js | 1.5.1 | MIT | git://github.com/beatgammit/base64-js |
| bignumber.js | 9.3.1 | MIT | https://github.com/MikeMcl/bignumber.js |
| buffer-equal-constant-time | 1.0.1 | BSD-3-Clause | git@github.com:goinstant/buffer-equal-constant-time |
| content-type | 1.0.5 | MIT | jshttp/content-type |
| core-util-is | 1.0.3 | MIT | git://github.com/isaacs/core-util-is |
| cross-spawn | 7.0.6 | MIT | git@github.com:moxystudio/node-cross-spawn |
| data-uri-to-buffer | 4.0.1 | MIT | git://github.com/TooTallNate/node-data-uri-to-buffer |
| dayjs | 1.11.23 | MIT | https://github.com/iamkun/dayjs |
| debug | 4.4.3 | MIT | git://github.com/debug-js/debug |
| docx | 9.15.4 | MIT | https://github.com/dolanmiu/docx |
| ecdsa-sig-formatter | 1.0.11 | Apache-2.0 | ssh://git@github.com/Brightspace/node-ecdsa-sig-formatter |
| eventsource-parser | 3.1.1 | MIT | ssh://git@github.com/rexxars/eventsource-parser |
| exceljs | 4.4.0 | MIT | https://github.com/exceljs/exceljs |
| extend | 3.0.2 | MIT | https://github.com/justmoon/node-extend |
| fast-csv | 4.3.6 | MIT | https://github.com/C2FO/fast-csv |
| fast-deep-equal | 3.1.3 | MIT | https://github.com/epoberezkin/fast-deep-equal |
| fast-uri | 3.1.9 | BSD-3-Clause | https://github.com/fastify/fast-uri |
| fetch-blob | 3.2.0 | MIT | https://github.com/node-fetch/fetch-blob |
| formdata-polyfill | 4.0.10 | MIT | https://jimmywarting@github.com/jimmywarting/FormData |
| gaxios | 8.3.3 | Apache-2.0 | https://github.com/googleapis/google-cloud-node |
| gcp-metadata | 9.2.3 | Apache-2.0 | https://github.com/googleapis/google-cloud-node |
| google-auth-library | 11.3.4 | Apache-2.0 | https://github.com/googleapis/google-cloud-node |
| google-logging-utils | 2.2.0 | Apache-2.0 | https://github.com/googleapis/google-cloud-node |
| hono | 4.13.18 | MIT | https://github.com/honojs/hono |
| https-proxy-agent | 7.0.6 | MIT | https://github.com/TooTallNate/proxy-agents |
| immediate | 3.0.6 | MIT | git://github.com/calvinmetcalf/immediate |
| inherits | 2.0.4 | ISC | git://github.com/isaacs/inherits |
| isexe | 2.0.0 | ISC | https://github.com/isaacs/isexe |
| json-bigint | 1.0.0 | MIT | git@github.com:sidorares/json-bigint |
| json-schema-traverse | 1.0.0 | MIT | https://github.com/epoberezkin/json-schema-traverse |
| jszip | 3.10.2 | (MIT OR GPL-3.0-or-later) | https://github.com/Stuk/jszip |
| jwa | 2.0.1 | MIT | git://github.com/brianloveswords/node-jwa |
| jws | 4.0.1 | MIT | git://github.com/brianloveswords/node-jws |
| lie | 3.3.0 | MIT | https://github.com/calvinmetcalf/lie |
| lodash.escaperegexp | 4.1.2 | MIT | lodash/lodash |
| lodash.groupby | 4.6.0 | MIT | lodash/lodash |
| lodash.isboolean | 3.0.3 | MIT | lodash/lodash |
| lodash.isequal | 4.5.0 | MIT | lodash/lodash |
| lodash.isfunction | 3.0.9 | MIT | lodash/lodash |
| lodash.isnil | 4.0.0 | MIT | lodash/lodash |
| lodash.isundefined | 3.0.1 | MIT | lodash/lodash |
| lodash.uniq | 4.5.0 | MIT | lodash/lodash |
| ms | 2.1.3 | MIT | vercel/ms |
| node-domexception | 1.0.0 | MIT | https://github.com/jimmywarting/node-domexception |
| node-fetch | 3.3.2 | MIT | https://github.com/node-fetch/node-fetch |
| pako | 1.0.11 | (MIT AND Zlib) | nodeca/pako |
| path-key | 3.1.1 | MIT | sindresorhus/path-key |
| pkce-challenge | 5.0.1 | MIT | https://github.com/crouchcd/pkce-challenge |
| pptxgenjs | 4.0.1 | MIT | https://github.com/gitbrent/PptxGenJS |
| process-nextick-args | 2.0.1 | MIT | https://github.com/calvinmetcalf/process-nextick-args |
| readable-stream | 3.6.2 | MIT | git://github.com/nodejs/readable-stream |
| safe-buffer | 5.2.1 | MIT | git://github.com/feross/safe-buffer |
| saxes | 5.0.1 | ISC | https://github.com/lddubeau/saxes |
| setimmediate | 1.0.5 | MIT | YuzuJS/setImmediate |
| shebang-command | 2.0.0 | MIT | kevva/shebang-command |
| shebang-regex | 3.0.0 | MIT | sindresorhus/shebang-regex |
| string_decoder | 1.3.0 | MIT | git://github.com/nodejs/string_decoder |
| tldts | 7.5.4 | MIT | ssh://git@github.com/remusao/tldts |
| unpdf | 2.2.1 | MIT | https://github.com/unjs/unpdf |
| util-deprecate | 1.0.2 | MIT | git://github.com/TooTallNate/util-deprecate |
| uuid | 8.3.2 | MIT | https://github.com/uuidjs/uuid |
| web-streams-polyfill | 3.3.3 | MIT | https://github.com/MattiasBuelens/web-streams-polyfill |
| which | 2.0.2 | ISC | git://github.com/isaacs/node-which |
| xmlchars | 2.2.0 | MIT | https://github.com/lddubeau/xmlchars |
| zod | 4.6.7 | MIT | https://github.com/colinhacks/zod |
| zod-to-json-schema | 3.25.2 | ISC | https://github.com/StefanTerdell/zod-to-json-schema |

### Packages in the agent panel and phone page (desktop/agent/panel, desktop/agent/phone)

29 production packages (npm ls --omit=dev --all in apps/agent-panel).

| Package | Version | License | Source |
|---|---|---|---|
| @ai-sdk/gateway | 4.0.146 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/mcp | 2.0.99 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/provider | 4.0.38 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/provider-utils | 5.0.81 | Apache-2.0 | https://github.com/vercel/ai |
| @ai-sdk/react | 4.0.177 | Apache-2.0 | https://github.com/vercel/ai |
| @noble/hashes | 2.4.0 | MIT | https://github.com/paulmillr/noble-hashes |
| @standard-schema/spec | 1.1.0 | MIT | https://github.com/standard-schema/standard-schema |
| @vercel/oidc | 3.2.0 | Apache-2.0 | https://github.com/vercel/vercel |
| @workflow/serde | 4.1.0 | Apache-2.0 | https://github.com/vercel/workflow |
| ai | 7.0.173 | Apache-2.0 | https://github.com/vercel/ai |
| cross-spawn | 7.0.6 | MIT | git@github.com:moxystudio/node-cross-spawn |
| dequal | 2.0.3 | MIT | lukeed/dequal |
| eventsource-parser | 3.1.1 | MIT | ssh://git@github.com/rexxars/eventsource-parser |
| isexe | 2.0.0 | ISC | https://github.com/isaacs/isexe |
| json-schema | 0.4.0 | (AFL-2.1 OR BSD-3-Clause) | http://github.com/kriszyp/json-schema |
| lucide-react | 0.468.0 | ISC | https://github.com/lucide-icons/lucide |
| path-key | 3.1.1 | MIT | sindresorhus/path-key |
| pkce-challenge | 5.0.1 | MIT | https://github.com/crouchcd/pkce-challenge |
| qrcode-generator | 2.0.4 | MIT | https://github.com/kazuhikoarase/qrcode-generator |
| react | 19.3.1 | MIT | https://github.com/react/react |
| react-dom | 19.3.1 | MIT | https://github.com/react/react |
| scheduler | 0.28.0 | MIT | https://github.com/react/react |
| shebang-command | 2.0.0 | MIT | kevva/shebang-command |
| shebang-regex | 3.0.0 | MIT | sindresorhus/shebang-regex |
| swr | 2.5.1 | MIT | github:vercel/swr |
| throttleit | 2.1.0 | MIT | sindresorhus/throttleit |
| use-sync-external-store | 1.7.0 | MIT | https://github.com/react/react |
| which | 2.0.2 | ISC | git://github.com/isaacs/node-which |
| zod | 4.6.7 | MIT | https://github.com/colinhacks/zod |

### Fonts and design

The panel uses the browser's own design tokens and system fonts; no web fonts are bundled.
<!-- agent-notices:end -->

## Engine-side page extraction and page walking (EXEC1)

`packages/agent-core/src/agent/page-extract.ts` and `packages/agent-core/src/runtime/extract-tools.ts` re-implement ideas from three open-source browser agents; no source was copied, each file header names its sources:

- **Skyvern** (AGPL-3.0, Copyright Skyvern AI, Inc.; https://github.com/Skyvern-AI/skyvern): `skyvern/forge/prompts/skyvern/extract-information.j2` (extraction as its own model call over a data schema, null for what the page does not show) and `task_v2.j2` "loop preference" (one loop over N items instead of N planner turns).
- **browser-use** (MIT, Copyright 2024 Gregor Zunic; https://github.com/browser-use/browser-use): the page loop with a checkpoint after every page, so a stop or a budget keeps what was done.
- **Stagehand** (MIT, Copyright 2024 Browserbase, Inc.; https://github.com/browserbase/stagehand): `extract(instruction, schema)` returns the data, never the page.


## AI model providers and model catalogue (I6, packages/agent-core/src/providers)

- **Official AI SDK provider packages** (Apache-2.0, https://github.com/vercel/ai; listed with versions in the bundled-packages table above): `@ai-sdk/azure`, `@ai-sdk/amazon-bedrock`, `@ai-sdk/google-vertex`, `@ai-sdk/mistral`, `@ai-sdk/groq`, `@ai-sdk/cerebras`, `@ai-sdk/togetherai`, `@ai-sdk/fireworks`, `@ai-sdk/baseten`, `@ai-sdk/deepseek`, `@ai-sdk/xai`, `@ai-sdk/gateway`, all exact-pinned and built on the same `@ai-sdk/provider` 4.0.38 / `@ai-sdk/provider-utils` 5.0.81 as the rest of the agent. Their own dependencies `google-auth-library` (Apache-2.0), `aws4fetch` (MIT) and `@smithy/*` (Apache-2.0) ship with them.
- **models.dev model catalogue** (MIT, Copyright 2025 models.dev, https://github.com/sst/models.dev): `packages/agent-core/src/providers/catalog-snapshot.json` is a trimmed, compact snapshot of https://models.dev/api.json (model names, context windows, vision / tool-calling flags, list prices) regenerated by `packages/agent-core/scripts/update-model-catalog.mjs`; the running app refreshes it from models.dev and caches it. The idea of a bundled models.dev snapshot follows BrowserOS `apps/app/lib/llm-providers/models-dev.ts` (AGPL-3.0-or-later); the implementation in `catalog.ts` is independent.
- **Provider preset table** (`providers/presets.ts`): the idea of a table of vendor endpoints behind a generic form follows BrowserOS `apps/app/lib/llm-providers/providerTemplates.ts` (commit a7e536e, AGPL-3.0-or-later) and the provider list of Aside (mechanism only, no code). Every base URL and auth scheme was checked against the vendor's own documentation on 16 Nov 2026; the entries that could not be confirmed are marked `verified: false` in the table and say so in the panel.

## Dangerous download file types (R101 FIXCLASSIFY, packages/agent-core/src/policy/download-file-types.ts)

- **Chromium** (BSD-3-Clause, Copyright 2016 The Chromium Authors; https://chromium.googlesource.com/chromium/src/, file `components/safe_browsing/content/resources/download_file_types/download_file_types.asciipb`, version_id 70, read 29 Nov 2026): the list of file extensions Chrome marks `DANGEROUS` / `ALLOW_ON_USER_GESTURE` is ported as a data table; the licence text is in the header of that source file.

## Agent reliability patterns (EXEC2, packages/agent-core/src/runtime, src/tools, src/providers)

- **Nanobrowser** (Apache-2.0, Copyright the Nanobrowser authors; https://github.com/nanobrowser/nanobrowser): the mechanisms of `src/agent/guards.ts` (repeat and no-effect nudges on the result that caused them, an error streak wrap-up), `src/agent/completion.ts` (verification debt: no success while the outcome of a state-changing action was never observed), `src/browser-control/core/interaction/evidence.ts` (one fixed word for what an action did) and `src/llm/stream.ts` (bounded retries with backoff and Retry-After) are re-implemented in TypeScript for Acira's own dispatcher, ledger and run manager (`runtime/loop-guards.ts`, `runtime/evidence.ts` (verification debt), `tools/act-evidence.ts`, `runtime/resume.ts`); each file's header names its source file. No file was copied; the license text is kept with the reference clone and applies to the adapted logic.
- **browser-use** (MIT, Copyright (c) 2024 Gregor Zunic; https://github.com/browser-use/browser-use): the idea of `ax.py` act/type result lines ("navigated", "page changed", "no change"), reading a typed field back ("field now shows X") and sending the last typed character as a real key event so autocompletes and date pickers react, plus the reliability rules of `agent/prompt.py`, are re-implemented in `tools/act-evidence.ts`, `cdp/input/input.ts` and `agent/prompt.ts` in Acira's own words.

## Agent search, context and verification patterns (EXEC3, packages/agent-core/src/tools, src/runtime, src/agent, src/providers)

- **Hermes Agent** (MIT, Copyright (c) 2025 Nous Research; https://github.com/NousResearch/hermes-agent): the request shapes and result parsing of the free public search endpoints of Exa, Parallel and Keenable (`plugins/web/keyless_mcp.py`: `_parse_mcp_body`, `_parse_exa_search_text`, `parallel_search_keyless`, `keenable_search_keyless`, and its failover rule for refusals and rate limits) are re-implemented in TypeScript in `tools/search.ts` (the keyless provider table); no key, no account, a refusal pauses the provider. The file header names the source files. No file was copied.
- **BrowserOS** (AGPL-3.0-or-later; https://github.com/browseros-ai/BrowserOS) and **Hermes Agent** (MIT, Copyright (c) 2025 Nous Research): the idea of keeping a long tool result in a per-agent output file with a short preview and a reader tool (BrowserOS `packages/browser-mcp/src/tools/output-file.ts`; Hermes `tools/tool_result_storage.py`: preview cut at the last line break, pointer, size, the reader tool itself never persisted) is re-implemented in `runtime/output-spill.ts` with Acira's own masking, run scoping and deletion. The file header names the sources.
- **Hermes Agent** (MIT, Copyright (c) 2025 Nous Research), continued: the way providers say "the request does not fit" (`agent/error_classifier.py` `_CONTEXT_OVERFLOW_PATTERNS`, only the specific phrases) and the rule that such an answer is compressed and retried instead of ending the task (`should_compress`; `agent/context_compressor.py`: the person's own turns and the head are protected, the middle goes first) are re-implemented in `providers/chat-error.ts`, `runtime/resume.ts`, `runtime/run-manager.ts` and `agent/compaction.ts`. No file was copied.
- **Skyvern** (AGPL-3.0-or-later; https://github.com/Skyvern-AI/skyvern), **browser-use** (MIT, Copyright (c) 2024 Gregor Zunic) and **Hermes Agent** (MIT, Copyright (c) 2025 Nous Research): the idea of checking a final answer against the task's required parts before it is delivered (Skyvern `complete_verify` / required sub-goals, browser-use `agent/judge.py`, Hermes `hermes_cli/goals.py` verdicts and turn limit) is re-implemented as a deterministic check in `runtime/answer-verifier.ts` (no model call, no tools). No file was copied.
- **Skyvern** (AGPL-3.0; https://github.com/Skyvern-AI/skyvern, commit 716b256437bce90b3c83c52a8a401dff6779b33e), VENDOR1 (25 Nov 2026): the page-side script `skyvern/webeye/scraper/domUtils.js` (interactable rules, element tree, dropdown / new-element observer, select options), the loading-indicator probe extracted from `skyvern/webeye/utils/page.py`, and the 12 original test scripts `tests/unit/test_*domutils*.js` and related are placed as FILES under `vendor/skyvern-dom/` (license text, `PROVENANCE.json` with SHA256, `PATCH.md` / `PATCH.json` listing the 26 patched lines of `domUtils.js`: no attribute written into the page, no overlay, no network request; the tests are byte for byte). `packages/agent-core/src/cdp/dom-probe-source.ts` and `cdp/dom-probe.ts` run it in an isolated world, read only. It replaces the re-typed `cdp/widget-markers.ts` (deleted) and the observer rules and loading probe that EXEC5a had typed into `cdp/list-watch.ts` and `cdp/settle.ts`.
- **Nanobrowser** (Apache-2.0, Copyright the Nanobrowser authors; https://github.com/nanobrowser/nanobrowser, commit 6c4c0802a3967cb25e82f1249fcd68e79614c75f), VENDOR2 (25 Nov 2026): `src/agent/guards.ts` (loop guards), `src/agent/completion.ts` (verification debt) and `src/agent/header.ts` (page header), with the two original test files that cover them (`completion.test.ts`, `request.test.ts`), are placed as FILES under `vendor/nanobrowser-agent/` (license text, `PROVENANCE.json` with SHA256, `PATCH.md` / `PATCH.json` listing the 21 changed lines: 12 header lines and 9 import paths; three small Acira shim files stand in for the modules they import). `packages/agent-core/src/runtime/step-verdicts.ts` maps the engine's step record to the shape these files read; `runtime/loop-guards.ts` and `runtime/evidence.ts` call them. It replaces the repeat-window, no-effect and error-streak rules and the debt rules that EXEC2 / JOB0 had typed in.
- **Hermes Agent** (MIT, Copyright (c) 2025 Nous Research), continued: the failure streak of one tool with changing arguments (hint, then stop with a partial result) and the stub for a repeated identical large read result (`agent/tool_guardrails.py`: `ToolCallGuardrailController`, `IDENTICAL_RESULT_STUB_MIN_CHARS`) are re-implemented in `runtime/loop-guards.ts` (`ToolGuards`) and wired in `runtime/dispatcher.ts`. No file was copied.
- **Nanobrowser** (Apache-2.0; https://github.com/nanobrowser/nanobrowser, commit 6c4c0802a3967cb25e82f1249fcd68e79614c75f), VENDOR3 (25 Nov 2026): the page-perception code (`src/browser-control/core/perception/*`: accessibility-tree and DOMSnapshot capture, outline, viewport window with position header, layout signals, masking, diff; `core/refs.ts`, `hash.ts`, `site.ts`, `text.ts`, `ports.ts` and the support files the original tests import) and its seven original test files (73 tests) with their recorded pages are placed as FILES under `packages/agent-core/vendor/nanobrowser-perception/`, byte for byte (no patch; license text, `PROVENANCE.json` with SHA256, `PATCH.md` / `PATCH.json` empty). `packages/agent-core/src/cdp/windowed/` implements the `CdpPort` / `TopologyPort` interfaces over Acira's own CDP session, masks values with Acira's own rules and maps the refs into Acira's own ref table; it is behind an internal switch that is off by default.

- **browser-use** (MIT, Copyright (c) 2024 Gregor Zunic; https://github.com/browser-use/browser-use), BU6 (R101, 25 Nov 2026): the structure-aware chunking of page text for the extraction request, ported line by line from `browser_use/dom/markdown_extractor.py` lines 146-191 (`_preprocess_markdown_content`: JSON / SPA-state blob removal, blank-line squeeze) and 194-548 (atomic blocks, greedy assembly with header-preferred splitting, overlap prefix, the table header carried into every continuation chunk) into `packages/agent-core/src/agent/markdown-chunks.ts`; the `find_elements` read tool ported from `browser_use/tools/service.py` lines 278-319, 342-355, 384-422 and 1344-1377 into `packages/agent-core/src/tools/find-elements.ts`; the `<already_collected>` hand-over idea of `service.py` lines 1085-1303 (wording and code are ours) in `agent/page-extract.ts`. Test cases ported as tables from `tests/ci/test_markdown_chunking.py`, `tests/ci/test_markdown_extractor.py` and `tests/ci/test_search_find.py` in `packages/agent-core/test/agent/markdown-chunks.test.ts` and `test/cdp/bu6-extract.chromium.test.ts`. Each file's header names its source lines; the MIT notice applies.
- **Hermes Agent** (MIT, Copyright (c) 2025 Nous Research; https://github.com/NousResearch/hermes-agent), HERMES-DATA: the provider-error knowledge of `agent/error_classifier.py` (the pattern tables for context overflow, rate limit and quota, overload, server errors, timeouts and connection errors, key / auth, billing, content filters, invalid requests, malformed tool calls, unknown models and cut streams, with the codes and regular expressions), of `agent/retry_utils.py` (the reset / retry-after grammars and wait caps), of `agent/tool_guardrails.py` (the tolerant, progress-reset and idempotent tool name sets), of `agent/think_scrubber.py` (the reasoning tag names), of `agent/turn_empty_response.py`, `agent/turn_recovery.py` and `agent/model_metadata.py` (the inline thinking regex, the stream-drop markers and the output-cap phrase groups) is copied verbatim, by `packages/agent-core/scripts/import-hermes-errors.mjs`, into the generated `packages/agent-core/src/providers/hermes-error-data.generated.ts` (its header names the commit and the SHA-256 of each source file). The staged classification (`providers/failure-classifier.ts`), the category-to-decision table (`providers/failure-decisions.ts`) and the one-time request repairs (`providers/request-repair.ts`: drop a setting the model does not know, lower a reply limit, join two user messages, strip schema keywords) are ported from the logic of `classify_api_error`, `recover_after_classification`, `_recover_format_errors` and `_clamp_to_affordable_budget` and re-written in TypeScript. Test cases ported as tables from `tests/agent/test_error_classifier*.py` (nine files) in `packages/agent-core/test/providers/hermes-classifier-cases.test.ts` and from `tests/tools/test_web_keyless_fallback.py` in `test/tools/search-hermes-fixtures.test.ts`; the MIT notice applies to the tables and cases.

- **use-stick-to-bottom** (MIT, Copyright (c) 2024 - present StackBlitz; https://github.com/stackblitz-labs/use-stick-to-bottom, commit 8d6a19a), LOG1 (14 Dec 2026): the transcript's follow rule in `apps/agent-panel/src/chat/follow.ts`, ported without the npm package (the near-bottom threshold of 70 px, the escape on an upward wheel, on a scroll event that goes up and on a text selection, and the ignoring of scroll events that our own scrolling or a resize caused). With the idea (not the code) of anchoring a just-sent message near the top of the view from browser-use desktop (`ChatTranscript.tsx`, MIT). The upstream MIT licence text (`LICENSE.txt` of that repository, Copyright (c) 2024 - present StackBlitz) applies to the ported logic.

<!-- browseros-mentions:begin -->
## Other files that name BrowserOS

These files name BrowserOS without being derived from its code: the browser lists people can bring their data from, comparisons with what BrowserOS offers, a catalog entry, a pointer to where an idea came from, licence and build texts. The files that carry BrowserOS code are the table above. Each row gives the line of the first mention and how many there are in the file.

| File | First line | Mentions |
|---|---|---|
| `apps/agent-panel/scripts/i18n-english-originals.json` | 770 | 9 |
| `apps/agent-panel/src/features/about/about.test.tsx` | 81 | 2 |
| `apps/agent-panel/src/features/import/import.test.tsx` | 238 | 1 |
| `apps/agent-panel/src/features/import/ImportSection.tsx` | 200 | 1 |
| `apps/agent-panel/src/features/import/model.ts` | 209 | 6 |
| `apps/agent-panel/src/features/integrations/IntegrationsSection.tsx` | 24 | 1 |
| `desktop/agent/browser-host.cjs` | 970 | 2 |
| `desktop/agent/vault-fill.cjs` | 1383 | 3 |
| `desktop/browser-services/import-search-engine.cjs` | 7 | 1 |
| `desktop/import-hub/chromium-data.cjs` | 6 | 2 |
| `desktop/import-hub/chromium-sessions.cjs` | 3 | 1 |
| `desktop/import-hub/importer.cjs` | 24 | 12 |
| `desktop/import-hub/index.cjs` | 4 | 1 |
| `desktop/import-hub/os-crypt.cjs` | 6 | 6 |
| `docs/launch/PUBLIC_SOURCE_BUILD.md` | 19 | 1 |
| `packages/agent-core/src/acp/host.ts` | 475 | 1 |
| `packages/agent-core/src/compose.ts` | 1988 | 1 |
| `packages/agent-core/src/mcp/config-writer.ts` | 476 | 3 |
| `packages/agent-core/src/mcp/connector-catalog.ts` | 210 | 3 |
| `packages/agent-core/src/mcp/integrations/hub.ts` | 212 | 1 |
| `packages/agent-core/src/mcp/ipc.ts` | 447 | 1 |
| `packages/agent-core/src/mcp/vendor/agent-mcp-manager/NOTICE.md` | 4 | 2 |
| `packages/agent-core/src/policy/lexicon.ts` | 136 | 1 |
| `packages/agent-core/src/policy/tags/rules-types.ts` | 59 | 1 |
| `packages/agent-core/src/providers/detect.ts` | 311 | 4 |
| `packages/agent-core/test/acp/policy.test.ts` | 23 | 1 |
| `packages/agent-core/test/mcp/config-writer-clients.test.ts` | 251 | 1 |
| `packages/agent-core/test/providers/preset-service.test.ts` | 391 | 1 |
| `packaging/legal/SOURCE.txt` | 11 | 1 |
| `scripts/export-public-source.mjs` | 30 | 1 |
| `scripts/package-agent.mjs` | 120 | 1 |
| `src/frost-preview.css` | 1041 | 1 |
| `src/i18n/ar.json` | 8680 | 9 |
| `src/i18n/de.json` | 8680 | 9 |
| `src/i18n/en.json` | 8680 | 9 |
| `src/i18n/es.json` | 8680 | 9 |
| `src/i18n/fr.json` | 8680 | 9 |
| `src/i18n/hi.json` | 8680 | 9 |
| `src/i18n/it.json` | 8680 | 9 |
| `src/i18n/ja.json` | 8680 | 9 |
| `src/i18n/ko.json` | 8680 | 9 |
| `src/i18n/pt-BR.json` | 8680 | 9 |
| `src/i18n/ru.json` | 8680 | 9 |
| `src/i18n/tr.json` | 8680 | 9 |
| `src/i18n/zh-CN.json` | 8680 | 9 |
<!-- browseros-mentions:end -->
