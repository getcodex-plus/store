import { expect, it } from 'vitest'
import { convertedSubscriptionPrice, paymentLimitError } from './pricing'
import type { Settings } from './types'

it('rounds USD cents to the next CNY cent without losing single-unit remainders', () => {
  expect(convertedSubscriptionPrice(1, 1)).toBe(1)
  expect(convertedSubscriptionPrice(1, 10_000_000_000)).toBe(100)
  expect(convertedSubscriptionPrice(250, 700_000_000)).toBe(1750)
  expect(convertedSubscriptionPrice(250, 700_000_001)).toBe(1751)
  expect(convertedSubscriptionPrice(99_999_999, 99_999_999)).toBe(99_999_999)
  expect(convertedSubscriptionPrice(100_000_000, 100_000_000)).toBe(100_000_000)
})

it.each([
  [1, 12901],
  [10, 12910],
  [100, 13000],
  [1000, 13000],
] as const)(
  'rounds upward to a %i-cent step without increasing exact multiples',
  (step, expected) => {
    expect(convertedSubscriptionPrice(12901, 100_000_000, step)).toBe(expected)
    expect(convertedSubscriptionPrice(13000, 100_000_000, step)).toBe(13000)
  },
)

it('rejects invalid USD amounts, exchange rates, steps, and out-of-range results', () => {
  for (const cents of [0, -1, 1.5, NaN, Infinity, 100_000_001, Number.MAX_SAFE_INTEGER + 1])
    expect(() => convertedSubscriptionPrice(cents, 100_000_000)).toThrow()
  for (const rate of [0, -1, 1.5, NaN, Infinity, 10_000_000_001, Number.MAX_SAFE_INTEGER + 1])
    expect(() => convertedSubscriptionPrice(1, rate)).toThrow('汇率无效')
  for (const step of [0, -1, 2, 1.5, NaN, Infinity])
    expect(() => convertedSubscriptionPrice(1, 100_000_000, step as 1)).toThrow('步长无效')
  expect(() => convertedSubscriptionPrice(100_000_000, 100_000_001)).toThrow('超出')
})

it('applies inclusive limits to the external portion, skipping full wallet payments', () => {
  const settings = { paymentLimits: { alipay: { min: 100, max: 5000 } } } as Settings
  expect(paymentLimitError(settings, 'alipay', 100)).toBe('')
  expect(paymentLimitError(settings, 'alipay', 5000)).toBe('')
  expect(paymentLimitError(settings, 'alipay', 99)).toContain('单笔支付范围')
  expect(paymentLimitError(settings, 'alipay', 5001)).toContain('单笔支付范围')
  expect(paymentLimitError(settings, 'alipay', 0)).toBe('')
  expect(paymentLimitError(settings, 'balance', 10000)).toBe('')
})
it('defaults fiat payments to a ¥2,000 ceiling without reducing the crypto limit', () => {
  const settings = {} as Settings
  for (const channel of ['alipay', 'wechat'] as const) {
    expect(paymentLimitError(settings, channel, 1)).toBe('')
    expect(paymentLimitError(settings, channel, 200000)).toBe('')
    expect(paymentLimitError(settings, channel, 200001)).toContain('单笔支付范围')
    expect(paymentLimitError(settings, channel, 0)).toBe('')
  }
  expect(paymentLimitError(settings, 'balance', 332900)).toBe('')
  expect(paymentLimitError(settings, 'crypto', 332900)).toBe('')
})
