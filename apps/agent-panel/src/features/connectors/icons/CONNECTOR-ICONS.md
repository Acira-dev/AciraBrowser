# Connector logos: sources and licences

These marks are trademarks of their owners, shown only to identify the app a connector talks to.

Every `<catalogId>.svg` here is bundled in the app and is never loaded from the network at run time (no hot-linking, no favicon fetch, no icon address from a registry entry).
A brand logo is shown only for an entry of Acira's own verified catalog (see `../ConnectorLogo.tsx`); everything else gets a neutral monogram tile.

- Source: Simple Icons, npm package `simple-icons` 16.38.1, fetched at build time on 2026-11-24 from https://github.com/simple-icons/simple-icons (file `icons/<slug>.svg`; the brand colour is Simple Icons' own `hex` for that brand).
- Licence of the files: CC0 1.0 Universal (https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md). The trademarks themselves stay with their owners; the logo only names that owner's own service in a connector the person chose.
- Cleaning: the original `<title>` and `role` are dropped, the path data is untouched, `viewBox="0 0 24 24"` and `fill="#<brand hex>"` are set on the root, no script, no foreignObject, no external href, no raster. Each file is under 4 KB (checked by `packages/agent-core/test/mcp/connector-icons.test.ts`).
- Nothing comes from the Aside or Strawberry apps.

| catalog id | Simple Icons slug | brand hex | licence | fetched |
| --- | --- | --- | --- | --- |
| notion | notion | 000000 | CC0-1.0 | 2026-11-24 |
| linear | linear | 5E6AD2 | CC0-1.0 | 2026-11-24 |
| github | github | 181717 | CC0-1.0 | 2026-11-24 |
| atlassian | atlassian | 0052CC | CC0-1.0 | 2026-11-24 |
| hubspot | hubspot | FF7A59 | CC0-1.0 | 2026-11-24 |
| stripe | stripe | 635BFF | CC0-1.0 | 2026-11-24 |
| sentry | sentry | 362D59 | CC0-1.0 | 2026-11-24 |
| supabase | supabase | 3FCF8E | CC0-1.0 | 2026-11-24 |
| asana | asana | F06A6A | CC0-1.0 | 2026-11-24 |
| box | box | 0061D5 | CC0-1.0 | 2026-11-24 |
| clickup | clickup | 7B68EE | CC0-1.0 | 2026-11-24 |
| cloudflare | cloudflare | F38020 | CC0-1.0 | 2026-11-24 |
| figma | figma | F24E1E | CC0-1.0 | 2026-11-24 |
| intercom | intercom | 6AFDEF | CC0-1.0 | 2026-11-24 |
| mixpanel | mixpanel | 7856FF | CC0-1.0 | 2026-11-24 |
| neon | neon | 34D59A | CC0-1.0 | 2026-11-24 |
| resend | resend | 000000 | CC0-1.0 | 2026-11-24 |
| square | square | 3E4348 | CC0-1.0 | 2026-11-24 |
| vercel | vercel | 000000 | CC0-1.0 | 2026-11-24 |
| gmail | gmail | EA4335 | CC0-1.0 | 2026-11-24 |
| google-calendar | googlecalendar | 4285F4 | CC0-1.0 | 2026-11-24 |
| google-drive | googledrive | 4285F4 | CC0-1.0 | 2026-11-24 |
| google-docs | googledocs | 4285F4 | CC0-1.0 | 2026-11-24 |
| google-sheets | googlesheets | 34A853 | CC0-1.0 | 2026-11-24 |
| google-slides | googleslides | FBBC04 | CC0-1.0 | 2026-11-24 |
| airtable | airtable | 18BFFF | CC0-1.0 | 2026-11-24 |
| gitlab | gitlab | FC6D26 | CC0-1.0 | 2026-11-24 |
| postman | postman | FF6C37 | CC0-1.0 | 2026-11-24 |
| posthog | posthog | 000000 | CC0-1.0 | 2026-11-24 |
| webflow | webflow | 146EF5 | CC0-1.0 | 2026-11-24 |
| miro | miro | 050038 | CC0-1.0 | 2026-11-24 |
| cal-com | caldotcom | 292929 | CC0-1.0 | 2026-11-24 |
| wordpress | wordpress | 21759B | CC0-1.0 | 2026-11-24 |
| dropbox | dropbox | 0061FF | CC0-1.0 | 2026-11-24 |
| discord | discord | 5865F2 | CC0-1.0 | 2026-11-24 |
| zapier | zapier | FF4F00 | CC0-1.0 | 2026-11-24 |
| brex | brex | 212121 | CC0-1.0 | 2026-11-24 |
| xero | xero | 13B5EA | CC0-1.0 | 2026-11-24 |
| pagerduty | pagerduty | 06AC38 | CC0-1.0 | 2026-11-24 |
| netlify | netlify | 000000 | CC0-1.0 | 2026-11-24 |
| salesforce | salesforce | 00A1E0 | CC0-1.0 | 2026-11-24 |

