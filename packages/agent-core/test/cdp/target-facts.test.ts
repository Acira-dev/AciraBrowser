import { describe, expect, test } from 'vitest'
import {
  classifyField,
  roleOfElement,
  tokenize,
} from '../../src/cdp/target-facts'

const base = {
  tag: 'input',
  type: 'text',
  autocomplete: '',
  id: '',
  name: '',
  placeholder: '',
  ariaLabel: '',
  labelsText: '',
  roleAttr: '',
  isEditable: false,
}

const c = (over: Partial<typeof base>) => classifyField({ ...base, ...over })

describe('tokenize', () => {
  test('splits camelCase, dashes, underscores', () => {
    expect(tokenize('cardNumber', 'cc-exp_date')).toEqual(['card', 'number', 'cc', 'exp', 'date'])
  })
})

describe('classifyField: credentials', () => {
  test('type=password', () => {
    expect(c({ type: 'password' })).toEqual({ isCredentialField: true, isPaymentField: false, isOtpField: false })
  })
  test('autocomplete current-password / new-password', () => {
    expect(c({ autocomplete: 'current-password' }).isCredentialField).toBe(true)
    expect(c({ autocomplete: 'new-password' }).isCredentialField).toBe(true)
  })
  test('name tokens: password, pwd, pin', () => {
    expect(c({ name: 'user_pwd' }).isCredentialField).toBe(true)
    expect(c({ placeholder: 'Enter your PIN' }).isCredentialField).toBe(true)
    expect(c({ id: 'loginPassword' }).isCredentialField).toBe(true)
  })
  test('a "Forgot password?" link or button is not a credential field', () => {
    expect(c({ tag: 'a', type: '', labelsText: 'Forgot password?' }).isCredentialField).toBe(false)
    expect(c({ tag: 'button', type: 'submit', name: 'password_reset' }).isCredentialField).toBe(false)
    expect(c({ type: 'submit', name: 'password' }).isCredentialField).toBe(false)
  })
  test('username is not a credential', () => {
    expect(c({ autocomplete: 'username', name: 'username' })).toEqual({ isCredentialField: false, isPaymentField: false, isOtpField: false })
  })
})

describe('classifyField: OTP', () => {
  test('autocomplete=one-time-code is OTP and credential', () => {
    expect(c({ autocomplete: 'one-time-code' })).toEqual({ isCredentialField: true, isPaymentField: false, isOtpField: true })
  })
  test('otp / 2fa / totp tokens', () => {
    for (const name of ['otp', 'totp_code', 'two-factor-2fa', 'mfa']) {
      const r = c({ name })
      expect(r.isOtpField).toBe(true)
      expect(r.isCredentialField).toBe(true)
    }
  })
  test('"verification code" and "security code" labels', () => {
    expect(c({ labelsText: 'Verification code' }).isOtpField).toBe(true)
    expect(c({ placeholder: 'SMS code' }).isOtpField).toBe(true)
  })
  test('a bare "code" (coupon / promo / zip) is not an OTP', () => {
    expect(c({ name: 'code' }).isOtpField).toBe(false)
    expect(c({ name: 'coupon_code' }).isOtpField).toBe(false)
    expect(c({ labelsText: 'Promo code' }).isOtpField).toBe(false)
    expect(c({ name: 'zip_code' }).isOtpField).toBe(false)
  })
})

