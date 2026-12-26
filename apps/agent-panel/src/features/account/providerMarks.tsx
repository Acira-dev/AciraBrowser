// SPDX-License-Identifier: AGPL-3.0-only
// The official marks of the three sign-in providers, as the unaltered files they publish (./marks/*.svg): Google's four-colour G, Microsoft's four squares, GitHub's mark (one colour, drawn in the
// text colour so it reads in light and dark). Never recoloured, stretched or redrawn (their brand rules). Shown only for the providers this build enables.
import './providerMarks.css'

const RAW = import.meta.glob('./marks/*.svg', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
const MARKS: Record<string, string> = {}
for (const [file, svg] of Object.entries(RAW)) MARKS[file.slice(file.lastIndexOf('/') + 1).replace(/\.svg$/, '')] = svg.trim()

export type Provider = 'google' | 'microsoft' | 'github'
/** The order the buttons are in: Google, Microsoft, GitHub. */
export const PROVIDER_ORDER: readonly Provider[] = ['google', 'microsoft', 'github']
export const PROVIDER_NAME: Record<Provider, string> = { google: 'Google', microsoft: 'Microsoft', github: 'GitHub' }

export function ProviderMark({ provider }: { provider: Provider }) {
  return <span className="ap-pmark" data-provider={provider} aria-hidden="true" dangerouslySetInnerHTML={{ __html: MARKS[provider] ?? '' }} />
}
