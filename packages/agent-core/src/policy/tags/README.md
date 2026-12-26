# Step reading split: matcher (device) and rules (tags only)

R101 GUARD TAGS1. `classifyDetailed(facts)` is now

```
const { structural, tags, deviceOnly } = readStep(facts, ctx)   // matcher.ts (device only)
return classifyFromTags(structural, tags, deviceOnly)           // rules.ts (no words)
```

and returns exactly what the one-piece classifier returned (class, tier, flags, `why`). `test/policy/fixtures/classify-old.ts` is the frozen copy of the old
classifier (test only; keep it until the server move is done); `test/policy/tags-equality.test.ts` compares both on 30,468 recorded inputs (every input the
existing test suite feeds the classifier, `fixtures/recorded-inputs.jsonl.gz`), on every lexicon word in 7 shapes, and on 9,000 seeded generated inputs. Zero differences.

| file | role | words? |
|---|---|---|
| `tag-ids.ts` | stable ids (FNV-1a of the list NAME, 20 bits, never position), class / enum vocabularies | none |
| `types.ts`, `rules-types.ts` | wire types, `Classification`, `TIER_OF` | none |
| `rules.ts` | `classifyFromTags(structural, tags)`: order, suppressors, context raising, token-count gates | none (lint test) |
| `lists.ts` | every list / token set registered under its tag id; one index; `matchBag(tokens)` | yes, DEVICE ONLY |
| `matcher.ts` | `readStep`: builds `StructuralFacts`, `TagBag`, `DeviceOnlyWhy` | yes, DEVICE ONLY |
| `wire.ts` | `wireOf(structural)`: the structural facts minus every device-only string | none |

## Wire shape (what a server may receive)

### `TagBag` (numbers and booleans only; a test walks it and fails on any string)

```
TagBag { target?: TargetTags, entry?: EntryTags, fields: [{target: TargetTags, entry: EntryTags}], press?: {empty, space, key: EntryTags},
         connectorSecret: 0|1|2, navSide: classId|0 }
TargetTags {
  name, na, naa, form, page, nearby, nfp, nbf, nbfp, fp, nf: BagTags      // bags: name; name+aria; name+aria+name-attr+id; form-action path words; page path words; nearby text;
                                                                         // merges: name+form+page, nearby+form, nearby+form+page, form+page, name+form
  nsub: BagTags | null                                                   // the name without its "subscribe" tokens (only when it has one)
  nameHasAt, oauthPage, signOutForm, isRecipient, siteAssistant, codeField, loginPage: boolean
  optIn: id | 0                                                          // OPTIN_KINDS (our own enum)
  consequential, commitment: classId | 0 ; consequentialKind, commitmentKind: id | 0
  assentButton, assentSubmit: ASSENT_KINDS id | 0                        // as a plain control / as a form submit
  bulk, bulkAll, permanent: boolean ; bulkCount, selectedCount: number   // the five numeric flags of the spec: selected count (selectedCount, bulkCount),
                                                                         // has at-sign (nameHasAt), digit-aware step label (BagTags.nd + flag.*), amount (inside `commitment`)
  linkSide: classId | 0                                                  // side effect of the link / form address
}
BagTags { n: token count, nd: tokens that are not only digits, ctx: distinct checkout-context tokens (nbfp only), hits: sorted tag ids }
EntryTags { secret: 0|1|2, authUrl, atOrDigit, identifier, lineBreak, isUnchecked, codeish: boolean, assistantCls: classId|0, assistantAssent: 0|1 }
```

`hits` holds the ids of: the lexicon lists (26), the lists that sat inside lexicon.ts / classify.ts (7), variants of the FIRST hit of a list (`purchase.strong~order`,
`highStakes~cancel`, `highStakes~order`, `*.strong~phrase`), token sets (`set.*`, 25) and flags over the whole bag (`flag.allGenericStep`, `flag.allStepTok`,
`flag.allStepPath`, `flag.allSearchLabelOk`: the "digit-aware" step-label flags). Ids are in `tag-ids.ts` (`TAG_NAMES`); the names are our vocabulary, not page text.

The objects are LAZY: every field is computed the first time the rules (or a serialiser) read it; `JSON.stringify` forces all of them, so what is sent is complete.
(This is what keeps the new path at about 1.2 times the old one: a plain button needs its name and nothing about its form.)

### `StructuralFacts` (no page words)

kind, effect, `readKind`, `ctx` (`verbatim`, `signedIn`; `scopeOrigins` stays on the device), `dialog` (none/accept/dismiss), `connectorMode`, connector `{readOnlyHint, argShape}`,
`fileWrite.folder`, `vault {part, kind}`, `toolMentionsCard`, `anyFieldPayment`, `keys` (the key chord string the model asked for), and per control `TargetStruct`: role, tagName, inputType,
isTextEntry, isCredentialField, isPaymentField, isOtpField, breakMethod, downloadAttr, resolved, hasFormAction, formMethod, pageShape, navigableHref, plus the classified ADDRESSES
(`link`, `formUrl`, `nav`, `download`: an address verdict = class + yes/no flags; see `wire.ts`). Address classification (scheme, private network, redirect unwrapping, same-site, in scope, data in the
query) reads no word list, so it stays structural. `role` / `tagName` / `inputType` are page-supplied strings of a small vocabulary (not free text).

### Sizes (JSON bytes, `wireOf(structural)` + `tags`, 20 typical controls; `test/policy/tags-sizes.test.ts` prints them)

