import { describe, expect, it } from 'vitest'
import {
  compactQuoteFieldAnswers,
  declineFieldKey,
  isValidBillingName,
  quoteFieldError,
  validateQuoteFieldAnswers,
} from './quote-fields'
import type { QuoteField } from './types'

const sessionField: QuoteField = {
  key: 'session',
  label: 'ChatGPT Session',
  type: 'credential',
  control: 'textarea',
  maxLength: 65536,
}

const billingNameField: QuoteField = {
  key: 'billing_name',
  label: '账单姓名',
  type: 'text',
  maxLength: 64,
  optional: true,
}

const creditsField: QuoteField = {
  key: 'codex_credits_quantity',
  label: 'Codex 额度数量',
  type: 'integer_step',
  min: 250,
  max: 250_000,
  step: 250,
}

describe('quote field helpers', () => {
  it('validates billing_name with the same Unicode and length rules as misebako-aicdk', () => {
    expect(isValidBillingName('Jane Doe')).toBe(true)
    expect(isValidBillingName("O'Connor-Smith Jr.")).toBe(true)
    expect(isValidBillingName('张三')).toBe(true)
    expect(isValidBillingName('  José   García  ')).toBe(true)
    expect(isValidBillingName('A'.repeat(64))).toBe(true)

    expect(isValidBillingName('')).toBe(false)
    expect(isValidBillingName('   ')).toBe(false)
    expect(isValidBillingName('12345')).toBe(false)
    expect(isValidBillingName('Jane2 Doe')).toBe(false)
    expect(isValidBillingName('...')).toBe(false)
    expect(isValidBillingName('Jane@Doe')).toBe(false)
    expect(isValidBillingName('Jane\nDoe')).toBe(false)
    expect(isValidBillingName('A'.repeat(65))).toBe(false)
  })

  it('drops blank optional answers and validates required vs optional fields', () => {
    const fields = [sessionField, billingNameField]
    const compacted = compactQuoteFieldAnswers(fields, {
      session: '{"user":{"email":"a@example.com"}}',
      billing_name: '   ',
    })
    expect(compacted).toEqual({ session: '{"user":{"email":"a@example.com"}}' })
    expect(validateQuoteFieldAnswers(fields, compacted)).toBe(true)
    expect(
      validateQuoteFieldAnswers(fields, {
        session: '{"user":{"email":"a@example.com"}}',
        billing_name: 'Jane Doe',
      }),
    ).toBe(true)
    expect(validateQuoteFieldAnswers(fields, { billing_name: 'Jane Doe' })).toBe(false)
    expect(
      validateQuoteFieldAnswers(fields, {
        session: '{"user":{"email":"a@example.com"}}',
        unknown_key: 'x',
      }),
    ).toBe(false)
  })

  it('validates client-side field errors for optional billing_name and required step fields', () => {
    expect(quoteFieldError(billingNameField, '')).toBe('')
    expect(quoteFieldError(billingNameField, '   ')).toBe('')
    expect(quoteFieldError(billingNameField, 'Jane Doe')).toBe('')
    expect(quoteFieldError(billingNameField, '12345')).toContain('账单姓名')

    expect(quoteFieldError(creditsField, '')).toBe('请填写Codex 额度数量')
    expect(quoteFieldError(creditsField, '251')).toContain('250')
    expect(quoteFieldError(creditsField, '500')).toBe('')
  })

  it('maps quote decline codes to matching form fields', () => {
    const fields = [sessionField, billingNameField, creditsField]
    expect(declineFieldKey('quote_billing_name_invalid', fields)).toBe('billing_name')
    expect(declineFieldKey('quote_codex_credits_quantity_invalid', fields)).toBe(
      'codex_credits_quantity',
    )
    expect(declineFieldKey('quote_session_expired', fields)).toBe('session')
    expect(declineFieldKey('quote_session_invalid', fields)).toBe('session')
    expect(declineFieldKey('quote_unknown_invalid', fields)).toBeUndefined()
    expect(declineFieldKey('quote_blocked_region', fields)).toBeUndefined()
  })
})
