// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13 (founder-class glitch: "a press must not move what was pressed"; the real-AI tester measured the approval card's Details at 104 px in one frame, its composer 96 px, the plan card's pencil 330 px, Not now 578 px, View 18 px,
// Watch replay 17.8 px): ONE file for every expander of the panel. Every file that draws a <details> or an aria-expanded control is listed here with the way it keeps the pressed row in place; a NEW expander (or one more in a file)
// fails this test until its place in the table is written and its press measured the same way (real pointer, px per frame: the rig measures the pressed row, Allow once / Deny, the composer and what stands under the pointer).
// KNOWN LIMITS of this static sweep (SEC-R101 point 4): a toggle that has neither <details> nor aria-expanded (a plain show/hide behind a button, a disclosure written with another attribute such as aria-pressed or aria-controls only),
// aria-expanded written by a helper that builds the attribute name from pieces, and an expander that lives in a package outside apps/agent-panel/src are NOT found; the rig's real-pointer sweep (every visible control in the dock, the
// running view and the cards) is what covers those, and a new component of that kind is reviewed by reading.
//   thread-pinned     the conversation: Messages.tsx pins the thread on pointerdown / Enter / Space / click of a summary, an [aria-expanded] or a [data-pin] (Follow.pin(), chat/follow.ts); the part opens below its row, the row keeps its place.
//   dock-opens-above  the decision card in the dock (bottom-anchored): the opened part grows UPWARD above the pressed row (flex column-reverse, ui/premium/dsnb13.css), inside its own scroller with the foot/head fade; the row, Allow once / Deny
//                     and the composer keep their place; one state change per press (no native toggle + async re-render). Measured 320 x 870 real pointer: Details open/close 0 px (was 104), Technical 0, Change rule 0 (was 78), More 0, Add files 0.
//   card-in-thread   a card of the conversation (plan card, sign-in, grant, rule change, lease): pinned like the thread (the pencil and Not now carry data-pin); Not now folds the card in 180 ms.
//   reads-only        code that only READS or animates somebody else's expander (app/keyboard.ts finds the open menu for Esc; ui/motion/b-lines.ts eases the lines of a fold; ui/ground/Ground.tsx repaints the theme ground when a fold opens): it draws none.
//   menu              a floating menu (opens over the page, moves nothing).   settings: a settings page (its own scroller).   replay-view: the inert replay's own view.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

type Kind = 'thread-pinned' | 'dock-opens-above' | 'card-in-thread' | 'menu' | 'settings' | 'replay-view' | 'reads-only'
/** file -> [number of `<details`, number of `aria-expanded`, how it keeps the pressed row in place] */
const EXPANDERS: Record<string, [number, number, Kind]> = {
  'app/App.tsx': [0, 1, 'menu'],
  'app/keyboard.ts': [0, 1, 'reads-only'],
  'approvals/ApprovalCard.tsx': [0, 6, 'dock-opens-above'],
  'chat/ChipRow.tsx': [0, 2, 'menu'],
  'chat/Composer.tsx': [0, 1, 'menu'],
  'chat/Messages.tsx': [0, 2, 'thread-pinned'],
  'chat/PlainFooter.tsx': [0, 1, 'menu'],
  'chat/ResultTable.tsx': [0, 1, 'thread-pinned'],
  'chats/ChatsPopover.tsx': [0, 2, 'menu'],
  'features/account/AccountChip.tsx': [0, 1, 'menu'],
  'features/account/AllowanceMeter.tsx': [0, 2, 'menu'],
  'features/account/PlansPage.tsx': [0, 1, 'settings'], // PLANS (24 Dec 2026): the price, renewal and cancel fold open in the pressed card and fold back on Cancel (Web Animations, 240 / 200 ms; none under Reduce motion)
  'features/account/TasksSection.tsx': [0, 1, 'settings'], // PAY2: the price and terms open below the pressed Upgrade; measured 860 and 460 px, open and close, at most 0.5 px
  'features/accounts/AccountsSettings.tsx': [0, 1, 'settings'],
  'features/accounts/ConsentCard.tsx': [0, 1, 'card-in-thread'],
  'features/accounts/GrantsList.tsx': [1, 0, 'settings'],
  'features/activity/ActivityFilters.tsx': [0, 1, 'settings'],
  'features/activity/ExportMenu.tsx': [0, 2, 'menu'],
  'features/agents/AgentsSection.tsx': [1, 0, 'settings'],
  'features/agents/LeaseCard.tsx': [1, 0, 'card-in-thread'],
  'features/audit/AuditExport.tsx': [0, 1, 'settings'],
  'features/backtest/DraftEditor.tsx': [0, 3, 'settings'],
  'features/connectors/ConnectorsSection.tsx': [0, 1, 'settings'],
  'features/connectors/DirectoryView.tsx': [1, 0, 'settings'],
  'features/import/ImportSection.tsx': [3, 0, 'settings'],
  'features/import/ImportWizard.tsx': [3, 0, 'settings'],
  'features/integrations/AccountsGroup.tsx': [2, 0, 'settings'],
  'features/integrations/ChannelsGroup.tsx': [0, 1, 'settings'],
  'features/leaves/LeavesReceipt.tsx': [0, 1, 'thread-pinned'],
  'features/model/ModelChip.tsx': [0, 3, 'menu'],
  'features/model/ModelSection.tsx': [0, 2, 'settings'],
  'features/pages/PageSheet.tsx': [0, 1, 'menu'],
  'features/pages/PagesUsed.tsx': [0, 1, 'thread-pinned'],
  'features/phone/PhoneSection.tsx': [1, 0, 'settings'],
  'features/quarantine/CardDetails.tsx': [0, 1, 'dock-opens-above'],
  'features/quarantine/HeldEffects.tsx': [2, 0, 'dock-opens-above'],
  'features/quarantine/QuarantineLine.tsx': [0, 3, 'thread-pinned'],
  'features/replay/ReplayView.tsx': [0, 3, 'replay-view'],
  'features/replay/SpeedMenu.tsx': [0, 1, 'menu'],
  'features/rules/RuleChangeCard.tsx': [0, 1, 'card-in-thread'],
  'features/rules/RuleEffect.tsx': [0, 1, 'card-in-thread'],
  'features/rules/RuleRow.tsx': [0, 3, 'settings'],
  'features/rules/RulesSettings.tsx': [0, 2, 'settings'],
  'features/rules/RulesSheet.tsx': [0, 2, 'settings'],
  'features/rules/SitePosture.tsx': [0, 1, 'settings'],
  'features/safety/SafetySettings.tsx': [1, 0, 'settings'],
  'features/schedules/ScheduleLine.tsx': [0, 1, 'menu'], // 14.12 clarity: the schedule's "…" menu (the chat's line, the Scheduled rows): a floating menu over the chat
  'features/schedules/SchedulesSection.tsx': [0, 2, 'settings'],
  'features/skills/SkillsGallery.tsx': [0, 3, 'settings'],
  'features/skills/TeachPanel.tsx': [1, 0, 'settings'],
  'features/vault/BridgesSection.tsx': [3, 1, 'settings'],
  'main.tsx': [1, 0, 'settings'],
  'permissions/PermissionCard.tsx': [0, 3, 'card-in-thread'],
  'run/ActivitySheet.tsx': [0, 1, 'thread-pinned'],
  'run/HelperRow.tsx': [0, 3, 'thread-pinned'],
  'run/InjectionBlocked.tsx': [0, 1, 'thread-pinned'],
  'run/MoreMenu.tsx': [0, 1, 'menu'],
  'run/ProtectionFold.tsx': [0, 1, 'thread-pinned'],
  'run/RunBlock.tsx': [0, 2, 'thread-pinned'], // Details, and the one line of a run that failed before its first step (the same press: it opens the facts under it)
  'run/SubagentView.tsx': [0, 1, 'thread-pinned'],
  'run/SubagentsBlock.tsx': [0, 4, 'thread-pinned'],
  'run/WorkLog.tsx': [0, 1, 'thread-pinned'],
  'settings/SettingsFold.tsx': [1, 0, 'settings'],
  'ui/MenuSelect.tsx': [0, 2, 'menu'],
  'ui/ground/Ground.tsx': [0, 1, 'reads-only'], // the theme's ground repaints its covers when a fold opens (a MutationObserver's attribute list); it draws none
  'ui/motion/d-tip.ts': [0, 1, 'reads-only'], // a button whose menu is open shows no hint
  'ui/motion/b-lines.ts': [1, 1, 'reads-only'],
}

