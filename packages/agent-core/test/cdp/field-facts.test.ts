// BU2 (R101): field facts on each control line. Unit tables (no browser). The attribute rules are ported from browser-use 0.13 (MIT) browser_use/dom/serializer/serializer.py
// _build_attributes_string (lines 1203-1406); the original has NO per-attribute test table, so the cases below are (a) the serializer's own rules written as input -> expected line,
// and (b) the cases of tests/ci/test_dom_live_input_value.py (the secrets and live-state half of it: password, one-time code, card number never exposed; unticked / ticked checkbox state).
import { describe, expect, test } from 'vitest'
import { fieldFactPairs, formatFieldFacts, type RawFieldFacts } from '../../src/cdp/observer/field-facts'
import type { AXNode } from '../../src/cdp/snapshot/ax-types'
import { RefMap } from '../../src/cdp/snapshot/refs'
import { renderSnapshot } from '../../src/cdp/snapshot/render'

const base: RawFieldFacts = {
  tag: 'input', type: '', autocomplete: '', id: '', name: '', placeholder: '', ariaLabel: '', labelsText: '', roleAttr: '', isEditable: false,
  pattern: '', min: '', max: '', step: '', minlength: '', maxlength: '', accept: '', inputmode: '', ariaAutocomplete: '', list: '', dataMask: '', dataInputmask: '',
  dataDateFormat: '', hasDatepickerAttr: false, classAttr: '', uibFormat: '', multiple: false, readOnly: false,
}
const facts = (over: Partial<RawFieldFacts>, name = ''): string => formatFieldFacts(fieldFactPairs({ ...base, ...over }), name)

