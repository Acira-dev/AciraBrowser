'use strict';
// Privacy mode (15.1): finds personal details in a piece of text. Pure and self-contained: createFinder is run here by the tests and, as text, in the page's isolated world
// (privacy-page.cjs), so it may use nothing from outside itself. Good matching matters more than much matching:
//   email   an address with a real ending, not a file name (icon@2x.png), a package (react@18.2.0) or git@
//   ip      IPv4 that is not a version number, a mask or this computer itself; IPv6 with enough shape to tell it from a time or from code
//   card    first digits and length of a real card network, a usual grouping, and a right check digit
//   phone   a country code with the right number of digits, or a grouping only phone numbers have; anything looser only beside a word like "Phone" or in a tel: link
//   code    4 to 8 characters beside a phrase like "verification code", in the 13 languages of the app; beside a plain "code" only as "Code: 123456" (never zip, error, promo)
//   words   the person's own names and numbers: upper case never counts, spaces and dashes do not count in numbers
// find(text, options) -> [{s, e, k, v}], in order and without overlaps: from, to, kind, and the value with its spelling evened out (for "Always show this").
//   options.tel     the text is a phone link              options.field   what a form field says about itself (its type, name, autocomplete)
//   options.around  () => ({before, after}): the text just before and after this one, asked for only when a number needs a label to be judged