const ROOT = path.join(__dirname, '..')
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'dev' && name !== 'node_modules') walk(p, out) }
    else if (/\.tsx?$/.test(p) && !/\.(test|d)\.tsx?$/.test(p)) out.push(p)
  }
  return out
}
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8')
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length

describe('DSNB13: every expander of the panel is in the table, and the table is true', () => {
  it('no file draws a <details> or an aria-expanded control that is not listed (a new expander needs its row and its measured press)', () => {
    const found: Record<string, [number, number]> = {}
    for (const f of walk(ROOT)) {
      const s = readFileSync(f, 'utf8')
      const d = count(s, /<details\b/g), a = count(s, /aria-expanded|ariaExpanded/g) // .ts files too; the quoted key of a props object ('aria-expanded': open) that is spread onto an element is found as well
      if (d + a > 0) found[path.relative(ROOT, f).replace(/\\/g, '/')] = [d, a]
    }
    const listed = Object.fromEntries(Object.entries(EXPANDERS).map(([k, v]) => [k, [v[0], v[1]]]))
    expect(found).toEqual(listed)
  })

  it('thread-pinned: the thread pins a press on a summary, an [aria-expanded] and a [data-pin]', () => {
    const m = read('chat/Messages.tsx')
    expect(m).toMatch(/closest\('summary, \[aria-expanded\], \[data-pin\]'\)/)
  })

  it('dock-opens-above: "Why am I asked?" and "This time" of the decision card open INSIDE the same card (one element, its inside changes), in a sheet with its own scroller and a way back', () => {
    const a = read('approvals/ApprovalCard.tsx')
    expect(a).toMatch(/sheet=\{\{/)
    expect(a).toMatch(/onBack: backToMain/)
    expect(read('approvals/askCard.css')).toMatch(/\.ac \.au-sheet \{ max-height/)
  })

  it('end of a task: the answer changes sides of the work block with a glide (data-flip), not a step', () => {
    expect(read('chat/Messages.tsx')).toMatch(/data-flip=\{`a\$\{mi\}`\}/)
    expect(read('run/RunBlock.tsx')).toMatch(/data-flip="run"/)
  })

  it('a sheet that rises from the foot of the page gives the document no scrollbar: .ap-main clips what leaves it (the helper sheet\'s 4 px rise made the page 15 px narrower for 150 ms and the question\'s facts re-wrapped: View moved 18 px)', () => {
    expect(read('ui/premium/dsnb13.css')).toMatch(/\.app\.app \.ap-main \{ overflow: clip; \}/)
  })

  it('every kind written in the table is one the header explains', () => {
    const kinds = new Set(Object.values(EXPANDERS).map(v => v[2]))
    expect([...kinds].sort()).toEqual(['card-in-thread', 'dock-opens-above', 'menu', 'reads-only', 'replay-view', 'settings', 'thread-pinned'])
  })
})
