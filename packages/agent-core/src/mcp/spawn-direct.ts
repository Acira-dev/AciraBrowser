// SPDX-License-Identifier: AGPL-3.0-only
// What the MCP SDK's stdio transport starts a connector's program with (scripts/build.mjs aliases the SDK's `cross-spawn` to this file). cross-spawn would run a Windows `.cmd` / `.bat` file
// (`npx` is npx.cmd) through `cmd.exe /d /s /c`. Founder ruling, 3 Dec 2026: the agent never starts the command prompt. So: the program itself, never a shell; a .cmd / .bat file on Windows is
// refused with a sentence the connector's panel shows. A native program (.exe, or anything on macOS and Linux) starts as before.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

export const SHIM_REFUSAL = 'This program starts through the Windows command prompt (a .cmd or .bat file), which Acira never uses. Use a native .exe version of it.'

/** On Windows: a .cmd / .bat file (also spelled with trailing dots or spaces), or a script host named as the program itself (cmd, powershell, wscript ...), is refused. */
export function refusedOnWindows(command: string): boolean {
  const base = (command.split(/[\\/]/).pop() ?? '').replace(/[. ]+$/, '')
  return /\.(cmd|bat)$/i.test(base) || /^(?:cmd|command|powershell|pwsh|wscript|cscript|mshta|rundll32|regsvr32|wmic|msbuild|csc|vbc|installutil)(?:\.(?:exe|com))?$/i.test(base)
}

export default function spawn(command: string, args: readonly string[] = [], options: SpawnOptions = {}): ChildProcess {
  if (process.platform === 'win32' && refusedOnWindows(command)) throw Object.assign(new Error(SHIM_REFUSAL), { code: 'EACIRASHIM' })
  return nodeSpawn(command, [...args], { ...options, shell: false })
}