```
button "Add to cart"                     structural   301  tags  1481  total  1782
submit "Place order" (POST form)         structural   408  tags  1742  total  2150
button "Pay now" with saved card         structural   301  tags  1456  total  1757
button "Delete account"                  structural   301  tags  1360  total  1661
button "Continue" on checkout step       structural   384  tags  1355  total  1739
link "Order history"                     structural   361  tags  1500  total  1861
link "Unsubscribe"                       structural   367  tags  1193  total  1560
checkbox "Send me offers"                structural   325  tags  1262  total  1587
type into search box                     structural   342  tags  1360  total  1702
type e-mail address                      structural   319  tags  1190  total  1509
type password                            structural   341  tags  1190  total  1531
fill 3 fields (address form)             structural   667  tags  3397  total  4064
press Enter in a search field            structural   422  tags  1965  total  2387
press Control+a                          structural   337  tags  1730  total  2067
navigate in scope                        structural   212  tags    45  total   257
navigate to a new site                   structural   218  tags    45  total   263
download a PDF                           structural   221  tags    45  total   266
button "Send" (mail composer)            structural   298  tags  1243  total  1541
"Select all 4,212 conversations"         structural   301  tags  1080  total  1381
unnamed icon button                      structural   301  tags  1222  total  1523
mean 1629 bytes
```

Most of the tag bytes are the empty bags (`{"n":0,"nd":0,"ctx":0,"hits":[]}` x 11) and key names; a sparse / short-key encoding would be about a third of this (not done: the shape is the contract first).

## DEVICE-ONLY side channel (`DeviceOnlyWhy`)

The matched words and a few device strings that the rules put into the OUTPUT (`Classification`). Nothing here is in a `TagBag`:

- `why` text with the matched word: `lexicon.<class>:<word>` (strong match), `lexicon.legal_assent:<word>`, `lexicon.<kind>:<word>` (consequential / commitment), `context.<class>:<word>`,
  `form_action.<class>:<word>`, `composer:<word>`, `composer.public:<word>`, `newline.chat_composer[.public][.chord]:<word>` (a token of the label / form / nearby text), `bulk.<verb>`,
  `assistant.instruction:<verb>`.
- flags that carry such a word: `bulk.verb`, `assistant.verb`.
- strings that come from addresses and facts: `destinationOrigin`, `embeddedSite`, `redirectVia`, `uploadPaths`, the file extension inside `link.download[.exec]:<ext>` / `download[.exec]:<ext>`, the scheme in
  `scheme.<proto>` / `nav.view_<proto>`, `press.bare_chord:<key>` / `press.bare_key:<key>` / `press.key:<key>`, the redirect chain in `nav.redirect:<why>`.
  (Another builder replaces `why` with a typed reason; these are the places to change.)

## Parts that still need words on the device

The MATCHER still reads these with their own word data / patterns (their RESULT travels as a number in the tag bag; their words and patterns are not in the rules):

1. the lexicon lists and the lists that sat inline in `lexicon.ts` / `classify.ts` (`lists.ts`): matched in one pass per bag.
2. `assent.ts` (legal assent kind: terms / e-sign / account / subscription; cookie banner, negation, recurring-price patterns, e-sign sites) -> `assentButton`, `assentSubmit`.
3. `bulk.ts` (bulk verbs, "all", the `SELECT_PREFIX` / CJK "selected" patterns, number reading) -> `bulk*`, `selectedCount`, `permanent`.
4. `commitment.ts` (money / code / wipe / unlink / security / grant / share / subscribe / send kinds; amount and ticker patterns; money-page gate) -> `commitment`, `commitmentKind`.
5. `consequential.ts` (download / install / upload / member / role / connect / key) -> `consequential`, `consequentialKind`.
6. `optin.ts` (English regexes) -> `optIn`. `site-assistant.ts` (assistant words, 6 regexes, verb lists) -> `siteAssistant`, `assistantCls`. `recipients.ts` -> `isRecipient`.
7. `identifiers.ts` (government id / bank / wallet / payee shapes and label words), `device-code.ts` (code field words, device-login pages, auth params), `redaction.ts` (card / key shapes), `otp` flags are structural.
8. address verbs: `hrefSideEffect` (+ `quarantine/egress-decision.stateChangingVerbs`, the unsubscribe / delete / pay / send / buy word sets, sign-out) -> `linkSide`, `navSide`, `signOutForm`; `isOAuthPage` -> `oauthPage`.
9. address structure (`urls.ts`, `redirect.ts`, `egress.ts`, `site-identity.ts`): reads no word list; stays on the device only because the page's own URLs and the task scope are device data.

What the rules decide from tags alone: which class wins (`COMMIT_ORDER`), suppressors (preview / filter / dismiss, noun "order", phrase exceptions), context raising (generic label near checkout / destructive words), token-count gates
(generic label <= 3, finalizer <= 4, account switch <= 8, decline <= 6, subscription choice <= 14, address / payment change <= 8, assent / subscribe label caps), checkout step vs commit shape, composer / chat newline,
search forms, cart, OAuth, form POST / cross-origin, keys, typing, fills (including `alsoClasses`), credentials / payment floors.

## Notes

- `rules.ts` imports only `../../contracts`, `./rules-types`, `./tag-ids`, `./types` (`test/policy/tags-lint.test.ts`); `BULK_ASK_COUNT_RULE` repeats `bulk.ts BULK_ASK_COUNT` (a test keeps them equal).
- Facts without a `role` (the type requires one): the device readings that would have thrown in the old code are guarded; the old code threw only when it reached them. No real input differs.
- Regenerating `fixtures/recorded-inputs.jsonl.gz`: temporarily log `JSON.stringify({f, ctx})` in `classifyDetailed`, run the suite, de-duplicate the lines, gzip.