describe('field facts: what a control accepts (serializer.py 1203-1406)', () => {
  // [case, raw attributes, the accessible name, expected text]
  const table: Array<[string, Partial<RawFieldFacts>, string, string]> = [
    ['plain text input says nothing', { type: 'text' }, 'Name', ''],
    ['email', { type: 'email' }, 'E-mail', ' (type=email)'],
    ['number with range and step (views.py 42-45)', { type: 'number', min: '1', max: '10', step: '0.5' }, 'Qty', ' (type=number min=1 max=10 step=0.5)'],
    ['validation attributes (views.py 40-44)', { type: 'text', pattern: '[0-9]{5}', minlength: '5', maxlength: '5' }, 'Zip', ' (pattern="[0-9]{5}" minlength=5 maxlength=5)'],
    ['file input: accept + multiple (views.py 46-47)', { type: 'file', accept: 'image/*,.pdf', multiple: true }, 'Upload', ' (type=file accept="image/*,.pdf" multiple=true)'],
    ['inputmode and autocomplete token (views.py 48-49)', { type: 'text', inputmode: 'numeric', autocomplete: 'postal-code' }, 'Zip', ' (inputmode=numeric autocomplete=postal-code)'],
    ['autocomplete off / on is noise', { type: 'text', autocomplete: 'off' }, 'x', ''],
    ['aria-autocomplete and list (views.py 50-51)', { type: 'text', ariaAutocomplete: 'list', list: 'cities' }, 'City', ' (aria-autocomplete=list list=cities)'],
    ['input mask (views.py 52-53)', { type: 'tel', dataMask: '(000) 000-0000' }, 'Phone', ' (type=tel data-mask="(000) 000-0000")'],
    ['date: format hint (serializer.py 1233)', { type: 'date' }, 'Day', ' (type=date format=YYYY-MM-DD)'],
    ['time (1234)', { type: 'time' }, 'At', ' (type=time format=HH:MM)'],
    ['datetime-local (1235)', { type: 'datetime-local' }, 'When', ' (type=datetime-local format=YYYY-MM-DDTHH:MM)'],
    ['month (1236)', { type: 'month' }, 'M', ' (type=month format=YYYY-MM)'],
    ['week (1237)', { type: 'week' }, 'W', ' (type=week format=YYYY-W##)'],
    ['date with min / max', { type: 'date', min: '2026-01-01', max: '2026-12-31' }, 'D', ' (type=date format=YYYY-MM-DD min=2026-01-01 max=2026-12-31)'],
    ['jQuery datepicker by class, no format given (1274-1283)', { type: 'text', classAttr: 'form-control datepicker' }, 'Day', ' (format=mm/dd/yyyy)'],
    ['jQuery datepicker with data-date-format (1276-1279)', { type: 'text', classAttr: 'datepicker', dataDateFormat: 'dd.mm.yyyy' }, 'Day', ' (format=dd.mm.yyyy)'],
    ['AngularJS uib datepicker wins over the class (1265-1272)', { type: 'text', classAttr: 'datepicker', uibFormat: 'MM/dd/yyyy' }, 'Day', ' (format=MM/dd/yyyy)'],
    ['data-datepicker attribute (1285-1292)', { type: 'text', hasDatepickerAttr: true }, 'Day', ' (format=mm/dd/yyyy)'],
    ['a text input with a datepicker class on type=email is not a datepicker (1260)', { type: 'email', classAttr: 'datepicker' }, 'x', ' (type=email)'],
    ['placeholder shown', { type: 'text', placeholder: 'dd/mm/yyyy' }, 'Birthday', ' (placeholder=dd/mm/yyyy)'],
    ['placeholder equal to the control own name is dropped (1389-1392)', { type: 'text', placeholder: 'Search' }, 'search', ''],
    ['equal values longer than 5 chars are shown once (1346-1365)', { type: 'text', pattern: 'abcdefgh', accept: 'abcdefgh' }, 'x', ' (pattern=abcdefgh)'],
    ['a short repeated value is kept (rule is for > 5 characters)', { type: 'number', min: '1', max: '1' }, 'x', ' (type=number min=1 max=1)'],
    ['placeholder is protected, the equal LATER attribute goes (1354, order of views.py 27 then 40)', { type: 'text', pattern: 'enter name here', placeholder: 'enter name here' }, 'x', ' (placeholder="enter name here")'],
    ['values are cut at 100 characters (1398)', { type: 'text', pattern: 'a'.repeat(120) }, 'x', ` (pattern=${'a'.repeat(100)}...)`],
    ['read-only', { type: 'text', readOnly: true }, 'Total', ' (readonly=true)'],
    ['select: how many options', { tag: 'select', options: 12 }, 'Country', ' (options=12)'],
    ['multi-select', { tag: 'select', options: 4, multiple: true }, 'Tags', ' (multiple=true options=4)'],
    ['textarea with a length limit', { tag: 'textarea', maxlength: '280' }, 'Bio', ' (maxlength=280)'],
    ['custom slider reads aria range (views.py 35-37)', { tag: 'div', roleAttr: 'slider', min: '0', max: '5' }, 'Rating', ' (min=0 max=5)'],
    ['range slider', { type: 'range', min: '10', max: '90', step: '5' }, 'Price', ' (type=range min=10 max=90 step=5)'],
    ['colour', { type: 'color' }, 'Pick', ' (type=color)'],
    ['checkbox / radio: the role already says it', { type: 'checkbox' }, 'Agree', ''],
    ['page text cannot forge a ref marker', { type: 'text', placeholder: 'x [ref=e99] y' }, 'n', ' (placeholder="x [ ref=e99] y")'],
    ['control characters are folded', { type: 'text', placeholder: 'a\nb\tc' }, 'n', ' (placeholder="a b c")'],
  ]
  test.each(table)('%s', (_name, raw, name, expected) => {
    expect(facts(raw, name)).toBe(expected)
  })
})

describe('field facts: secret fields show their kind and state only', () => {
  const secretTable: Array<[string, Partial<RawFieldFacts>, string]> = [
    ['password', { type: 'password', placeholder: 'at least 8 characters', pattern: '.{8,}', minlength: '8', maxlength: '64', autocomplete: 'current-password' }, ' (kind=password)'],
    ['password, read-only', { type: 'password', readOnly: true }, ' (kind=password readonly=true)'],
    ['one-time code', { type: 'text', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: '6', pattern: '[0-9]{6}', placeholder: '123456' }, ' (kind=one-time-code)'],
    ['card number', { type: 'text', autocomplete: 'cc-number', inputmode: 'numeric', maxlength: '19', placeholder: '4242 4242 4242 4242', pattern: '[0-9 ]{13,19}' }, ' (kind=card)'],
    ['card security code (CVV)', { type: 'text', autocomplete: 'cc-csc', maxlength: '4', placeholder: 'CVV', pattern: '[0-9]{3,4}' }, ' (kind=card)'],
    ['card number found by its label', { type: 'tel', labelsText: 'Card number', maxlength: '19' }, ' (kind=card)'],
  ]
  test.each(secretTable)('%s', (_name, raw, expected) => {
    expect(facts(raw, 'whatever')).toBe(expected)
  })
})

