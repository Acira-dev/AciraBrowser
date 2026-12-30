import { isAddressLike } from './siteMark';

/**
 * 15.1: what a tab, a Favorite or a row shows for a site that has no icon: the first letter of the site's name on a small tile in a calm color made from its address, always the same for one site.
 * It stands where the gray globe stood, so two such tabs can be told apart. The globe stays for addresses with no name at all (siteMark.ts isAddressLike), unless the tab or Favorite has a name of its own.
 */

/** Second-level names countries use the way others use .com ("bbc.co.uk" is BBC), and hosts that give every person or company a name of their own ("alice.github.io" is Alice's). */
const SECOND = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'or', 'ne', 'go', 'gob', 'gouv', 'govt', 'nom', 'mil', 'sch', 'nhs', 'ltd', 'plc', 'me', 'id', 'web', 'in', 'info']);
const PLATFORMS = ['github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app', 'web.app', 'firebaseapp.com', 'herokuapp.com', 'onrender.com', 'fly.dev', 'up.railway.app', 'streamlit.app', 'surge.sh', 'blogspot.com', 'wordpress.com', 'tumblr.com', 'substack.com', 'notion.site', 'myshopify.com', 'bandcamp.com', 'itch.io', 'atlassian.net', 'zendesk.com', 'sharepoint.com', 'slack.com', 'duckdns.org', 'ddns.net', 'synology.me', 'ts.net', 'ngrok.io', 'ngrok-free.app', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com', 'readthedocs.io'];
const PRIVATE = /\.(?:lan|local|home|internal|intranet|corp|localdomain|home\.arpa)$/;
const PLAIN = /^(?:www\d?|m|mobile)\./;

/** The label of a host a person would call the site by: "docs.python.org" is python, "grafana.home.lan" is grafana. */
export function siteLabel(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, '').replace(PLAIN, ''), labels = name.split('.');
  if (labels.length < 2 || PRIVATE.test('.' + name)) return labels[0];
  const platform = PLATFORMS.find(item => name.endsWith('.' + item));
  if (platform) return name.slice(0, -platform.length - 1).split('.').at(-1)!;
  const last = labels.length - 1, two = labels[last].length === 2 && last >= 2 && SECOND.has(labels[last - 1]);
  return labels[two ? last - 2 : last - 1];
}

const first = (text: string): string => { for (const char of text) if (/[\p{L}\p{N}]/u.test(char)) return char.toUpperCase(); return ''; };
/** The first letter of a name; digits only count for a site's own name ("9gag"), since "192.168.1.5" starting a tile with 1 reads as broken. */
const firstLetter = (text: string): string => { for (const char of text) if (/\p{L}/u.test(char)) return char.toUpperCase(); return ''; };

/** The letter for an address, or '' when a globe stands there. `name`: what the tab or Favorite is called, used only where the address itself has no name (an IP address, localhost, an address in another script). */
export function siteLetter(url: string, name = ''): string {
  let host = '';
  try { const parsed = new URL(url); if (/^https?:$/.test(parsed.protocol)) host = parsed.hostname; } catch { /* not an address */ }
  if (!host || isAddressLike(url)) return /^(?:https?|file):/i.test(url) ? firstLetter(name.replace(/^(?:https?:\/\/)?(?:localhost|[\d.]+)(?::\d+)?(?:\/\S*)?$/i, '')) : '';
  const label = siteLabel(host);
  return label.startsWith('xn--') ? firstLetter(name) : first(label);
}

/** Twelve calm hues, far enough apart to be told from each other at 16 px. */
const HUES = 12;
/** The tile's hue (OKLCH degrees) for an address: from the whole host without www, and the port, so two services on one machine or one domain differ. */
export function siteHue(url: string): number {
  let key = url;
  try { const parsed = new URL(url); key = parsed.protocol === 'file:' ? 'file' : parsed.hostname.replace(PLAIN, '') + (parsed.port ? ':' + parsed.port : ''); } catch { /* the text itself */ }
  let hash = 2166136261;
  for (let at = 0; at < key.length; at++) hash = Math.imul(hash ^ key.charCodeAt(at), 16777619);
  hash ^= hash >>> 15;
  return ((hash >>> 0) % HUES) * (360 / HUES) + 10;
}
