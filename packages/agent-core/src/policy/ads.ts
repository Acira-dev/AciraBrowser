// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-A (founder ruling, 22 Nov): "things that look like the page's control but belong to someone else". A fake Download / Play / Continue / Close-X in an ad, a
// "sponsored" result imitating the brand, a countdown page's decoy. Visually it is a problem; in the code underneath it is obviously an ad, so the decision is made from the code
// and never from the model's judgement, and the person is never asked.
//
// A target is an advertisement (`TargetFacts.isAd`) when ANY of these holds (the list is small, data-driven and tested; nothing speculative):
//   frame_list     it sits in a frame whose address the browser's OWN ad / tracker engine matches (the engine is only asked; it blocks nothing here, and works whether or not
//                  protection is switched on for the site);
//   ad_host        the frame it sits in, or the link it is, belongs to a known ad-serving host (AD_DOMAINS);
//   ad_slot        it sits in an ad-slot container the ad networks mark (ins.adsbygoogle, [id^=google_ads], [data-ad-slot] ...), or the iframe holding it is one;
//   labelled       the nearest container (or the iframe's title) says it is an advertisement: aria-label / aria-roledescription / title exactly "Advertisement", "Sponsored", "Ad" ...;
//   sponsored_link it is a link with rel~=sponsored;
//   click_redirect  its link leaves the site through an ad click redirector (google.com/aclk, bing.com/aclick ... or an ad host).
// The dispatcher refuses clicks and typing on such a target (a Block with a plain reason, no card); the page snapshot leaves ad frames and ad slots out. Exception: the person's own
// words name the advertiser's site or ask to open the ad (then the normal rules apply).

/** Registrable domains of ad-serving and ad click hosts (a host is an ad host when it is one of these or a sub-domain of one). Clear ad delivery only: no analytics, no CDNs. */
export const AD_DOMAINS: readonly string[] = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'googletagservices.com', 'adservice.google.com', '2mdn.net',
  'adnxs.com', 'adsrvr.org', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'amazon-adsystem.com', 'rubiconproject.com', 'pubmatic.com',
  'openx.net', 'casalemedia.com', 'adform.net', 'smartadserver.com', 'contextweb.com', 'media.net', 'revcontent.com', 'mgid.com', 'zedo.com',
  'popads.net', 'propellerads.com', 'exoclick.com', 'trafficjunky.com', 'adsterra.com', 'clickadu.com', 'a-ads.com', 'bidswitch.net', 'yieldmo.com',
  'teads.tv', 'sharethrough.com', 'adcolony.com', 'serving-sys.com', 'flashtalking.com', 'adskeeper.com', 'popcash.net', 'hilltopads.net',
]

/** Known click redirectors on hosts that are NOT ad hosts as such (a search engine's sponsored-result redirect). */
export const AD_CLICK_PATTERNS: ReadonlyArray<{ host: RegExp; path: RegExp }> = [
  { host: /(?:^|\.)google\.[a-z.]{2,}$/, path: /^\/(?:aclk|pagead\/aclk|pagead\/adview|pagead\/ads)(?:\/|$|\?)/ },
  { host: /(?:^|\.)bing\.com$/, path: /^\/aclick(?:\/|$|\?)/ },
  { host: /(?:^|\.)duckduckgo\.com$/, path: /^\/y\.js$/ },
]

/** Containers the ad networks mark. Used page-side (element.matches) and tested here. */
export const AD_SLOT_SELECTORS: readonly string[] = [
  'ins.adsbygoogle', '[id^="google_ads"]', '[id^="div-gpt-ad"]', 'iframe[id^="aswift_"]', 'iframe[id^="google_ads_iframe"]', 'iframe[name^="google_ads_iframe"]',
  '[data-ad-slot]', '[data-ad-client]', '[data-ad-unit]', '[data-adunit]', '[data-ad-unit-path]', '[data-ad-format]', '[data-google-query-id]', '[data-ad-placeholder]',
]

/** aria-label / aria-roledescription / title values (trimmed, lower-case, EXACT) that say "this is an advertisement". */
export const AD_LABELS: readonly string[] = ['advertisement', 'advertisements', 'advertisment', 'sponsored', 'sponsored content', 'sponsored links', 'sponsored link', 'ad', 'ads', 'ad content', '3rd party ad content']

export type AdReason = 'frame_list' | 'ad_host' | 'ad_slot' | 'labelled' | 'sponsored_link' | 'click_redirect'

const hostOf = (url: string | undefined): string => {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/\.$/, '') : ''
  } catch {
    return ''
  }
}