describe('classifyField: payment', () => {
  test('autocomplete cc-*', () => {
    for (const autocomplete of ['cc-number', 'cc-exp', 'cc-csc', 'cc-name', 'cc-exp-month']) {
      expect(c({ autocomplete }).isPaymentField).toBe(true)
    }
  })
  test('name tokens', () => {
    expect(c({ name: 'cardnumber' }).isPaymentField).toBe(true)
    expect(c({ name: 'card_number' }).isPaymentField).toBe(true)
    expect(c({ id: 'cvv' }).isPaymentField).toBe(true)
    expect(c({ placeholder: 'CVC' }).isPaymentField).toBe(true)
    expect(c({ labelsText: 'Expiry date' }).isPaymentField).toBe(true)
    expect(c({ name: 'iban' }).isPaymentField).toBe(true)
    expect(c({ labelsText: 'Name on card' }).isPaymentField).toBe(true)
    expect(c({ labelsText: 'Security code' }).isPaymentField).toBe(true)
  })
  test('hosted fields named only "Expiration" or "MM/YY" (no word card) are payment', () => {
    expect(c({ name: 'expiration' }).isPaymentField).toBe(true)
    expect(c({ id: 'expiration-date' }).isPaymentField).toBe(true)
    expect(c({ labelsText: 'Expiration' }).isPaymentField).toBe(true)
    expect(c({ ariaLabel: 'Expiration date' }).isPaymentField).toBe(true)
    expect(c({ placeholder: 'MM/YY' }).isPaymentField).toBe(true)
    expect(c({ placeholder: 'MM / YY' }).isPaymentField).toBe(true)
    expect(c({ placeholder: 'MM / YYYY' }).isPaymentField).toBe(true)
    expect(c({ placeholder: 'MM/AA' }).isPaymentField).toBe(true)
    expect(c({ name: 'cc-exp-mm-yy' }).isPaymentField).toBe(true)
    expect(c({ tag: 'div', type: '', roleAttr: 'textbox', ariaLabel: 'Expiration' }).isPaymentField).toBe(true)
  })

  test('date-of-birth style fields are not mistaken for a card expiry', () => {
    for (const placeholder of ['MM/DD/YYYY', 'DD/MM/YY', 'MM/DD/YY', 'DD/MM/YYYY']) {
      expect(c({ placeholder }).isPaymentField, placeholder).toBe(false)
    }
    expect(c({ name: 'birthdate', placeholder: 'MM/DD/YYYY' }).isPaymentField).toBe(false)
    expect(c({ name: 'month' }).isPaymentField).toBe(false)
  })

  test('buttons and links that merely say expiration are not fields', () => {
    expect(c({ tag: 'a', type: '', labelsText: 'Check your card expiration policy' }).isPaymentField).toBe(false)
    expect(c({ tag: 'button', type: 'submit', name: 'expiration' }).isPaymentField).toBe(false)
  })

  test('an email Cc field is not payment', () => {
    expect(c({ name: 'cc', labelsText: 'Cc' }).isPaymentField).toBe(false)
    expect(c({ name: 'cc_recipients', labelsText: 'Cc (email recipients)' }).isPaymentField).toBe(false)
  })
  test('ordinary fields are neither', () => {
    expect(c({ name: 'fullname' })).toEqual({ isCredentialField: false, isPaymentField: false, isOtpField: false })
    expect(c({ name: 'search', type: 'search' })).toEqual({ isCredentialField: false, isPaymentField: false, isOtpField: false })
    expect(c({ tag: 'textarea', name: 'notes' }).isPaymentField).toBe(false)
  })
  test('role=textbox custom widgets and contenteditable count as text entry', () => {
    expect(c({ tag: 'div', type: '', roleAttr: 'textbox', ariaLabel: 'Card number' }).isPaymentField).toBe(true)
    expect(c({ tag: 'div', type: '', isEditable: true, ariaLabel: 'Password' }).isCredentialField).toBe(true)
  })
})

describe('roleOfElement', () => {
  test('maps tags and input types', () => {
    expect(roleOfElement({ tag: 'a', type: '', roleAttr: '' })).toBe('link')
    expect(roleOfElement({ tag: 'input', type: 'submit', roleAttr: '' })).toBe('button')
    expect(roleOfElement({ tag: 'input', type: 'checkbox', roleAttr: '' })).toBe('checkbox')
    expect(roleOfElement({ tag: 'select', type: '', roleAttr: '' })).toBe('combobox')
    expect(roleOfElement({ tag: 'div', type: '', roleAttr: 'tab' })).toBe('tab')
  })
})