## Official vendor marks (LOGOS2, 2026-11-24)

Taken from the vendor's own domain, under the vendor's own published brand rules, kept exactly as published (same shapes, same colours). Cleaning only: whitespace between tags removed; no script, no external address, a viewBox present. Nothing was redrawn or recoloured.

| catalog id | source | brand rules | rule relied on | fetched | note |
| --- | --- | --- | --- | --- | --- |
| attio | https://attio.com/brand/v1/attio-logomark.svg | https://attio.com/brand | "such as avatars, app icons, favicons, or logo grids" | 2026-11-24 | unmodified apart from cleaning |
| canva | https://www.canva.dev/assets/connect/Canva-logos.zip | https://www.canva.dev/docs/connect/guidelines/brand/ | "use the Icon logo exclusively for embedding Canva into your product's user interface" | 2026-11-24 | unmodified apart from cleaning |

- attio: file `logomark` of the vendor's brand page; its own rules say "Keep clear space around it, and do not warp, stretch, recolor, or redraw" (we do none of these). The mark is black, so the panel draws it in its own ink (mask) and it stays visible on dark.
- canva: file `svg/Canva Icon logo.svg` of the vendor's logo pack; the file is drawn with gradients, kept as published (the hygiene test allows gradients for this one file only, same-file references only, still under the 4 KB cap, so no size allow-list entry was needed). Canva's page is written for apps built on Canva Connect / Apps SDK and says to use the icon logo below 50 px, not to alter its colours and not to use it for another company's identity; we show it only on the Canva connector row, at its pinned address, as the icon of that app. Founder note: Canva's MCP usage policy asks partners to confirm brand compliance before a public launch; worth one line to Canva.

## Every connector shows its real logo (LOGOS3, 2026-11-24)

Founder's decision of 24 Nov 2026 (his decision and responsibility): every connector of our catalog shows its real logo, used only to identify the app the connector talks to. This replaces the "letter tile on purpose" for 13 of the 20 ids below; the notes about each vendor's brand rules further down are kept unchanged as the record of what was known when the earlier builders held back. The impersonation rule is unchanged: a brand logo only for an entry of our own verified catalog at its pinned address (see `../ConnectorLogo.tsx`); a directory entry, a pasted server or another address that is named "Slack" still gets the letter tile.

Sources: the vendor's own site where it serves a vector mark; Microsoft's own product icon files for the three Microsoft apps; otherwise an open icon set that carries the vendor's real mark (Iconify `logos` set, from the gilbarbara/logos collection, npm `@iconify-json/logos` 1.2.20, licence CC0-1.0; older Simple Icons releases, CC0-1.0). Shapes and official colours are kept exactly; cleaning only (comments, title, metadata, xlink namespace, whitespace, root width / height removed, viewBox set), details per brand below. A file over the 4 KB cap or with gradients / extra shape tags is named in the hygiene test's allow-list with its reason.

| catalog id | source | brand rules | rule relied on | fetched | note |
| --- | --- | --- | --- | --- | --- |
| slack | https://cdn.jsdelivr.net/npm/@iconify-json/logos@1.2.20/icons.json | https://slack.com/terms-of-service/slack-brand | "recorded: Don't distribute or otherwise make available our logos" | 2026-11-24 | unmodified apart from cleaning |
| monday | https://cdn.jsdelivr.net/npm/@iconify-json/logos@1.2.20/icons.json | https://monday.com/ | "recorded: brand pages answer 403 to automated reading" | 2026-11-24 | unmodified apart from cleaning |
| mercury | https://mercury.com/icon.svg | https://mercury.com/ | "recorded: no brand page on the vendor's own domain" | 2026-11-24 | unmodified apart from cleaning |
| fireflies | https://fireflies.ai/images/logo-full-color.svg | https://fireflies.ai/ | "recorded: no brand page on the vendor's own domain" | 2026-11-24 | unmodified apart from cleaning |
| zoominfo | https://www.zoominfo.com/logos/acquisitions/zoominfo/zoominfo-red-logomark.svg | https://www.zoominfo.com/ | "recorded: no brand page on the vendor's own domain" | 2026-11-24 | unmodified apart from cleaning |
| jam | https://framerusercontent.com/images/3zAY5a6TukbdTWkNAkTDO1Yqpc.svg | https://jam.dev/ | "recorded: no brand page on the vendor's own domain" | 2026-11-24 | unmodified apart from cleaning |
| mem0 | https://cdn.jsdelivr.net/npm/@iconify-json/logos@1.2.20/icons.json | https://mem0.ai/ | "recorded: no brand page on the vendor's own domain" | 2026-11-24 | unmodified apart from cleaning |
| composio | https://cdn.jsdelivr.net/npm/@iconify-json/logos@1.2.20/icons.json | https://composio.dev/ | "recorded: no brand page on the vendor's own domain" | 2026-11-24 | unmodified apart from cleaning |

