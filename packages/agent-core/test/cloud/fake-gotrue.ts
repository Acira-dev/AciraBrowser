// SPDX-License-Identifier: AGPL-3.0-only
// INS12: what the REAL sign-in service answers to GET /auth/v1/authorize?provider=X (proven against the live service with an unauthenticated GET): google, github and azure redirect to their sign-in page;
// anything else, `microsoft` included, is a 400 validation_failed "Unsupported provider". A fake of the service used by the cloud tests must go through this, never accept any name.
export const REAL_PROVIDERS = ['google', 'github', 'azure'] as const
const LOCATION: Record<string, string> = { google: 'https://accounts.google.com/o/oauth2/v2/auth', github: 'https://github.com/login/oauth/authorize', azure: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' }

export function fakeAuthorize(address: string): { status: number; location?: string; body?: { code: number; error_code: string; msg: string } } {
  const p = new URL(address).searchParams.get('provider') ?? ''
  if ((REAL_PROVIDERS as readonly string[]).includes(p)) return { status: 302, location: LOCATION[p]! }
  return { status: 400, body: { code: 400, error_code: 'validation_failed', msg: 'Unsupported provider' } }
}
