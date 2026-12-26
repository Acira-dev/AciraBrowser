// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Settings › Acira (98 D13): the panel has no settings sheet of its own; the agent view draws the rows of the page the browser's Settings
// names. Every section Acira registers belongs to exactly one page (so nothing of the old sheet is lost), Import and Help & shortcuts are
// pages, and every "Settings ›" section id maps to its page.
import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, beforeEach } from 'vitest'
import { getRegistry, setRegistryForTests, type Registry } from '../app/registry'
import { appStore } from '../state/app'
import { pageForSection, SETTINGS_SECTION_IDS } from './pages'
import { BROWSER_PAGES, SettingsSheet } from './SettingsSheet'
import { setGateSnapshot as seedGate } from '../features/account/gate'
import { initialSnapshot as seedInitial } from '../features/account/model'

afterEach(() => { setRegistryForTests(undefined); appStore.set(s => ({ ...s, surfaceSection: undefined })) })

beforeEach(() => {
  seedGate(seedInitial(), false) // INS13: the account is read (a build with no account service): the agent is not held back by an unknown account
})

describe('Settings › Acira pages', () => {
  it('Import and Help & shortcuts are pages; Help holds Quick Ask, Help, Security checks (99 RUL-2: no test report at the end of Rules) and About', () => {
    expect(BROWSER_PAGES.import).toEqual(['import'])
    expect(BROWSER_PAGES.help).toEqual(['quick-ask', 'help', 'safety', 'about'])
    expect(BROWSER_PAGES.rules).toEqual(['rules'])
  })

  it('pages.ts agrees with BROWSER_PAGES for every section, in both directions', () => {
    for (const [page, sections] of Object.entries(BROWSER_PAGES)) for (const id of sections) expect(pageForSection(id), `${id} is on ${page}`).toBe(page)
    const placed = Object.values(BROWSER_PAGES).flat()
    expect([...SETTINGS_SECTION_IDS].sort()).toEqual([...placed].sort())
    expect(pageForSection('nope')).toBeUndefined()
    expect(pageForSection(undefined)).toBeUndefined()
  })

  it('every settings section the features register sits on a page: nothing is reachable only from a retired sheet', () => {
    const placed = new Set(Object.values(BROWSER_PAGES).flat())
    const orphans = getRegistry().settings.map(s => s.id).filter(id => !placed.has(id))
    expect(orphans).toEqual([])
  })

  it('draws the rows of the page the browser asked for, the first section as the page and the others as its groups', () => {
    const reg = { settings: ['quick-ask', 'help', 'about'].map(id => ({ id, title: id === 'quick-ask' ? 'Quick Ask' : id === 'help' ? 'Help & feedback' : 'About', description: `${id} lede`, Component: () => <p>{id} rows</p> })), eventRenderers: {}, resultActions: [], approvalExtras: [], composerChips: [] } as unknown as Registry
    setRegistryForTests(reg)
    appStore.set(s => ({ ...s, surfaceSection: 'help' }))
    const { container } = render(<SettingsSheet embedded />)
    expect(screen.getByRole('region', { name: 'Acira settings' })).toHaveAttribute('data-page', 'help')
    expect(screen.getByText('quick-ask rows')).toBeInTheDocument()
    expect(screen.getByText('help rows')).toBeInTheDocument()
    expect(screen.getByText('about rows')).toBeInTheDocument()
    // the lead section carries no heading (the browser drew the page title); the others are group heads
    expect(screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)).toEqual(['Help & feedback', 'About'])
    // no sheet chrome of the panel's own: no Back, no Close, no home list
    expect(container.querySelector('.ap-settings__home, .ap-settings__head, [role="dialog"]')).toBeNull()
  })

  it('says so, instead of drawing nothing, for a page it does not know', () => {
    appStore.set(s => ({ ...s, surfaceSection: 'appearance' }))
    render(<SettingsSheet />)
    expect(screen.getByText(/isn’t available right now/)).toBeInTheDocument()
  })
})

describe('Settings > Model: "Let other apps control Acira" is inside Advanced', () => {
  it('the agents section is not a group of its own on the Model page; the page places it inside the Advanced fold', () => {
    expect(getRegistry().settings.find(s => s.id === 'agents')?.within).toBe('model')
    appStore.set(s => ({ ...s, surfaceSection: 'model' }))
    const { container } = render(<SettingsSheet embedded />)
    const groups = [...container.querySelectorAll('section.ap-settings__page')].map(s => s.id)
    expect(groups).not.toContain('settings-section-agents')
    // RULED 12 Dec 2026 (the team): the switch is a required feature and sits in its own visible section, NOT inside the closed Advanced fold
    expect(container.querySelector('details.ap-adv #settings-section-agents')).toBeNull()
    expect(container.querySelector('#settings-section-agents')).not.toBeNull()
    expect(container.querySelector('details.ap-adv')?.hasAttribute('open')).toBe(false)
  })
})