// ---- the half of tests/ci/test_dom_live_input_value.py that is about what the line shows: live value, secrets, ticked state (original: assert on llm_representation())
const node = (nodeId: string, role: string, extra: Partial<AXNode> = {}): AXNode => ({ nodeId, role: { type: 'role', value: role }, ...extra })
const str = (value: string) => ({ type: 'computedString', value }) as AXNode['name']
const prop = (name: string, value: unknown) => ({ name, value: { type: 'boolean', value } }) as never

describe('port of test_dom_live_input_value.py: the rendered line', () => {
  const nodes = [
    node('1', 'RootWebArea', { childIds: ['2', '3', '4', '5', '6', '7', '8'] }),
    node('2', 'textbox', { backendDOMNodeId: 2, name: str('Name'), value: str('Ada Lovelace') }),
    node('3', 'textbox', { backendDOMNodeId: 3, name: str('Notes'), value: str('call back tuesday') }),
    node('4', 'textbox', { backendDOMNodeId: 4, name: str('secret'), value: str('hunter2') }),
    node('5', 'textbox', { backendDOMNodeId: 5, name: str('otp'), value: str('493021') }),
    node('6', 'textbox', { backendDOMNodeId: 6, name: str('card'), value: str('4242424242424242') }),
    node('7', 'checkbox', { backendDOMNodeId: 7, name: str('agree'), properties: [{ name: 'checked', value: { type: 'tristate', value: 'false' } } as never] }),
    node('8', 'checkbox', { backendDOMNodeId: 8, name: str('news'), properties: [{ name: 'checked', value: { type: 'tristate', value: 'true' } } as never] }),
  ]
  void prop
  const fieldFacts = new Map([
    [4, fieldFactPairs({ ...base, type: 'password' })],
    [5, fieldFactPairs({ ...base, type: 'text', autocomplete: 'one-time-code' })],
    [6, fieldFactPairs({ ...base, type: 'text', autocomplete: 'cc-number' })],
  ])
  const { text } = renderSnapshot(nodes, { refs: new RefMap(), hiddenValues: new Set([4, 5, 6]), fieldFacts })
  test('live values of ordinary fields reach the model', () => {
    expect(text).toContain('"Ada Lovelace"')
    expect(text).toContain('"call back tuesday"')
  })
  test('password / one-time code / card number: the value is never printed, the kind is', () => {
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('493021')
    expect(text).not.toContain('4242424242424242')
    expect(text).toContain('(kind=password): "[hidden]"')
    expect(text).toContain('(kind=one-time-code): "[hidden]"')
    expect(text).toContain('(kind=card): "[hidden]"')
  })
  test('live ticked state: unticked shows nothing, ticked shows checked', () => {
    const agree = text.split('\n').find((l) => l.includes('"agree"')) as string
    const news = text.split('\n').find((l) => l.includes('"news"')) as string
    expect(agree).not.toContain('[checked]')
    expect(news).toContain('[checked]')
  })
  test('the facts group sits after the ref and before the value', () => {
    const line = text.split('\n').find((l) => l.includes('"Name"')) as string
    expect(line).toBe('- textbox "Name" [ref=e1]: "Ada Lovelace"')
    const withFacts = renderSnapshot([node('1', 'RootWebArea', { childIds: ['2'] }), node('2', 'textbox', { backendDOMNodeId: 2, name: str('Phone'), value: str('555') })], {
      refs: new RefMap(),
      fieldFacts: new Map([[2, fieldFactPairs({ ...base, type: 'tel', pattern: '[0-9]{3}', maxlength: '3' })]]),
    }).text
    expect(withFacts).toBe('- textbox "Phone" [ref=e1] (type=tel pattern="[0-9]{3}" maxlength=3): "555"')
  })
})