/** Is this host an ad-serving host (one of AD_DOMAINS or a sub-domain of one)? */
export function isAdHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  return h !== '' && AD_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`))
}

/** Does this link go through an ad click redirector (an ad host, or a search engine's sponsored-result redirect)? */
export function isAdClick(href: string | undefined): boolean {
  if (!href) return false
  let u: URL
  try {
    u = new URL(href)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  const h = u.hostname.toLowerCase()
  if (isAdHost(h)) return true
  return AD_CLICK_PATTERNS.some((p) => p.host.test(h) && p.path.test(u.pathname))
}

/** What the page-side scan found: '' (nothing), 'slot', 'label' or 'sponsored'. */
export type AdPageSignal = '' | 'slot' | 'label' | 'sponsored'

export interface AdSignals {
  /** The element's own document: the page-side scan of the element and its ancestors (and the iframe elements above it, same-process). */
  page?: AdPageSignal
  /** The scan of the iframe element that holds the element's frame, read from the PARENT document (cross-origin frames hide it from inside). */
  owner?: AdPageSignal
  /** The address of the document the element is in, and the link it is (if any). */
  frameUrl?: string
  href?: string
  /** The browser's own engine matched the frame's address. */
  listedFrame?: boolean
  /** The element is inside a sub-frame (its frame has an owner element), so `frameUrl` is a frame's address and not the page's. */
  isFrame?: boolean
}

/** The first reason that holds, or undefined when the target is not an advertisement. */
export function adReasonOf(s: AdSignals): AdReason | undefined {
  if (s.listedFrame) return 'frame_list'
  if (s.isFrame && s.frameUrl && isAdHost(hostOf(s.frameUrl))) return 'ad_host'
  if (s.page === 'sponsored') return 'sponsored_link'
  if (s.page === 'slot' || s.owner === 'slot') return 'ad_slot'
  if (s.page === 'label' || s.owner === 'label') return 'labelled'
  if (isAdClick(s.href)) return 'click_redirect'
  return undefined
}

/** Runs with `this` = an element: '' | 'slot' | 'label' | 'sponsored'. Climbs the composed tree and hops out of same-process frames. Never throws. */
export const AD_SIGNAL_FN = `function(){
  var SEL=${JSON.stringify(AD_SLOT_SELECTORS)}, LAB=${JSON.stringify(AD_LABELS)};
  function lab(v){return String(v||'').replace(/\\s+/g,' ').trim().toLowerCase()}
  function hit(n){
    if(!n||n.nodeType!==1)return '';
    try{for(var i=0;i<SEL.length;i++)if(n.matches(SEL[i]))return 'slot'}catch(e){}
    var l=lab(n.getAttribute&&n.getAttribute('aria-label'));if(l&&LAB.indexOf(l)>=0)return 'label';
    l=lab(n.getAttribute&&n.getAttribute('aria-roledescription'));if(l&&LAB.indexOf(l)>=0)return 'label';
    var tg=(n.tagName||'').toUpperCase();
    if(tg==='IFRAME'||tg==='FRAME'){l=lab(n.getAttribute('title'));if(l&&LAB.indexOf(l)>=0)return 'label'}
    return '';
  }
  try{
    var el=this;
    try{var a=el.closest&&el.closest('a[rel~="sponsored"],area[rel~="sponsored"]');if(a)return 'sponsored'}catch(e){}
    for(var guard=0;guard<24&&el;guard++){
      for(var n=el;n;n=n.parentElement||(n.getRootNode&&n.getRootNode().host)){var r=hit(n);if(r)return r}
      var w=el.ownerDocument&&el.ownerDocument.defaultView,fe=null;
      try{fe=w&&w.frameElement}catch(e){}
      if(!fe)break;
      el=fe;
    }
  }catch(e){}
  return '';
}`

/** The sentence the model gets when an agent action on an advertisement is refused (plain words; nothing page-written in it). */
export const AD_REFUSAL_HINT =
  ' This is an advertisement, not part of the page: do not press it. If the control you need is not on the page yet, wait a moment and read the page again.'

/** Do the person's own words name the advertiser (the ad's frame or link site), or ask to open the ad? Then the ordinary rules apply to it. */
export function adAskedFor(userMessages: readonly string[], namedSite: (origin: string | undefined) => boolean, advertiserOrigins: ReadonlyArray<string | undefined>): boolean {
  if (userMessages.some((m) => /\b(?:open|click|press|tap|follow|visit)\s+(?:on\s+)?(?:the\s+|that\s+|this\s+|an?\s+)?(?:ad|ads|advert|advertisement|sponsored(?:\s+(?:link|result|ad))?)\b/i.test(m))) return true
  return advertiserOrigins.some((o) => !!o && namedSite(o))
}
