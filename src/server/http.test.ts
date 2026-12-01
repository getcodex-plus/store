import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { ApiError } from './config'
import { failure, parseFlatCallbackJSON } from './http'
describe('callback parser', () => {
  it('rejects duplicate fields including escaped key aliases', () => {
    expect(() => parseFlatCallbackJSON('{"amount":"1.00","amount":"100.00"}')).toThrow('重复')
    expect(() => parseFlatCallbackJSON('{"pid":"1","\\u0070id":"2"}')).toThrow('重复')
  })
  it('preserves scalar strings and normalizes JSON numbers as required by GMPay', () => {
    expect({
      ...parseFlatCallbackJSON('{"amount":"12.50","status":2,"extra":null,"name":"a, \\"b\\""}'),
    }).toEqual({ amount: '12.50', status: '2', extra: '', name: 'a, "b"' })
  })
  it('rejects nested structures, trailing garbage and invalid tokens', () => {
    for (const input of [
      '{"a":{}}',
      '{"a":[]}',
      '{"a":true}',
      '{"a":1,}',
      '{"a":1}garbage',
      '{"a":1e999}',
      '[]',
    ])
      expect(() => parseFlatCallbackJSON(input)).toThrow()
  })
})
it('never reflects provider payloads, validation input or arbitrary exception names', async () => {
  const secret = 'fixture-private-material'
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const unexpected = new Error(secret)
    unexpected.name = secret
    const invalid = z
      .string()
      .refine(() => false, secret)
      .safeParse(secret)
    for (const error of [unexpected, invalid.error, new SyntaxError(secret)]) {
      const response = failure(error)
      expect(await response.text()).not.toContain(secret)
      expect(response.headers.get('cache-control')).toContain('no-store')
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
  } finally {
    log.mockRestore()
  }
})

it('includes structured code and fieldKey on ApiError responses when provided', async () => {
  const response = failure(
    new ApiError(409, '账单姓名格式不正确', {
      code: 'quote_billing_name_invalid',
      fieldKey: 'billing_name',
    }),
  )
  expect(response.status).toBe(409)
  expect(await response.json()).toEqual({
    error: '账单姓名格式不正确',
    code: 'quote_billing_name_invalid',
    fieldKey: 'billing_name',
  })
})
