// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Skills: list with the saved rules in words, edit, run, schedule, and "Save as skill" from a finished task.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Rule } from '@contracts'
import { setIpcForTests, type IpcClient } from '../../ipc/client'
import { SaveAsSkill } from './SaveAsSkill'
import { SkillsSection } from './SkillsSection'
import { feature } from './index'
import { ruleLine, type SkillView } from './model'

/** the house's menu: open it by its button, press the row */
const pick = (label: string, option: string, within_: HTMLElement = document.body) => { fireEvent.click(within(within_).getByRole('button', { name: new RegExp(`^${label}:`) })); fireEvent.click(within(document.body).getByRole('option', { name: option })) }
/** a date or time is taken when the field is left */
const typeIn = (field: HTMLElement, text: string) => { fireEvent.change(field, { target: { value: text } }); fireEvent.blur(field) }

const rule = (over: Partial<Rule> = {}): Rule => ({ id: 'r1', revision: 1, layer: 'task', scope: 'website', origin: 'https://shop.example', actionClass: 'read', decision: 'allow', locked: false, source: 'skill', createdAt: 1, ...over })
const skill = (over: Partial<SkillView> = {}): SkillView => ({ id: 'k1', name: 'Order status', description: 'Look up my order', prompt: 'Check my order status', startUrl: 'https://shop.example/orders', taskRules: [rule(), rule({ id: 'r2', actionClass: 'purchase', decision: 'block', origin: undefined })], posture: 'ask_first', createdAt: 1, ...over })

let handlers: Record<string, (p: any) => unknown>
let invoke: ReturnType<typeof vi.fn>
let list: SkillView[]
beforeEach(() => {
  list = [skill()]
  handlers = { 'skills.list': () => list }
  invoke = vi.fn(async (name: string, payload: unknown) => {
    const h = handlers[name]
    if (!h) throw new Error(`no handler ${name}`)
    return h(payload)
  })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'] })
})
afterEach(() => setIpcForTests(undefined))
const calls = (n: string) => invoke.mock.calls.filter((c) => c[0] === n).map((c) => c[1])

describe('ruleLine', () => {
  it('describes a saved rule from its fields only', () => {
    expect(ruleLine(rule())).toBe('Allow: Read a page (shop.example)')
    expect(ruleLine(rule({ actionClass: 'purchase', decision: 'block', origin: undefined }))).toBe('Never allow: Pay or buy')
    expect(ruleLine(rule({ actionClass: 'click', decision: 'ask' }))).toBe('Ask before: Click (shop.example)')
  })
})

describe('Skills section', () => {
  it('lists skills with task, start page and the rules you approved in plain words', async () => {
    render(<SkillsSection />)
    const items = await screen.findByRole('list', { name: 'Skills' })
    expect(within(items).getByText('Order status')).toBeInTheDocument()
    expect(within(items).getByText('Check my order status')).toBeInTheDocument()
    expect(within(items).getByText('Starts at https://shop.example/orders')).toBeInTheDocument()
    const rules = within(items).getByRole('list', { name: 'Rules of Order status' })
    expect(within(rules).getByText('Allow: Read a page (shop.example)')).toBeInTheDocument()
    expect(within(rules).getByText('Never allow: Pay or buy')).toBeInTheDocument()
  })

  it('Run starts it through main and says where it opens; Delete removes it', async () => {
    handlers['skills.run'] = () => ({ ok: true, runId: 'r', chatId: 'c' })
    handlers['skills.delete'] = () => {
      list = []
      return { ok: true }
    }
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))
    await waitFor(() => expect(calls('skills.run')).toEqual([{ id: 'k1' }]))
    expect(await screen.findByRole('status')).toHaveTextContent('Started “Order status”')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    // 14.12 clarity: deleting a skill asks once ("Delete the skill “Order status”? This can't be undone."), as a schedule or a chat does
    expect(calls('skills.delete')).toEqual([])
    expect(screen.getByTestId('skill-confirm')).toHaveTextContent('Delete the skill “Order status”? This can\'t be undone.')
    fireEvent.click(within(screen.getByTestId('skill-confirm')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(calls('skills.delete')).toEqual([{ id: 'k1' }]))
    expect(await screen.findByText(/No skills yet/)).toBeInTheDocument()
  })

  it('Edit sends the changed fields with the id; rules are not editable here', async () => {
    handlers['skills.save'] = () => ({ ok: true })
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Order lookup' } })
    fireEvent.change(screen.getByLabelText('Posture'), { target: { value: 'read_only' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('skills.save')).toHaveLength(1))
    expect(calls('skills.save')[0]).toEqual({ id: 'k1', name: 'Order lookup', description: 'Look up my order', prompt: 'Check my order status', startUrl: 'https://shop.example/orders', posture: 'read_only' })
  })

  it('Schedule saves a schedule that references the skill (no prompt copy)', async () => {
    handlers['schedules.upsert'] = () => ({ ok: true })
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Schedule' }))
    pick('Repeat', 'Daily')
    typeIn(screen.getByLabelText('Time'), '7:45')
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    await waitFor(() => expect(calls('schedules.upsert')).toHaveLength(1))
    expect(calls('schedules.upsert')[0]).toEqual({ schedule: { title: 'Order status', prompt: '', skillId: 'k1', spec: { kind: 'daily', hour: 7, minute: 45 } } })
    expect(await screen.findByRole('status')).toHaveTextContent('Scheduled.')
  })

  // RULED 25 Dec 2026 (review round, small e)
  it('a time that is over is said until the person changes the time', async () => {
    handlers['schedules.upsert'] = () => ({ ok: false, code: 'invalid_schedule', message: 'That time has already passed.' })
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Schedule' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(await screen.findByText('That time has already passed.')).toBeInTheDocument()
    pick('Repeat', 'Daily')
    expect(screen.queryByText('That time has already passed.')).toBeNull()
  })

  it('shows main’s refusal in plain words', async () => {
    handlers['skills.run'] = () => ({ ok: false, code: 'not_found', message: 'No such skill.' })
    render(<SkillsSection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No such skill.')
  })

  it('registers the settings section and the Save as skill result action', () => {
    const f = feature as any
    expect(f.settings.id).toBe('skills')
    expect(f.resultActions).toEqual([SaveAsSkill])
  })
})

describe('Save as skill (result action)', () => {
  it('asks for a name, sends only the run id and the name, and confirms', async () => {
    handlers['skills.save'] = (p) => ({ ok: true, skill: { name: p.name } })
    render(<SaveAsSkill runId="run-7" chatId="chat-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as skill' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'Morning check' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('skills.save')).toEqual([{ fromRunId: 'run-7', name: 'Morning check' }]))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved as skill “Morning check”. Type / in the composer to use it.')
  })

  it('says when permissions given for that one task were not kept (they never become standing)', async () => {
    handlers['skills.save'] = (p) => ({ ok: true, skill: { name: p.name, droppedGrants: 2 } })
    render(<SaveAsSkill runId="run-7" chatId="chat-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as skill' }))
    fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'Order status' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('2 permissions you gave for that one task were not kept. The skill asks before those steps when you run it; a scheduled run leaves them out.')
  })

  it('a task whose details are gone says so plainly; Cancel closes the form', async () => {
    handlers['skills.save'] = () => ({ ok: false, code: 'no_run', message: 'x' })
    render(<SaveAsSkill runId="run-7" chatId="chat-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as skill' }))
    fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('cannot be saved as a skill')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Save as skill' })).toBeInTheDocument()
  })
})
