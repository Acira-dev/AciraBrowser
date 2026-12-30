'use strict';

// Sign-in codes from an open inbox (15.1; the island shows one with a Copy button for a minute). OFF until it is switched on (Settings › Tabs › "Codes from your mail"), and then as little as it can be:
//   - only pages of five mail services, only those that are open anyway, never in a private or Tor window and never in a private, Tor or person-only tab; nothing is fetched, no message is opened, nothing in the page is touched;
//   - a script in a world of its own (the page cannot see it) looks at the rows at the top of the message list. What is there when it starts is known, not news. A row that comes in on top, unread, above rows that
//     were there before, is answered to main ONLY when it has something that looks like a code in it. Every other row never leaves the page;
//   - here the text is read once (`codeIn`): the code has to stand near a word like code, verification or sign-in. The code, who sent it and the host go to the interface; the text is dropped;
//   - never logged, never saved, never in the browser's state (which the AI agent can read); the interface drops it after a minute or once it is copied.
const WORLD = 2124;
const HOSTS = Object.freeze({
  'mail.google.com': { rows: 'tr.zA', from: '.yW span[name],.yW span[email]', unread: '.zE' },
  'outlook.live.com': { rows: '[data-convid],[role="option"][aria-label]', from: 'span[title*="@"]', unread: '' },
  'outlook.office.com': { rows: '[data-convid],[role="option"][aria-label]', from: 'span[title*="@"]', unread: '' },
  'outlook.office365.com': { rows: '[data-convid],[role="option"][aria-label]', from: 'span[title*="@"]', unread: '' },
  'outlook.cloud.microsoft': { rows: '[data-convid],[role="option"][aria-label]', from: 'span[title*="@"]', unread: '' },
  'mail.yahoo.com': { rows: 'a[data-test-id="message-list-item"],li [data-test-id="message-list-item"]', from: '[data-test-id="senders"],[data-test-id="message-from"]', unread: '' },
  'mail.proton.me': { rows: '[data-testid^="message-item:"]', from: '[data-testid="message-column:sender-address"],[data-testid="message-row:sender-address"]', unread: '.unread' },
  'www.icloud.com': { rows: '.thread-list-item,[role="listitem"][aria-label]', from: '.thread-participants', unread: '' },
});
/** A page's host when it is one of them, over https. */
function mailHost(url, hosts = HOSTS) { try { const parsed = new URL(url); return (parsed.protocol === 'https:') && Object.hasOwn(hosts, parsed.hostname) && (parsed.hostname !== 'www.icloud.com' || /^\/mail(\/|$)/.test(parsed.pathname)) ? parsed.hostname : ''; } catch { return ''; } }

// ── What a code looks like, and the words it has to stand near (13 languages) ──
const LETTER = String.raw`\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}`;   // written with spaces between words; in Japanese, Chinese and Korean a code may touch the words
const SHAPE = String.raw`(?<![${LETTER}\d.,/#+\u20ac$\u00a3\u00a5-]|\d:)(?:[A-Z]{1,3}-\d{4,8}|\d{3}[ \u00a0-]\d{3}|\d{4,8}|(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,8})(?![${LETTER}\d%\u20ac$\u00a3\u00a5]|[.:/-]\d|,\d{3})`;   // the euro, pound and yen signs as escapes: the release bundle is plain ASCII, and a raw template cannot be rewritten for it
const WORDS = ['code', 'codes', 'verification', 'verify', 'sign-in', 'sign in', 'signin', 'log in', 'login', 'one-time', 'passcode', 'otp', '2fa', 'security number', 'authentication',
  'bestätigungscode', 'sicherheitscode', 'einmalcode', 'anmeldecode', 'code zur', 'anmeldung', 'verifizierung', 'código', 'verificación', 'inicio de sesión', 'iniciar sesión', 'contraseña de un solo uso',
  'connexion', 'vérification', 'usage unique', 'codice', 'verifica', 'accesso', 'verificação', 'uso único', 'iniciar sessão', 'login', 'doğrulama', 'kodu', 'kodunuz', 'giriş', 'tek kullanımlık',
  'код', 'подтверждения', 'подтверждение', 'вход', 'входа', 'одноразовый', 'رمز', 'التحقق', 'تسجيل الدخول', 'الرمز', 'कोड', 'सत्यापन', 'लॉगिन', 'साइन इन', 'ओटीपी',
  '確認コード', '認証コード', 'コード', 'ログイン', 'ワンタイム', '認証', '인증', '코드', '로그인', '일회용', '인증번호', '验证码', '驗證碼', '登录', '登錄', '校验码', '动态码', '安全码'];
