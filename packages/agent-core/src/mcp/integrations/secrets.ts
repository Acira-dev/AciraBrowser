// SPDX-License-Identifier: AGPL-3.0-only
// Where an integration's secrets (a pasted API key, OAuth tokens, a bot token) live: a SecretBox cipher inside the row, or, when the machine has
// no secure storage, MEMORY ONLY (they vanish on quit and the panel says so). Never a plain row, never a log line, never a prompt.
// Same rule as the connector manager's own secrets (mcp/client.ts) so there is one behaviour to explain.

import type { SecretBox } from '../../contracts'

export class SecretStore {
  private readonly mem = new Map<string, string>()

  constructor(private readonly box?: SecretBox) {}

  /** Secrets survive a restart. False = memory only (flag it in the view). */
  get onDisk(): boolean {
    return !!this.box && this.box.available()
  }

  /** The cipher to keep in the row, or undefined when the value is held in memory only. */
  seal(key: string, value: unknown): string | undefined {
    const json = JSON.stringify(value)
    if (this.box && this.box.available()) {
      this.mem.delete(key)
      return this.box.encrypt(json)
    }
    this.mem.set(key, json)
    return undefined
  }

  open<T>(key: string, cipher?: string): T | undefined {
    try {
      if (cipher && this.box) return JSON.parse(this.box.decrypt(cipher)) as T
      const m = this.mem.get(key)
      return m === undefined ? undefined : (JSON.parse(m) as T)
    } catch {
      return undefined
    }
  }

  forget(key: string): void {
    this.mem.delete(key)
  }
}
