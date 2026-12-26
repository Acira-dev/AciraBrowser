// SPDX-License-Identifier: AGPL-3.0-only
// YouTube transcripts for `read` (AC-06). "Summarize this video" used to need blind clicks on "Show transcript". Here the watch page's
// own player data is asked for the caption track (ytInitialPlayerResponse / #movie_player.getPlayerResponse() -> captionTracks ->
// timedtext json3), with the page's InnerTube get_transcript endpoint as a second route, all through the page itself (same origin, the
// tab's cookies, the tab's consent state). Nothing on the page is clicked or changed. Without captions the video description is returned.

import type { PageSession } from './page-sessions'

export interface TranscriptRaw {
  title?: string
  author?: string
  lengthSeconds?: number
  description?: string
  isLive?: boolean
  /** Language codes with a caption track. */
  langs?: string[]
  chosen?: { lang: string; auto: boolean }
  via?: 'timedtext' | 'innertube' | 'panel' | 'none'
  /** [startMs, text] */
  segments?: Array<[number, string]>
  error?: string
}

export function isYouTubeWatchUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    if (!/^(www\.|m\.)?youtube\.com$/i.test(u.hostname)) return false
    if (u.pathname === '/watch') return u.searchParams.has('v')
    return /^\/(shorts|live)\/[\w-]{6,}/.test(u.pathname)
  } catch {
    return false
  }
}

function expression(lang: string | undefined): string {
  return `(async function(wantLang){
  var MAXSEG = 20000;
  function pageLang(){ return (document.documentElement.lang || navigator.language || 'en').slice(0,2).toLowerCase(); }
  try {
    var u0 = new URL(location.href);
    var vid = u0.searchParams.get('v') || ((location.pathname.match(/^\\/(?:shorts|live)\\/([\\w-]{6,})/)||[])[1]) || '';
    var pr = null;
    try { var pl = document.getElementById('movie_player'); if (pl && pl.getPlayerResponse) pr = pl.getPlayerResponse(); } catch (e) {}
    if (!pr || !pr.videoDetails || (vid && pr.videoDetails.videoId !== vid)) pr = window.ytInitialPlayerResponse || null;
    if (!pr || !pr.videoDetails || (vid && pr.videoDetails.videoId !== vid)) {
      // The SPA left stale globals: read the watch page's own HTML.
      var html = await (await fetch(location.href, {credentials:'include'})).text();
      var k = html.indexOf('ytInitialPlayerResponse = ');
      if (k >= 0) {
        var s = html.indexOf('{', k), depth = 0, inStr = false, esc = false, e2 = -1;
        for (var i = s; i < html.length; i++) {
          var c = html[i];
          if (inStr) { if (esc) esc = false; else if (c === '\\\\') esc = true; else if (c === '"') inStr = false; }
          else if (c === '"') inStr = true;
          else if (c === '{') depth++;
          else if (c === '}') { depth--; if (depth === 0) { e2 = i + 1; break; } }
        }
        if (e2 > 0) { try { pr = JSON.parse(html.slice(s, e2)); } catch (e) {} }
      }
    }
    if (!pr || !pr.videoDetails) return {error:'no player data on this page'};
    var vd = pr.videoDetails;
    var out = {title: vd.title, author: vd.author, lengthSeconds: Number(vd.lengthSeconds)||0, description: vd.shortDescription || '', isLive: !!vd.isLiveContent && !Number(vd.lengthSeconds), via:'none', segments:[]};
    var tr = pr.captions && pr.captions.playerCaptionsTracklistRenderer;
    var tracks = (tr && tr.captionTracks) || [];
    out.langs = tracks.map(function(t){ return t.languageCode + (t.kind === 'asr' ? ' (auto)' : ''); });
    var want = (wantLang || pageLang()).toLowerCase();
    var score = function(t){ var l = (t.languageCode||'').toLowerCase(); return (l === want ? 4 : l.slice(0,2) === want.slice(0,2) ? 3 : l.slice(0,2) === 'en' ? 1 : 0) * 2 + (t.kind === 'asr' ? 0 : 1); };
    var track = tracks.slice().sort(function(a,b){ return score(b) - score(a); })[0];
    if (track && track.baseUrl) {
      try {
        var tu = new URL(track.baseUrl, location.origin); tu.searchParams.set('fmt','json3');
        var body = await (await fetch(tu.href, {credentials:'include'})).text();
        if (body) {
          var j = JSON.parse(body);
          var segs = [];
          (j.events || []).forEach(function(ev){
            if (!ev.segs) return;
            var t = ev.segs.map(function(x){ return x.utf8 || ''; }).join('').replace(/\\s+/g, ' ').trim();
            if (t && segs.length < MAXSEG) segs.push([ev.tStartMs || 0, t]);
          });
          if (segs.length) { out.segments = segs; out.via = 'timedtext'; out.chosen = {lang: track.languageCode, auto: track.kind === 'asr'}; }
        }
      } catch (e) {}
    }
    if (!out.segments.length) {
      try {
        var data = window.ytInitialData ? JSON.stringify(window.ytInitialData) : '';
        var pm = /"getTranscriptEndpoint":\\{"params":"([^"]+)"/.exec(data);
        var cfg = window.ytcfg;
        var ctx = cfg && cfg.get ? cfg.get('INNERTUBE_CONTEXT') : null;
        var key = cfg && cfg.get ? cfg.get('INNERTUBE_API_KEY') : '';
        if (pm && ctx) {
          var rr = await fetch('/youtubei/v1/get_transcript?prettyPrint=false' + (key ? '&key=' + encodeURIComponent(key) : ''), {method:'POST', credentials:'include', headers:{'content-type':'application/json'}, body: JSON.stringify({context: ctx, params: pm[1]})});
          var jj = await rr.json();
          var panel = jj && jj.actions && jj.actions[0] && jj.actions[0].updateEngagementPanelAction;
          var init = panel && panel.content && panel.content.transcriptSearchPanelRenderer && panel.content.transcriptSearchPanelRenderer.body && panel.content.transcriptSearchPanelRenderer.body.transcriptSegmentListRenderer && panel.content.transcriptSearchPanelRenderer.body.transcriptSegmentListRenderer.initialSegments;
          var s2 = [];
          (init || []).forEach(function(it){
            var r = it.transcriptSegmentRenderer; if (!r) return;
            var t = ((r.snippet && r.snippet.runs) || []).map(function(x){ return x.text || ''; }).join('').replace(/\\s+/g, ' ').trim();
            if (t && s2.length < MAXSEG) s2.push([Number(r.startMs) || 0, t]);
          });
          if (s2.length) { out.segments = s2; out.via = 'innertube'; }
        }
      } catch (e) {}
    }
    if (!out.segments.length) {
      // The transcript panel is open (YouTube's own scripts loaded the segments, which direct requests cannot always do): read its text.
      try {
        // Two generations of YouTube markup: the current <transcript-segment-view-model> (timestamp div + attributed-string span, checked live)
        // and the older <ytd-transcript-segment-renderer> (.segment-timestamp / .segment-text).
        var els = document.querySelectorAll('transcript-segment-view-model, ytd-transcript-segment-renderer');
        var s3 = [];
        for (var q = 0; q < els.length && s3.length < MAXSEG; q++) {
          var el3 = els[q];
          var tsEl = el3.querySelector('.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp');
          var txEl = el3.querySelector('span[class*="ttributedString"], .yt-core-attributed-string, .segment-text');
          var tsTxt = tsEl ? (tsEl.textContent || '').trim() : '';
          var tx = txEl ? (txEl.textContent || '').replace(/\\s+/g, ' ').trim() : '';
          if (!tx) {
            // markup drifted: the segment's visible lines are "<m:ss>", "<spoken-out time label>", "<text>"
            var lines = (el3.innerText || '').split('\\n').map(function(l){ return l.trim(); }).filter(Boolean);
            if (lines.length && /^\\d+(:\\d\\d)+$/.test(lines[0])) { tsTxt = lines[0]; tx = lines.slice(/^\\d+ (second|minute|hour)/.test(lines[1] || '') ? 2 : 1).join(' '); }
          }
          if (!tx) continue;
          var parts = tsTxt.split(':').map(Number), ms = 0;
          for (var z = 0; z < parts.length; z++) ms = ms * 60 + (parts[z] || 0);
          s3.push([ms * 1000, tx]);
        }
        if (s3.length) { out.segments = s3; out.via = 'panel'; }
      } catch (e) {}
    }
    return out;
  } catch (e) { return {error: String(e && e.message || e)}; }
})(${JSON.stringify(lang ?? '')})`
}