/** Words that say the number is something else; one of them right beside it speaks louder. */
const OTHER = /(?:order|invoice|tracking|ticket|booking|reservation|reference|ref|account ending|ending in|total|zip|postcode|promo|discount|coupon|voucher|bestell|rechnung|sendung|gutschein|rabatt|pedido|factura|cup[oó]n|descuento|commande|facture|promo|remise|ordine|fattura|sconto|fatura|desconto|sipariş|indirim|заказ|счет|скидк|промокод|طلب|فاتورة|خصم|ऑर्डर|छूट|注文|請求|割引|クーポン|주문|할인|쿠폰|订单|訂單|优惠|折扣)[^\d]{0,14}$/iu;
const NEAR = 48;
/** The code in one row's text, or ''. */
function codeIn(text) {
  const all = String(text || '').normalize('NFKC').replace(/\s+/g, ' ').slice(0, 400), low = all.toLowerCase(), found = [];
  for (const match of all.matchAll(new RegExp(SHAPE, 'gu'))) {
    const at = match.index, end = at + match[0].length, raw = match[0], digits = raw.replace(/\D/g, '');
    if (OTHER.test(all.slice(Math.max(0, at - 40), at))) continue;
    let gap = Infinity;
    for (const word of WORDS) for (let from = low.indexOf(word, Math.max(0, at - NEAR - word.length)); from >= 0 && from <= end + NEAR; from = low.indexOf(word, from + 1)) {
      if (/[a-zà-ÿа-я]/.test(word[0]) && (/[\p{L}]/u.test(low[from - 1] ?? '') || /[\p{L}]/u.test(low[from + word.length] ?? '') && word.length < 5)) continue;
      if (from < end && from + word.length > at) continue;   // the word is not the code itself
      gap = Math.min(gap, from >= end ? from - end : at - from - word.length);
    }
    if (gap > NEAR) continue;
    if (/^(?:19|20)\d\d$/.test(raw) && gap > 6) continue;    // a year
    found.push({ code: /^\d{3}[ \u00a0-]\d{3}$/.test(raw) ? digits : raw, gap, long: digits.length });
  }
  found.sort((a, b) => a.gap - b.gap || b.long - a.long);
  return found[0]?.code ?? '';
}

