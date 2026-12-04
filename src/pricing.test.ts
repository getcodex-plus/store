import { describe, expect, it } from 'vitest'
import {
  convertedSubscriptionPrice,
  costBasedPrice,
  defaultPricingPolicy,
  formatMarkupRuleSummary,
  hasConfiguredMarkup,
  normalizePricingPolicy,
  paymentLimitError,
  priceOffer,
  pricingPolicySchema,
} from './pricing'
import { publicSettingsView } from './server/data'
import type { PricingPolicy, Settings } from './types'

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

describe('reseller markup strategy and per-SKU price adjustments', () => {
  it('computes cost-based markup using max(markup + fee, cost + minimumProfit, minimum) and rounds up', () => {
    // $20.00 @ 7.0000 = ¥140.00 cost
    // 10% markup + ¥5 fee = ¥159.00; minProfit ¥25 -> ¥165.00 wins
    expect(
      costBasedPrice(
        2000,
        { markupBps: 1000, serviceFee: 500, minimumProfit: 2500, minimum: 100, roundingStep: 100 },
        700_000_000,
      ),
    ).toBe(16500)

    // 15% markup + ¥5 fee = ¥166.00 > ¥150.00 minProfit -> ¥166.00, rounded up to ten-yuan step = ¥170.00
    expect(
      costBasedPrice(
        2000,
        { markupBps: 1500, serviceFee: 500, minimumProfit: 1000, minimum: 100, roundingStep: 1000 },
        700_000_000,
      ),
    ).toBe(17000)

    // Minimum retail floor applies to small upstream costs
    expect(
      costBasedPrice(
        100,
        { markupBps: 1000, serviceFee: 0, minimumProfit: 0, minimum: 2000, roundingStep: 1 },
        700_000_000,
      ),
    ).toBe(2000)
  })

  it('applies global markup, manual FX, per-SKU markup, and fixed-price overrides with cost protection', () => {
    const policy: PricingPolicy = {
      fxMode: 'manual',
      fxRateBps: 73000, // 7.3000
      defaultRule: {
        markupBps: 1000, // +10%
        serviceFee: 500, // +¥5
        minimumProfit: 1000, // ¥10 min profit
        minimum: 100,
        roundingStep: 100, // round up to yuan
      },
      overrides: {
        'sku-plus': {
          mode: 'fixed',
          fixedPrice: 15900, // ¥159.00
          protectCost: true,
          minimumProfit: 1500, // ¥15.00 min profit floor
        },
        'sku-loss-leader': {
          mode: 'fixed',
          fixedPrice: 10000, // ¥100.00 below cost
          protectCost: false,
          minimumProfit: 0,
        },
        'sku-upgrade': {
          mode: 'markup',
          markupBps: 800,
          serviceFee: 300,
          minimumProfit: 2000,
          minimum: 100,
          roundingStep: 100,
        },
        'sku-upgrade-bad-fixed': {
          mode: 'fixed',
          fixedPrice: 9900,
          protectCost: false,
          minimumProfit: 0,
        },
      },
    }

    // 1. Default global markup with manual FX: $20 * 7.3 = ¥146.00 cost -> *1.1 + ¥5 = ¥165.60 -> ¥166.00
    const defaultPriced = priceOffer({
      baseMinor: 2000,
      currency: 'USD',
      policy,
      product: { id: 'sku-go', pricingMode: 'fixed', upgrade: false },
    })
    expect(defaultPriced).toMatchObject({
      strategy: 'default',
      costCny: 14600,
      minProfitFloor: 15600,
      retailCny: 16600,
      profitCny: 2000,
      costProtected: false,
    })

    // 2. Fixed override when fixedPrice >= cost + minimumProfit ($18 * 7.3 = ¥131.40; floor = ¥146.40 <= ¥159.00)
    const fixedNormal = priceOffer({
      baseMinor: 1800,
      currency: 'USD',
      policy,
      product: { id: 'sku-plus', pricingMode: 'fixed', upgrade: false },
    })
    expect(fixedNormal).toMatchObject({
      strategy: 'override_fixed',
      costCny: 13140,
      minProfitFloor: 14640,
      retailCny: 15900,
      profitCny: 2760,
      costProtected: false,
    })

    // 3. Fixed override triggers cost protection when upstream cost spikes ($21 * 7.3 = ¥153.30; floor = ¥168.30 > ¥159.00)
    const fixedProtected = priceOffer({
      baseMinor: 2100,
      currency: 'USD',
      policy,
      product: { id: 'sku-plus', pricingMode: 'fixed', upgrade: false },
    })
    expect(fixedProtected).toMatchObject({
      strategy: 'override_fixed',
      costCny: 15330,
      minProfitFloor: 16830,
      retailCny: 16830,
      profitCny: 1500,
      costProtected: true,
    })

    // 4. Fixed override with protectCost: false allows exact fixed price
    const fixedUnprotected = priceOffer({
      baseMinor: 1800,
      currency: 'USD',
      policy,
      product: { id: 'sku-loss-leader', pricingMode: 'fixed', upgrade: false },
    })
    expect(fixedUnprotected).toMatchObject({
      strategy: 'override_fixed',
      costCny: 13140,
      retailCny: 10000,
      profitCny: -3140,
      costProtected: false,
    })

    // 5. Per-SKU markup override for upgrade SKU ($10 * 7.3 = ¥73.00 -> 8%+¥3=¥81.84 vs minProfit ¥20 -> ¥93.00)
    const upgradeOverride = priceOffer({
      baseMinor: 1000,
      currency: 'USD',
      policy,
      product: { id: 'sku-upgrade', pricingMode: 'input', upgrade: true },
    })
    expect(upgradeOverride).toMatchObject({
      strategy: 'override_markup',
      costCny: 7300,
      minProfitFloor: 9300,
      retailCny: 9300,
      profitCny: 2000,
    })

    // 6. Safety guard: a fixed override on an input/upgrade SKU falls back to global default markup
    const guardedUpgrade = priceOffer({
      baseMinor: 2000,
      currency: 'USD',
      policy,
      product: { id: 'sku-upgrade-bad-fixed', pricingMode: 'input', upgrade: true },
    })
    expect(guardedUpgrade).toMatchObject({
      strategy: 'default',
      costCny: 14600,
      retailCny: 16600,
    })
  })

  it('preserves identity pricing by default and validates pricing schemas cleanly', () => {
    expect(hasConfiguredMarkup(defaultPricingPolicy)).toBe(false)
    expect(formatMarkupRuleSummary(defaultPricingPolicy.defaultRule)).toBe('原价无加价')
    expect(
      priceOffer({
        baseMinor: 4937,
        currency: 'CNY',
        policy: defaultPricingPolicy,
        product: { id: 'demo-go', pricingMode: 'fixed', upgrade: false, roundingStep: 100 },
      }),
    ).toMatchObject({ costCny: 4937, retailCny: 4937, profitCny: 0 })

    expect(
      priceOffer({
        baseMinor: 2000,
        currency: 'USD',
        rateE8: 712_345_678,
        policy: defaultPricingPolicy,
        product: { id: 'demo-usd', pricingMode: 'fixed', upgrade: false, roundingStep: 100 },
      }),
    ).toMatchObject({ costCny: 14247, retailCny: 14300 })

    expect(
      pricingPolicySchema.safeParse({
        fxMode: 'auto',
        fxRateBps: 72000,
        defaultRule: defaultPricingPolicy.defaultRule,
        overrides: { constructor: { mode: 'fixed', fixedPrice: 100, protectCost: true, minimumProfit: 0 } },
      }).success,
    ).toBe(false)

    expect(normalizePricingPolicy({ invalid: true })).toEqual(defaultPricingPolicy)
  })

  it('never leaks internal pricing rules through publicSettingsView', () => {
    const publicView = publicSettingsView({
      rateBps: 300,
      settlementDays: 7,
      firstOrderOnly: false,
      supportEmail: 'support@example.com',
      alipay: true,
      wechat: true,
      crypto: false,
      fiatProvider: 'xorpay',
      emailProvider: 'resend',
      pricing: {
        ...defaultPricingPolicy,
        defaultRule: { ...defaultPricingPolicy.defaultRule, markupBps: 1500 },
      },
    })
    expect(publicView).not.toHaveProperty('pricing')
  })
})