export async function fetchYouTubeTranscript(page: PageSession, lang?: string): Promise<TranscriptRaw> {
  const r = await page.api.Runtime.evaluate({ expression: expression(lang), awaitPromise: true, returnByValue: true })
  if (r?.exceptionDetails) return { error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'transcript lookup failed' }
  const v = r?.result?.value
  return v && typeof v === 'object' ? (v as TranscriptRaw) : { error: 'no answer from the page' }
}

export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

/** Joins consecutive caption lines into ~30 s paragraphs, each starting with its timestamp: a readable, citable transcript at about a third of the tokens. */
export function formatTranscript(raw: TranscriptRaw, opts: { chunkMs?: number } = {}): string {
  const chunkMs = opts.chunkMs ?? 30_000
  const head = [
    `YouTube video: ${raw.title ?? '(untitled)'}${raw.author ? ` - ${raw.author}` : ''}${raw.lengthSeconds ? ` (${formatTimestamp(raw.lengthSeconds * 1000)})` : ''}`,
  ]
  const segs = raw.segments ?? []
  if (segs.length === 0) {
    const desc = (raw.description ?? '').trim()
    head.push(
      raw.isLive
        ? 'No transcript: this is a live stream (captions are not available until it ends).'
        : raw.langs && raw.langs.length
          ? `Captions exist (${raw.langs.join(', ')}) but YouTube would not hand them over directly. To get the spoken text, open YouTube's own transcript panel with two clicks (verified live): act click the button named "more" in the description under the video (find it with grep over "ax"), then the "Show transcript" button that appears; wait a couple of seconds and call read again with format "transcript". If the panel stays empty, say the transcript is not available and answer from the description and chapters below.`
          : 'No transcript: this video has no captions.',
    )
    if (desc) head.push(`Video description:\n${desc.length > 4000 ? `${desc.slice(0, 4000)}…` : desc}`)
    return head.join('\n')
  }
  head.push(
    `Transcript (${raw.chosen ? `${raw.chosen.lang}${raw.chosen.auto ? ', auto-generated' : ''}` : 'captions'}${raw.langs && raw.langs.length > 1 ? `; other languages: ${raw.langs.join(', ')}` : ''}), ${segs.length} caption lines, timestamps are m:ss from the start:`,
  )
  const lines: string[] = []
  let start = -1
  let buf: string[] = []
  const flush = (): void => {
    if (buf.length) lines.push(`[${formatTimestamp(start)}] ${buf.join(' ')}`)
    buf = []
  }
  for (const [ms, text] of segs) {
    if (start < 0 || ms - start >= chunkMs) {
      flush()
      start = ms
    }
    buf.push(text)
  }
  flush()
  return `${head.join('\n')}\n${lines.join('\n')}`
}
