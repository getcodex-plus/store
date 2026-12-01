import type { QuoteField } from './types'

export const BILLING_NAME_KEY = 'billing_name'
export const BILLING_NAME_MAX = 64
export const CREDENTIAL_DEFAULT_MAX_CHARS = 32_768
export const TEXT_DEFAULT_MAX_CHARS = 256

const utf8Encoder = new TextEncoder()
const FIELD_DECLINE_RE = /^quote_([a-z][a-z0-9_]{0,31})_invalid$/

export function resolvedQuoteFieldType(
  field: Pick<QuoteField, 'type' | 'options'>,
): NonNullable<QuoteField['type']> {
  return field.type ?? (field.options ? 'select' : 'text')
}

export function isIntegerStepValid(
  field: Pick<QuoteField, 'type' | 'options' | 'min' | 'max' | 'step'>,
  raw: string | undefined,
): boolean {
  if (resolvedQuoteFieldType(field) !== 'integer_step') return true
  if (!raw || !/^[1-9]\d{0,9}$/.test(raw)) return false
  const count = Number(raw)
  const min = field.min ?? 1
  const max = field.max ?? Number.MAX_SAFE_INTEGER
  const step = field.step ?? 1
  return Number.isSafeInteger(count) && count >= min && count <= max && (count - min) % step === 0
}

/**
 * Matches misebako-aicdk's `parseBillName` rule: NFC, no control/format chars,
 * trimmed with collapsed whitespace, 1..maxLength code points, letters/marks/
 * spaces/periods/hyphens/apostrophes only, and at least one letter.
 */
export function isValidBillingName(raw: string, maxLength = BILLING_NAME_MAX): boolean {
  const normalized = raw.normalize('NFC')
  if (/\p{C}/u.test(normalized)) return false
  const name = normalized.trim().split(/\s+/u).filter(Boolean).join(' ')
  if (!name) return false
  return (
    [...name].length <= maxLength &&
    /^[\p{L}\p{M} .'\u2018\u2019-]+$/u.test(name) &&
    /\p{L}/u.test(name)
  )
}

function isBlank(raw: unknown): boolean {
  return typeof raw !== 'string' || raw.trim().length === 0
}

/**
 * Drops blank answers for optional fields so they are omitted when requesting a quote.
 * Required fields and unknown keys are preserved for `validateQuoteFieldAnswers`.
 */
export function compactQuoteFieldAnswers(
  fields: readonly Pick<QuoteField, 'key' | 'optional'>[],
  inputs: Record<string, string>,
): Record<string, string> {
  const optional = new Set(
    fields.filter((field) => field.optional === true).map((field) => field.key),
  )
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(inputs)) {
    if (!(optional.has(key) && isBlank(value))) kept[key] = value
  }
  return kept
}

/**
 * Matches Misebako's `validateQuoteFieldAnswers`: every required field must be present
 * and non-blank, optional fields may be omitted or blank, unknown keys are rejected.
 */
export function validateQuoteFieldAnswers(
  fields: readonly QuoteField[],
  inputs: Record<string, string>,
): boolean {
  const keys = new Set(fields.map((field) => field.key))
  if (Object.keys(inputs).some((key) => !keys.has(key))) return false
  for (const field of fields) {
    if (!Object.hasOwn(inputs, field.key)) {
      if (field.optional === true) continue
      return false
    }
    const raw = inputs[field.key]
    if (typeof raw !== 'string') return false
    if (field.optional === true && isBlank(raw)) continue
    const kind = resolvedQuoteFieldType(field)
    if (kind === 'select') {
      if (!field.options?.includes(raw)) return false
    } else if (kind === 'integer_step') {
      if (!isIntegerStepValid(field, raw)) return false
    } else if (kind === 'credential') {
      const trimmed = raw.trim()
      const limit = field.maxLength ?? CREDENTIAL_DEFAULT_MAX_CHARS
      if (!trimmed.length || trimmed.length > limit) return false
      if (utf8Encoder.encode(trimmed).byteLength > limit * 8) return false
    } else {
      const trimmed = raw.trim()
      const limit = field.maxLength ?? TEXT_DEFAULT_MAX_CHARS
      if (!trimmed.length || trimmed.length > limit || /[\p{Cc}]/u.test(trimmed)) return false
    }
  }
  return true
}

export function quoteFieldError(field: QuoteField, raw: string): string {
  const value = raw.trim()
  if (!value) return field.optional ? '' : `请填写${field.label}`
  const kind = resolvedQuoteFieldType(field)
  if (kind === 'integer_step') {
    const min = field.min ?? 1
    const max = field.max ?? Number.MAX_SAFE_INTEGER
    const step = field.step ?? 1
    if (!isIntegerStepValid(field, value))
      return `${field.label}应为 ${min} 至 ${max} 之间的整数，每次递增 ${step}`
  } else if (kind === 'select') {
    if (!field.options?.includes(value)) return `请选择有效的${field.label}`
  } else if (kind === 'credential') {
    const limit = field.maxLength ?? CREDENTIAL_DEFAULT_MAX_CHARS
    if (value.length > limit) return `${field.label}最多可填 ${limit} 个字符`
  } else {
    const limit = field.maxLength ?? TEXT_DEFAULT_MAX_CHARS
    if (/[\p{Cc}]/u.test(value)) return `${field.label}不能包含控制字符`
    if (field.key === BILLING_NAME_KEY) {
      if (!isValidBillingName(raw, field.maxLength ?? BILLING_NAME_MAX))
        return `账单姓名最多 ${field.maxLength ?? BILLING_NAME_MAX} 个字符，至少包含一个字母或汉字，可使用空格、句点、连字符或撇号，也可留空`
    } else if (value.length > limit) {
      return `${field.label}最多可填 ${limit} 个字符`
    }
  }
  return ''
}

export function declineFieldKey(
  code: string | undefined,
  fields: readonly Pick<QuoteField, 'key' | 'type'>[],
): string | undefined {
  if (!code) return undefined
  if (code === 'quote_session_expired' || code === 'quote_session_invalid') {
    return fields.find((field) => field.key === 'session' && field.type === 'credential')?.key
  }
  const match = FIELD_DECLINE_RE.exec(code)
  if (!match) return undefined
  return fields.find((field) => field.key === match[1])?.key
}