/** Runs in the page, in a world of its own; answers once, with the first new row that looks like it has a code. It hears the list change, it asks nothing. */
function watchRows({ rows, from, unread, shape }) {
  const key = '__aciraMailRows', looks = new RegExp(shape, 'u'), was = globalThis[key];
  if (was && was.stop) was.stop();
  const known = was && was.known || new Set(), list = () => [...document.querySelectorAll(rows)].slice(0, 12), textOf = row => (row.innerText || row.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400), idOf = text => { let h = 0; for (let i = 0; i < text.length; i++) h = Math.imul(h, 31) + text.charCodeAt(i) | 0; return h; };
  // the time in a row turns from "now" to "1 min": what makes a row the same row is its text without its short numbers
  const sameOf = text => idOf(text.replace(/\b\d{1,2}([:.]\d{2})?\b/g, ''));
  let first = !(was && was.known);
  return new Promise(done => {
    let timer = 0;
    const look = () => {
      timer = 0; const seen = list().map(row => ({ row, text: textOf(row) })).filter(item => item.text), ids = seen.map(item => sameOf(item.text));
      if (!seen.length) return;
      if (first) { first = false; ids.forEach(id => known.add(id)); return; }
      const fresh = ids.findIndex(id => known.has(id)), top = fresh < 0 ? 0 : fresh;   // another folder, a search: nothing here was known, so nothing is news
      ids.forEach(id => known.add(id)); if (known.size > 600) for (const id of [...known].slice(0, 300)) known.delete(id);
      for (const { row, text } of seen.slice(0, Math.min(top, 3))) {
        if (unread && !row.matches(unread) || !looks.test(text.normalize('NFKC'))) continue;
        const sender = from && row.querySelector(from); stop();
        done({ text, from: (sender && (sender.getAttribute('name') || sender.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 60) }); return;
      }
    };
    const watch = new MutationObserver(() => { if (!timer) timer = setTimeout(look, 350); }), stop = () => { watch.disconnect(); clearTimeout(timer); };
    globalThis[key] = { known, stop: () => { stop(); done(null); } };
    watch.observe(document.documentElement, { childList: true, subtree: true }); look();
  });
}
const START = spec => `(${watchRows.toString()})(${JSON.stringify(spec)})`, STOP = `(()=>{const w=globalThis.__aciraMailRows;if(w){w.stop();delete globalThis.__aciraMailRows;}})()`;

/** `pages()`: every open page, as { contents, tab }. `on()`: the switch. `never`: a private or a Tor window, whose tabs carry no mark of their own. A page whose session keeps nothing on disk is a private one too, whatever its tab says. */
function createMailCodes({ pages, on: asked, never = false, emit = () => {}, now = Date.now, hosts = HOSTS, world = WORLD }) {
  const watched = new Map(); let count = 0;
  const on = () => !never && asked();
  const lasts = contents => { try { return contents.session?.isPersistent?.() !== false; } catch { return false; } };
  const may = (tab, contents) => !!tab && !(tab.privacy && tab.privacy !== 'normal') && !tab.private && !tab.personOnly && lasts(contents);
  async function follow(contents, host) {
    const mine = {}; watched.set(contents, mine);
    try {
      while (watched.get(contents) === mine && on() && !contents.isDestroyed() && mailHost(contents.getURL(), hosts) === host) {
        const row = await contents.executeJavaScriptInIsolatedWorld(world, [{ code: START({ ...hosts[host], shape: SHAPE }) }]);
        if (!row || watched.get(contents) !== mine || !on()) break;
        const code = codeIn(row.text); if (code) emit({ type: 'island', code: { id: `c${++count}`, code, from: String(row.from || '').slice(0, 60), host, at: now() } });
      }
    } catch { /* the page went away */ }
    if (watched.get(contents) === mine) watched.delete(contents);
  }
  /** After a page has loaded, and when the switch or a tab changes. Nothing to do unless it is on. */
  function look() {
    const wanted = new Map();
    if (on()) for (const { contents, tab } of pages()) { if (!contents || contents.isDestroyed() || !may(tab, contents)) continue; const host = mailHost(contents.getURL(), hosts); if (host) wanted.set(contents, host); }
    for (const contents of [...watched.keys()]) if (!wanted.has(contents)) { watched.delete(contents); if (!contents.isDestroyed()) contents.executeJavaScriptInIsolatedWorld(world, [{ code: STOP }]).catch(() => {}); }
    for (const [contents, host] of wanted) if (!watched.has(contents)) void follow(contents, host);
  }
  /** A page has a new document: what ran in the old one is gone with it. */
  function loaded(contents) { watched.delete(contents); if (on()) look(); }
  return { look, loaded, get watching() { return watched.size; } };
}
module.exports = { createMailCodes, codeIn, mailHost, watchRows, HOSTS, SHAPE, WORLD };
