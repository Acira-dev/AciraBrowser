// SPDX-License-Identifier: AGPL-3.0-only
// FIX5 (item 4, 1f): ONE decision client per composition. The quarantine gate, the runtime (its dispatcher, its permit, its question model) and the site explanation must all decide through the SAME client
// object the guard wiring made: a second client (the local one, another connection) would decide the same step differently and keep its own tables. compose.ts hands the client out through `for(...)` and
// asserts at startup that every consumer got the wiring's own object and that the consumers it knows are all served (a missing one is as wrong as a different one).

export interface ClientHandout<T extends object> {
  /** the client for `who` (recorded) */
  for(who: string): T
  /** throws when a consumer was given anything but the wiring's own client, or an expected consumer was never served */
  assertOne(expected: readonly string[]): void
}

export function clientHandout<T extends object>(own: T): ClientHandout<T> {
  const given = new Map<string, unknown>()
  return {
    for(who) {
      given.set(who, own)
      return own
    },
    assertOne(expected) {
      for (const who of expected) {
        if (!given.has(who)) throw new Error(`guard: the decision client of "${who}" was never handed out (startup assertion)`)
      }
      for (const [who, c] of given) {
        if (c !== own) throw new Error(`guard: "${who}" holds a different decision client than the guard wiring's (startup assertion)`)
      }
    },
  }
}