function createFinder(kinds, ownWords) {
  const on = Object.assign({email: true, ip: true, phone: true, card: true, code: true}, kinds);
  // Digits of other scripts count as digits. One character stays one character, so every position stays right.
  const DIGITS = /[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\uff10-\uff19]/g, OTHER = /[\uff20\uff0b\uff0d\uff08\uff09\u2010-\u2015\u2212\u00a0\u2007\u2009\u202f\u3000]/g;
  const zeroOf = c => (c >= 0xff10 ? 0xff10 : c >= 0x966 ? 0x966 : c >= 0x6f0 ? 0x6f0 : 0x660);
  const even = {'\uff20': '@', '\uff0b': '+', '\uff08': '(', '\uff09': ')', '\uff0d': '-', '\u00a0': ' ', '\u2007': ' ', '\u2009': ' ', '\u202f': ' ', '\u3000': ' '};
  const flat = text => text.replace(DIGITS, c => String.fromCharCode(48 + c.charCodeAt(0) - zeroOf(c.charCodeAt(0)))).replace(OTHER, c => even[c] || '-');
  const digitsOf = text => text.replace(/\D/g, '');

  // ------------------------------------------------------------------------------------------------------------------------------ email
  const FILES = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|js|mjs|cjs|jsx|tsx?|css|scss|less|json|map|html?|xml|ya?ml|toml|lock|txt|csv|pdf|zip|gz|tgz|rar|7z|dmg|exe|msi|deb|rpm|apk|jar|war|whl|mp[34]|mov|webm|wav|woff2?|ttf|otf|sh|py|rb|php|java|cpp|hpp|rs|swift|local|localhost|internal)$/i;
  // Letters of every alphabet except those written without spaces between words: there the word before the address would be taken along.
  const LETTER = 'A-Za-z0-9\\u00c0-\\u024f\\u0370-\\u052f\\u0590-\\u06ff\\u0900-\\u097f';
  const EMAIL = new RegExp("(?<![" + LETTER + "_%+/-])([" + LETTER + "*\\u2022][" + LETTER + "._%+'~*\\u2022-]{0,63})(?:@|\\s?[\\[(]\\s?(?:at|@)\\s?[\\])]\\s?)((?:[" + LETTER + "](?:[" + LETTER + "-]{0,61}[" + LETTER + "])?(?:\\.|\\s?[\\[(]\\s?dot\\s?[\\])]\\s?)){1,6})([a-z]{2,24}|[\\u0400-\\u04ff\\u0600-\\u06ff\\u0900-\\u097f]{2,24}|xn--[a-z0-9-]{2,30})(?![a-z0-9@]|-[a-z0-9]|\\.[a-z0-9])", 'gi');
  const DOTTED = /\.(?=$)/;
  function emails(text, add) {
    EMAIL.lastIndex = 0;
    for (let m; (m = EMAIL.exec(text));) {
      const host = (m[2] + m[3]).replace(DOTTED, '');
      if (FILES.test('.' + m[3]) || /^git$/i.test(m[1]) || /^\d+x\./.test(m[2])) continue;
      add(m.index, m.index + m[0].length, 'email', (m[1] + '@' + host).replace(/\s?[[(]\s?dot\s?[\])]\s?/gi, '.').toLowerCase());
    }
  }

  // --------------------------------------------------------------------------------------------------------------------------------- ip
  const VERSION = /(?:\bv|\bver\.?|versi[o\u00f3]n|vers[a\u00e3]o|versione?|\u0432\u0435\u0440\u0441\u0438[\u0438\u044f\u0439\u044e]|s\u00fcr\u00fcm\u00fc?|\u0627\u0644\u0625\u0635\u062f\u0627\u0631|\u0625\u0635\u062f\u0627\u0631|\u0938\u0902\u0938\u094d\u0915\u0930\u0923|\u30d0\u30fc\u30b8\u30e7\u30f3|\u7248\u672c|\u7248|\ubc84\uc804|build|release|firmware|driver|update|patch|chrome|chromium|edge|firefox|safari|opera|windows|electron|android|ios|macos|node(?:\.?js)?|openssl|python|php|java|jdk|nginx|apache|mysql|redis|docker|kernel|\.net|sdk|section|chapter|clause|\u00a7|oid)[\s:=#/(]*(?:(?:to|from)\s+)?(?:v\.?\s?)?$/i;
  const IP4 = /(?<![\d.\w-])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d\w]|\.\d|-\d+\.)(?::\d{2,5}|\/\d{1,2})?(?!\w)/g;
  const IP6 = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{0,4})(?:%[a-z0-9]{1,12})?(?:\/\d{1,3})?(?![\w:])/gi;
  function ips(text, add) {
    IP4.lastIndex = 0;
    for (let m; (m = IP4.exec(text));) {
      const part = [m[1], m[2], m[3], m[4]].map(Number);
      if (part.some(n => n > 255) || [m[1], m[2], m[3], m[4]].some(n => n.length > 1 && n[0] === '0')) continue;
      if (part[0] === 0 || part[0] === 127 || part[0] === 255) continue;
      const before = text.slice(Math.max(0, m.index - 28), m.index);
      if (VERSION.test(before) || /[A-Za-z]\/$/.test(before)) continue;
      // 1.2.3.4 and 2.0.0.0 are versions, chapters and examples far more often than somebody's address: they need the word IP beside them
      const small = part.every(n => n < 10) || (part[1] === 0 && part[2] === 0 && part[3] === 0);
      if (small && part[0] !== 10 && !/\b(?:ip|dns|host|server|address|adresse|ping)\b[^.]{0,16}$/i.test(before)) continue;
      if (!before.trim() && part.every(n => n < 20) && /^\s+[A-Z\u00c0-\u00de\u0400-\u042f][a-z\u00df-\u00ff\u0430-\u044f]/.test(text.slice(m.index + m[0].length))) continue;   // 1.10.2.4 Results
      add(m.index, m.index + m[0].length, 'ip', part.join('.'));
    }
    if (!text.includes(':')) return;
    IP6.lastIndex = 0;
    for (let m; (m = IP6.exec(text));) {
      let raw = m[0].replace(/[%/].*$/, ''), end = m.index + m[0].length;
      if (/[^:]:$/.test(raw)) { raw = raw.slice(0, -1); end = m.index + raw.length; }
      const short = raw.includes('::'), groups = raw.split(':').filter(Boolean);
      if (raw.indexOf('::') !== raw.lastIndexOf('::') || /:::/.test(raw) || !/\d/.test(raw)) continue;
      if (short ? groups.length > 7 || !groups.some(g => g.length > 2) : groups.length !== 8 && !(groups.length === 7 && groups[6].includes('.'))) continue;
      if (!short && groups.every(g => g.length < 3)) continue;
      add(m.index, end, 'ip', raw.toLowerCase());
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------------- card
  const luhn = d => { let sum = 0; for (let i = 0; i < d.length; i++) { let n = d.charCodeAt(d.length - 1 - i) - 48; if (i & 1) { n *= 2; if (n > 9) n -= 9; } sum += n; } return sum % 10 === 0; };
  const inRange = (d, size, from, to) => { const n = +d.slice(0, size); return n >= from && n <= to; };
  function network(d) {
    const n = d.length;
    if (d[0] === '4') return n === 13 || n === 16 || n === 19;                                                             // Visa
    if (inRange(d, 2, 51, 55) || inRange(d, 4, 2221, 2720)) return n === 16;                                              // Mastercard
    if (/^3[47]/.test(d)) return n === 15;                                                                                // American Express
    if (/^(?:30[0-5]|36|38|39)/.test(d)) return n === 14 || n === 16;                                                     // Diners Club
    if (inRange(d, 4, 3528, 3589)) return n >= 16 && n <= 19;                                                             // JCB
    if (/^(?:6011|65|64[4-9]|62|81|82|60|508)/.test(d)) return n >= 16 && n <= 19;                                        // Discover, UnionPay, RuPay
    if (/^(?:220[0-4]|9792)/.test(d)) return n >= 16 && n <= 19;                                                          // Mir, Troy
    if (/^(?:5018|5020|5038|5893|6304|6759|676[1-3])/.test(d)) return n >= 12 && n <= 19;                                 // Maestro
    return false;
  }
  const CARD = /(?<![\w.,+]|\d[ -])\d(?:[ -]?\d){11,18}(?![\w]|[ -]\d(?!\d?\/\d)|[.,]\d)/g;
  const CARD_SHAPE = /^(?:\d{12,19}|\d{4}([ -])\d{4}\1\d{4}(?:\1\d{1,4}){0,2}|\d{4}([ -])\d{6}\2\d{4,5}|\d{6}([ -])\d{10,13})$/;
  const NOT_CARD = /(?:order|invoice|tracking|shipment|parcel|receipt|reference|ref|booking|ticket|case|serial|imei|sku|ean|upc|isbn|part|\bid|bestell\w*|rechnung\w*|sendung\w*|commande|pedido|factura|ordine|fattura|\u0437\u0430\u043a\u0430\u0437\w*|sipari\u015f|\u6ce8\u6587|\u8ba2\u5355|\uc8fc\ubb38)[\w ]{0,12}[\s:#.]*$/i;
  function cards(text, add, field) {
    CARD.lastIndex = 0;
    for (let m; (m = CARD.exec(text));) {
      let raw = m[0];
      if (/ \d\d?$/.test(raw) && /^\/\d/.test(text.slice(m.index + raw.length, m.index + raw.length + 2))) raw = raw.replace(/ \d\d?$/, '');   // the number, then 12/27
      const d = digitsOf(raw);
      if (!CARD_SHAPE.test(raw) || !network(d) || !luhn(d) || /^(\d)\1+$/.test(d)) continue;
      if (!field && !/[ -]/.test(raw) && NOT_CARD.test(text.slice(Math.max(0, m.index - 32), m.index))) continue;
      add(m.index, m.index + raw.length, 'card', d);
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------------ phone
  // Country codes with how many digits follow them: [least, most]. A code that is not here takes 7 to 12.
  const SPAN = {1: [10, 10], 7: [10, 10], 20: [8, 10], 27: [9, 9], 30: [10, 10], 31: [9, 9], 32: [8, 9], 33: [9, 9], 34: [9, 9], 36: [8, 9], 39: [8, 11], 40: [9, 9], 41: [9, 9], 43: [7, 13], 44: [9, 10], 45: [8, 8], 46: [7, 10], 47: [8, 8], 48: [9, 9], 49: [7, 12], 51: [8, 9], 52: [10, 11], 54: [10, 11], 55: [10, 11], 56: [9, 9], 57: [8, 10], 60: [8, 10], 61: [9, 9], 62: [8, 12], 63: [8, 10], 64: [8, 10], 65: [8, 8], 66: [8, 9], 81: [9, 10], 82: [8, 10], 84: [9, 10], 86: [10, 11], 90: [10, 10], 91: [10, 10], 92: [9, 10], 94: [9, 9], 98: [10, 10]};
  const COUNTRY = /^(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|2[1-69]\d|3[578]\d|42[013]|50\d|59\d|6[789]\d|8[058]\d|9[679]\d)/;
  function international(d) {
    const cc = (d.match(COUNTRY) || [])[0];
    if (!cc) return false;
    let rest = d.slice(cc.length);
    const [least, most] = SPAN[cc] || [7, 12];
    if (rest[0] === '0' && cc !== '39' && rest.length > least) rest = rest.slice(1);   // +44 (0)20 ...
    if (rest.length < least || rest.length > most) return false;
    return cc !== '1' || /^[2-9]\d\d[2-9]/.test(rest);
  }
  const NUMBER = /(?<![\w.,:/$\u20ac\u00a3\u00a5#=-]|\d[ ,]|[$\u20ac\u00a3\u00a5] )(?:\+ ?|\((?=\+?\d))?\d[\d ().\-/]{4,24}\d(?![\w%\u20ac\u00a3\u00a5]|[.,:/-]\d| ?[%\u20ac\u00a3$\u00a5])/g;
  const DATE = /^(?:\d{1,2}([./ -])\d{1,2}\1(?:19|20)?\d\d(?!\1?\d)|(?:19|20)\d\d([./ -])\d{1,2}\2\d{1,2}(?!\d))/;
  const YEARS = /^(?:19|20)\d\d(?:[ /-]+(?:19|20)?\d\d)+$/;
  // Groupings only phone numbers have. Each is tested against the number as it is written, after its country code is taken away.
  const SHAPES = [
    /^(?:1[ .-]?)?\([2-9]\d\d\)[ .-]?[2-9]\d\d[ .-]?\d{4}$/, /^(?:1[ .-])?[2-9]\d\d([.-])[2-9]\d\d\1\d{4}$/, /^(?:1 )?[2-9]\d\d [2-9]\d\d[ -]\d{4}$/,          // North America
    /^\(0?\d{2,5}\)[ -]?\d{2,5}(?:[ -]?\d{2,5}){0,3}$/,                                                                                                 // (030) 1234567, (11) 91234-5678
    /^0\(?[1-9]\d{0,4}\)?[ /.-]{1,3}\d{2,8}(?:[ .-]\d{2,5}){0,4}$/,                                                                                      // 020 7946 0958, 06 12 34 56 78, 0171/1234567
    /^\d{2} 9\d{4}-?\d{4}$/, /^\d{2} \d{4}[ -]\d{4}$/, /^1[3-9]\d[ -]\d{4}[ -]\d{4}$/, /^[6-9]\d{4} \d{5}$/,                                             // Brazil, Mexico, China, India
    /^8[ -]?\(?[3489]\d\d\)?[ -]?\d{3}[ -]\d\d[ -]?\d\d$/, /^0 [1-9]\d\d \d{3} \d\d \d\d$/,                                                                                                // Russia with an 8
  ];
  const PHONE_WORD = /(?:\btel(?:e(?:fon[eo]?|phone?))?\b|t[e\u00e9]l(?:[e\u00e9]phone|[e\u00e9]fono)?\b|phone|mobile?\b|m[o\u00f3]vil|m\u00f3vel|celular|cellulare|\bcell\b|portable|handy(?:nummer)?|rufnummer|fax|call|whats\s?app|\bsms\b|text (?:us|me)|contact (?:no|number)|numero di|\u0442\u0435\u043b(?:\u0435\u0444\u043e\u043d)?|\u043c\u043e\u0431\u0438\u043b\u044c\u043d|cep\b|\u0647\u0627\u062a\u0641|\u062c\u0648\u0627\u0644|\u0645\u0648\u0628\u0627\u064a\u0644|\u0641\u094b\u0928|\u092e\u094b\u092c\u093e\u0907\u0932|\u96fb\u8a71|\u7535\u8bdd|\u643a\u5e2f|\u624b\u673a|\u624b\u6a5f|\uc804\ud654|\ud734\ub300\ud3f0|\uc5f0\ub77d\ucc98|\u260e|\u2706|\ud83d\udcde|\ud83d\udcf1)[^\d\n]{0,24}$/i;
  const NOT_PHONE = /(?:order|invoice|tracking|parcel|receipt|\bref(?:erence)?|booking|ticket|case|serial|\bsku|\bean|\bupc|isbn|issn|\bpart|model|article|item|\bart\.?|\bno\.?|\bnr\.?|n\u00ba|\u2116|\bid|\bzip|postcode|plz|account|konto|iban|population|total|views|px|lat|lon|bestell\w*|rechnung\w*|commande|pedido|factura|ordine|fattura|\u0437\u0430\u043a\u0430\u0437\w*|sipari\u015f|\u6ce8\u6587|\u8ba2\u5355|\uc8fc\ubb38)[\w ]{0,10}[\s:#.]*$/i;
  function phones(text, add, options) {
    NUMBER.lastIndex = 0;
    for (let m; (m = NUMBER.exec(text));) {
      let raw = m[0], at = m.index;
      if (raw[0] === '(' && !raw.includes(')')) { raw = raw.slice(1); at++; }
      const d = digitsOf(raw), end = at + raw.length;
      const before = text.slice(Math.max(0, at - 40), at);
      const yes = () => add(at, end, 'phone', d);
      if (d.length < 7 || d.length > 17 || /[.\-/ ]{4}|[./-]{2}/.test(raw)) continue;
      if (options.tel) { yes(); continue; }
      if (/^\(?\+/.test(raw)) { if (d.length <= 16 && international(d)) yes(); continue; }
      if (DATE.test(raw) || YEARS.test(raw) || d.length > 15) continue;
      const open = raw.replace(/^\((\d)/, '($1');
      if (/^00[1-9]/.test(d) && /^00 ?\d/.test(raw) && international(d.slice(2)) && !NOT_PHONE.test(before)) { yes(); continue; }
      const shaped = SHAPES.some(shape => shape.test(open)) && (d[0] !== '0' || d.length >= 9 && d.length <= 12) && !/^\d{5}-\d{4}$/.test(raw);
      if (shaped && !NOT_PHONE.test(before) && !/^(\d)\1+$/.test(d)) { yes(); continue; }
      if (/^\d{1,3}(?:[. ]\d{3})+$/.test(raw) && !/^0/.test(raw) && d.length !== 9) continue;   // 1 234 567 and 1.234.567 are amounts
      const labeled = PHONE_WORD.test(before) || (!before.trim() && options.around && PHONE_WORD.test(flat(options.around().before).trimEnd().slice(-40)));
      if (labeled && !NOT_PHONE.test(before.replace(/(?:phone|mobile|tel|telefon|contact|call|fax)[\w .]*$/i, ''))) yes();
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------------- code
  const CODE_WORD = new RegExp([
    '(?:verification|security|log-?in|sign-?in|one[- ]time|authentication|authenticator|confirmation|access|two-factor|2fa|2-step|recovery|activation|pairing) (?:pass)?(?:code|pin|password)', 'passcode', 'your (?:[\\w.-]+ ){0,3}(?:code|pin)\\b', '\\botp\\b',
    '(?:best\u00e4tigungs|sicherheits|anmelde|verifizierungs|einmal|zugangs|freigabe|aktivierungs|best\u00e4tigung-)-?(?:code|passwort|pin)', '(?:ihr|dein) (?:[\\w.-]+[- ]){0,2}code', '\\btan\\b',
    "code (?:de (?:v[\u00e9e]rification|s[\u00e9e]curit[\u00e9e]|confirmation|connexion|validation)|d['\u2019](?:acc[\u00e8e]s|authentification|activation)|[\u00e0a] usage unique)", '(?:votre|ton) code',
    'c[o\u00f3]digo (?:de (?:verifica(?:ci[o\u00f3]n|[c\u00e7][a\u00e3]o)|seguridad|seguran[c\u00e7]a|confirma(?:ci[o\u00f3]n|[c\u00e7][a\u00e3]o)|acc?es[so]o?|activaci[o\u00f3]n|autentica\\w+|un solo uso|uso [u\u00fa]nico|inicio de sesi[o\u00f3]n)|[u\u00fa]nico)', '(?:tu|su|seu|teu) c[o\u00f3]digo',
    'codice (?:di (?:verifica|sicurezza|conferma|accesso|attivazione|autenticazione)|monouso|otp|temporaneo)', '(?:il )?(?:tuo|suo) codice',
    '\u043a\u043e\u0434 (?:\u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043d\u0438\u044f|\u0431\u0435\u0437\u043e\u043f\u0430\u0441\u043d\u043e\u0441\u0442\u0438|\u0434\u043b\u044f \u0432\u0445\u043e\u0434\u0430|\u0434\u043e\u0441\u0442\u0443\u043f\u0430|\u0430\u0432\u0442\u043e\u0440\u0438\u0437\u0430\u0446\u0438\u0438|\u0430\u043a\u0442\u0438\u0432\u0430\u0446\u0438\u0438|\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0438)', '(?:\u0432\u0430\u0448|\u0442\u0432\u043e\u0439|\u043f\u0440\u043e\u0432\u0435\u0440\u043e\u0447\u043d\u044b\u0439|\u043e\u0434\u043d\u043e\u0440\u0430\u0437\u043e\u0432\u044b\u0439) (?:\u043a\u043e\u0434|\u043f\u0430\u0440\u043e\u043b\u044c)',
    '(?:do\u011frulama|g\u00fcvenlik|onay|giri\u015f|aktivasyon|tek kullan\u0131ml\u0131k) (?:kodu|\u015fifre|kod)\\w*', '\\bkodunuz\\b',
    '(?:\u0631\u0645\u0632|\u0643\u0648\u062f) (?:\u0627\u0644\u062a\u062d\u0642\u0642|\u0627\u0644\u0623\u0645\u0627\u0646|\u0627\u0644\u062a\u0623\u0643\u064a\u062f|\u0627\u0644\u062f\u062e\u0648\u0644|\u0627\u0644\u062a\u0641\u0639\u064a\u0644|\u0627\u0644\u0645\u0631\u0648\u0631)', '\u0631\u0645\u0632\u0643', '\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u0644\u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629',
    '(?:\u0938\u0924\u094d\u092f\u093e\u092a\u0928|\u0938\u0941\u0930\u0915\u094d\u0937\u093e|\u0935\u0947\u0930\u093f\u092b\u093f\u0915\u0947\u0936\u0928|\u092a\u0941\u0937\u094d\u091f\u093f|\u0932\u0949\u0917\u093f\u0928|\u0906\u092a\u0915\u093e) \u0915\u094b\u0921', '\u0913\u091f\u0940\u092a\u0940',
    '(?:\u8a8d\u8a3c|\u78ba\u8a8d|\u30bb\u30ad\u30e5\u30ea\u30c6\u30a3|\u691c\u8a3c|\u30ed\u30b0\u30a4\u30f3|\u30ef\u30f3\u30bf\u30a4\u30e0)\u30b3\u30fc\u30c9', '\u8a8d\u8a3c\u756a\u53f7', '\u30ef\u30f3\u30bf\u30a4\u30e0\u30d1\u30b9\u30ef\u30fc\u30c9',
    '(?:\uc778\uc99d|\ud655\uc778|\ubcf4\uc548|\ub85c\uadf8\uc778) ?(?:\ubc88\ud638|\ucf54\ub4dc)', '\uc77c\ud68c\uc6a9 \ube44\ubc00\ubc88\ud638',
    '\u9a8c\u8bc1\u7801|\u9a57\u8b49\u78bc|\u6821\u9a8c\u7801|\u52a8\u6001\u7801|\u5b89\u5168\u7801|\u4e00\u6b21\u6027\u5bc6\u7801|\u767b\u5f55\u7801|\u786e\u8ba4\u7801',
  ].join('|'), 'gi');
  // "zip code", "error code" and their like never count, whatever stands around them.
  const PLAIN = /(?:zip|post(?:al)?|area|error|promo(?:tion)?|discount|coupon|voucher|gift|referral|invite|status|country|product|source|exit|dress|bar|qr|colou?r|course|sort|swift|tax|airport|dialing|offer) code/i;
  // "Use this code:" with nothing but digits in the next line. Weaker than the phrases above, so it counts only there, and never where something is being sold.
  const THIS_CODE = new RegExp([
    '(?:use|enter|type(?: in)?|with|copy) (?:this|the(?: following)?|following) (?:(?:\\d|four|six|eight)[- ]digit )?code', "(?:this|the following|here(?:'s| is)(?: the| a)?) (?:\\d[- ]digit )?code\\s*:?$",
    '(?:diesen|den folgenden|folgenden) code', '(?:ce|le) code(?: suivant| ci-dessous)?\\s*:?$', '(?:este|el siguiente|o seguinte|o) c[o\u00f3]digo(?: siguiente| a seguir)?\\s*:?$', '(?:questo|il seguente) codice', '(?:bu|a\u015fa\u011f\u0131daki) kodu', '(?:\u044d\u0442\u043e\u0442|\u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0438\u0439) \u043a\u043e\u0434',
    '\u0647\u0630\u0627 \u0627\u0644\u0631\u0645\u0632', '\u092f\u0939 \u0915\u094b\u0921', '(?:\u3053\u306e|\u6b21\u306e)\u30b3\u30fc\u30c9', '(?:\uc774|\ub2e4\uc74c) \ucf54\ub4dc', '(?:\u6b64|\u4ee5\u4e0b|\u8be5)(?:\u4ee3\u7801|\u7801|\u4ee3\u78bc)',
  ].join('|'), 'i');
  const SALE = /check ?out|discount|\boff\b|\bsave\b|\bcart\b|\bsale\b|rabatt|gutschein|einkauf|r[e\u00e9]duction|panier|descuento|compra|desconto|sconto|carrello|indirim|\u0441\u043a\u0438\u0434|\u5272\u5f15|\ud560\uc778|\u4f18\u60e0/i;
  const CODE = /(?<![\w.,:/$\u20ac\u00a3\u00a5#@+-])(?:[A-Z]{1,2}-)?(\d{4,8}|\d{3}[ -]\d{3,4}|\d{2} \d{2} \d{2}|\d(?: \d){3,7}|(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,8}|(?=[A-Z0-9-]*\d)[A-Z0-9]{3,4}-[A-Z0-9]{3,4})(?![\w%\u20ac\u00a3\u00a5@]|[.,:/-]\d| ?[%\u20ac\u00a3$\u00a5])/g;
  const YEAR = /^(?:19|20)\d\d$/;
  // Not a code even right beside the phrase: a time span, a time, a day.
  const UNIT = /^\s?(?:min|sec|hour|day|time|digit|character|stunden|tage|minutos?|jours?|\u043c\u0438\u043d|\u0434\u043d|\u5206|\u79d2|\uae00\uc790|\uc790\ub9ac|\u4f4d|\u6841|am\b|pm\b|people|user)/i;
  const codeAlone = text => { CODE.lastIndex = 0; const t = text.trim(), m = CODE.exec(t); return m && m.index === 0 && m[0].length === t.length && !YEAR.test(t); };
  // "Code: 482913" and nothing said about what it is for: six digits after a colon, at the start of a sentence, no error and no offer around it.
  const BARE = /(?:^|[.!?\n(])\s*(?:code|c[o\u00f3]digo|codice|kod|\u043a\u043e\u0434|\u30b3\u30fc\u30c9|\ucf54\ub4dc|\u0627\u0644\u0631\u0645\u0632|\u0915\u094b\u0921)\s?[:\uff1a]\s*(\d{6}|\d{3}[ -]\d{3})(?![\w%\u20ac\u00a3$]|[.,:/-]\d| ?[%\u20ac\u00a3$])/iu;
  const FAULT = /error|fail|fehler|erreur|errore|fallo|falha|hata|\u043e\u0448\u0438\u0431|\u30a8\u30e9\u30fc|\uc624\ub958|\u9519\u8bef|\u062e\u0637\u0623|\u0924\u094d\u0930\u0941\u091f\u093f/i;
  function hasCodeWord(text) { CODE_WORD.lastIndex = 0; return CODE_WORD.test(text); }
  function codes(text, add, options) {
    const put = (m, from = 0) => add(from + m.index, from + m.index + m[0].length, 'code', m[0].replace(/[ -]/g, '').toLowerCase());
    if (options.field && /one-time-code|\botp\b|verification-?code|\b2fa\b|\btotp\b/i.test(options.field)) { CODE.lastIndex = 0; const m = CODE.exec(text); if (m) put(m); return; }
    CODE_WORD.lastIndex = 0;
    let said = false;
    for (let w; (w = CODE_WORD.exec(text));) {
      if (PLAIN.test(w[0])) continue;
      said = true;
      const from = w.index + w[0].length;
      // Only this far: a page of nothing but such phrases must not be read again for each of them.
      const near = text.slice(from, from + 96);
      CODE.lastIndex = 0;
      let m = CODE.exec(near), found = false;
      while (m && m.index <= 64) {
        const gap = near.slice(0, m.index);
        if (PLAIN.test(gap) || /[.!?]\s+\S.*[.!?]\s/.test(gap)) break;
        if (!UNIT.test(near.slice(m.index + m[0].length)) && !(YEAR.test(m[0]) && gap.trim().length > 6)) { put(m, from); found = true; break; }
        m = CODE.exec(near);
      }
      if (found) continue;
      // "482913 is your verification code"
      const start = Math.max(0, w.index - 40), left = text.slice(start, w.index);
      let last = null; CODE.lastIndex = 0;
      for (let c; (c = CODE.exec(left));) last = c;
      if (last && left.length - last.index - last[0].length <= 26 && !/[.!?]\s/.test(left.slice(last.index + last[0].length)) && !YEAR.test(last[0])) add(start + last.index, start + last.index + last[0].length, 'code', last[0].replace(/[ -]/g, '').toLowerCase());
    }
    const bare = !said && BARE.exec(text);
    if (bare && !SALE.test(text) && !FAULT.test(text)) { const at = bare.index + bare[0].length - bare[1].length; add(at, at + bare[1].length, 'code', bare[1].replace(/[ -]/g, '')); return; }
    // The code in a line of its own, its label in the line before or after it (every mail with a code looks like this).
    if (!said && options.around && codeAlone(text)) {
      const {before, after} = options.around(), near = flat(before).slice(-170), next = flat(after).slice(0, 70);
      const line = near.trim().slice(-90);
      if ((hasCodeWord(near) && !PLAIN.test(near.slice(-40))) || hasCodeWord(next) || (/^[\d -]{4,11}$/.test(text.trim()) && THIS_CODE.test(line) && !PLAIN.test(line) && !SALE.test(near + next))) { CODE.lastIndex = 0; const m = CODE.exec(text); if (m) put(m); }
    }
  }

  // ------------------------------------------------------------------------------------------------------------------------------ words
  const words = [];
  for (const line of ownWords || []) {
    const word = flat(String(line)).trim();
    if (!word) continue;
    const numeric = /^[+(]?[\d ().\-/]+$/.test(word) && /\d/.test(word), escaped = c => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    if (numeric) { const d = digitsOf(word); if (d.length > 1) words.push('(?<!\\d)' + [...d].join('[ ().\\-/]{0,3}') + '(?!\\d)'); continue; }
    if ([...word].length < 2) continue;
    // "Jane Doe" is also jane-doe and JaneDoe; a customer number like KD-4471 92 is also KD447192 and KD 447 192
    const body = word.split(/[\s-]+/).filter(Boolean).map(piece => (/\d/.test(piece) ? [...piece].map(escaped).join('[\\s-]{0,2}') : escaped(piece))).join('[\\s-]{0,4}'), spaceless = '[\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af\\u0e00-\\u0e7f]';
    const first = new RegExp('^' + spaceless).test(word), last = new RegExp(spaceless + '$').test(word);
    words.push((first ? '' : '(?<![\\p{L}\\p{N}])') + body + (last ? '' : '(?![\\p{L}\\p{N}])'));
  }
  const WORDS = words.length ? new RegExp(words.join('|'), 'giu') : null;

  // Nothing to look for in most texts: no digit, no @, none of the person's words.
  const MAYBE = /[@\uff20\d\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\uff10-\uff19]|[[(]\s?at\s?[\])]/i;
  const maybe = text => MAYBE.test(text) || (WORDS !== null && (WORDS.lastIndex = 0, WORDS.test(flat(text))));

  function find(source, options = {}) {
    const text = flat(source), hits = [];
    const add = (s, e, k, v) => hits.push({s, e, k, v});
    if (MAYBE.test(text)) {
      const digit = /\d/.test(text);
      if (on.email && /@|[[(]\s?at\s?[\])]/i.test(text)) emails(text, add);
      if (digit && on.card) cards(text, add, /cc-number|card-?number/i.test(options.field || ''));
      if (digit && on.ip) ips(text, add);
      if (digit && on.code) codes(text, add, options);
      if (digit && on.phone) phones(text, add, options.field && /\btel|phone|mobile/i.test(options.field) ? {...options, tel: true} : options);
    }
    if (WORDS) { WORDS.lastIndex = 0; for (let m; (m = WORDS.exec(text));) { if (!m[0]) { WORDS.lastIndex++; continue; } add(m.index, m.index + m[0].length, 'word', m[0].toLowerCase().replace(/[\s().\-/]+/g, /^[\d\s+().\-/]+$/.test(m[0]) ? '' : ' ')); } }
    if (hits.length < 2) return hits;
    // One text, one blur: where two overlap, both become one, named after the longer.
    hits.sort((a, b) => a.s - b.s || b.e - a.e);
    const out = [];
    for (const hit of hits) {
      const last = out[out.length - 1];
      if (!last || hit.s >= last.e) { out.push(hit); continue; }
      if (hit.e - hit.s > last.e - last.s) { last.k = hit.k; last.v = hit.v; }
      last.e = Math.max(last.e, hit.e);
    }
    return out;
  }
  return {find, maybe, hasCodeWord, codeAlone: text => codeAlone(flat(text)), words: WORDS !== null};
}

module.exports = {createFinder};
