// SPDX-License-Identifier: AGPL-3.0-only
// A program of the Windows system folder (taskkill.exe) for the hosted agents' process handling, by its FULL path.
//
// Where the system folder is comes from the machine itself, the agent core's own way (enterprise/windows-machine.ts: the kernel's link, the loaded modules, the usual place; no environment
// variable decides). Only those two finders are used here: nothing of the company policy is read or decided. Without the file the answer is undefined,
// and the caller does what it does when the program cannot run.
import { machineTool, systemDirectory, type MachineSeams } from '../enterprise/windows-machine'

/** Found once per process: the system folder does not move. A look that found nothing is made again at the next call. */
let folder: string | undefined

/** `<system folder>\<name>` when that file is there, else undefined. `seams` is for tests: with it nothing is remembered. */
export function systemTool(name: string, seams?: MachineSeams): string | undefined {
  if (seams) return machineTool(name, seams)
  folder ??= systemDirectory()
  return folder ? machineTool(name, {}, folder) : undefined
}