- slack: icon `slack-icon` of the Iconify `logos` set (the four-colour hash mark in Slack's own colours #E01E5A #36C5F0 #2EB67D #ECB22E; slack.com serves only lockups / png). Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- salesforce: Simple Icons 15.22.0 `salesforce` (CC0-1.0; not in v16), the cloud, brand colour 00A1E0 (row in the first table). Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- monday: icon `monday-icon` of the Iconify `logos` set (three marks: #F62B54, #FFCC00, #00CA72; the green dot is an ellipse). monday.com answers HTTP 403 to automated reading and its icon CDN links answered 400 / 403, so the open set is the file source. Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- mercury: the vendor's own site icon, the `<link rel="icon" type="image/svg+xml">` file https://mercury.com/icon.svg; one outline path, 10 KB (per-file size exception); its dark-mode `<style>` block and `id` were dropped. The mark is near-black, so the panel draws it in its own ink. Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- fireflies: the vendor serves its mark only inside the lockup file https://fireflies.ai/images/logo-full-color.svg (symbol + wordmark; the site icon is a png). The 12 wordmark paths were dropped and the symbol's 8 shapes with their gradients are kept untouched, with the viewBox set to the symbol's own 48 x 48 box. 4.3 KB (per-file size exception). Founder: this is a crop of the vendor's lockup; say if you prefer the letter tile. Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- zoominfo: the vendor's own logomark https://www.zoominfo.com/logos/acquisitions/zoominfo/zoominfo-red-logomark.svg (red rounded square with the white Z; the copy under _next/static answered HTTP 500); the clip of the full 64 x 64 box around the two paths was dropped (it clips nothing). Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- jam: the vendor's own site icon (the light-scheme `<link rel="icon">` file of jam.dev), path only; viewBox 0 0 64 64 added from its width / height. Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- mem0: icon `mem0-icon` of the Iconify `logos` set (one colour #181818, drawn in the panel ink; 6 KB, per-file size exception); mem0.ai serves no vector site icon. Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.
- composio: icon `composio-icon` of the Iconify `logos` set (one path with no colour, drawn in the panel ink); composio.dev serves no vector site icon. Used to identify the app this connector talks to; founder's decision of 24 Nov 2026; trademark of its owner.

Kept as letter tile (5), after two attempts each; listed in `monograms.json`:
- ramp: the only vector on ramp.com / next.ramp.com is the wordmark lockup `ramp-logo.svg` (no separate symbol); the site icon exists only as ico / png; `/icon.svg` and `/logo.svg` answer the HTML page. Using the wordmark would break the vendor's rule recorded below and is unreadable at tile size.
- circleback: the vendor's `/logos/circleback.svg` embeds a raster image (29 KB) and its site icon is an ico; a raster inside an svg is not allowed here.
- granola: the vendor's `/favicon/favicon.svg` embeds a raster image (41 KB); the other svg files of the site are other brands.
- klavis: the vendor's site icon is a png only; no svg on the site or its docs (about 6 paths tried).
- pipedream: the vendor's `/assets/favicon.svg` embeds a raster image; the open set has only the full wordmark lockup (512 x 100) without the symbol; `/brand` and `/press` answer the site's ordinary page.

## Earlier record: why 20 ids were letter tiles (LOGOS2; 13 are superseded by the decision above)

## Monogram on purpose (20 minus the two above), listed in `monograms.json`

Each is kept as the neutral letter tile because the vendor's own rules (or their absence) do not let us bundle the mark. Checked 2026-11-24. A vendor that later publishes a clean official SVG and a rule that allows it can be added by dropping the file here and deleting the id from `monograms.json`.

- slack: rules https://slack.com/terms-of-service/slack-brand ("Don't distribute or otherwise make available our logos"); the logo files sit in Salesforce's brand folder and the page asks for a support request for any use not covered. Kept as letter tile; Slack's written OK is the way (https://slack.com/media-kit offers a support request).
- salesforce: https://brand.salesforce.com/ is public for the core logo artwork, but partner use needs credentials from a Salesforce marketing contact; no rule that allows showing it for an integration was found. Letter tile.
- monday: monday.com brand pages answer HTTP 403 to automated reading; its developer app-listing guidelines (search summary) say an app may not use another platform's trademark without a licence. Letter tile.
- ramp: the vendor media kit (assets.ramp.com media kit zip, README) publishes only the full wordmark-and-glyph lockup and says "Do not use the wordmark independently"; cropping the glyph would break that and the lockup is unreadable at tile size. Letter tile.
- mercury, fireflies, circleback, granola, zoominfo, jam: no brand or press page on the vendor's own domain (about 14 usual paths tried each; 404 or an unrelated page); search shows only third-party logo sites, which are not allowed here. Letter tile.
- mem0, composio, pipedream, klavis (gateways, last priority): no brand or press page found on the vendor's own domain (same probe). Letter tile.
