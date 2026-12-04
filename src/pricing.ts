import { z } from 'zod'
import type {
  Channel,
  MarkupRule,
  PricingPolicy,
  Product,
  RoundingStep,
  Settings,
  SkuPricingOverride,
} from './types'
import { channels, money } from './lib'

export const demoPlanPrices: Record<string, number> = {
  go: 4800,
  plus: 13500,
  pro5: 67800,
  pro20: 121000,
  promax: 326000,
}

export const defaultPaymentLimits = {
  alipay: { min: 1, max: 200000 },
  wechat: { min: 1, max: 200000 },
  crypto: { min: 1, max: 100000000 },
} satisfies NonNullable<Settings['paymentLimits']>

export const roundingOptions: { value: RoundingStep; label: string }[] = [
  { value: 1, label: '保留到分' },
  { value: 10, label: '向上进到角' },
  { value: 100, label: '向上取整到元' },
  { value: 1000, label: '向上取整到十元' },
]

export const defaultMarkupRule: MarkupRule = {
  markupBps: 0,
  serviceFee: 0,
  minimumProfit: 0,
  minimum: 1,
  roundingStep: 1,
}

export const defaultPricingPolicy: PricingPolicy = {
  fxMode: 'auto',
  fxRateBps: 72000,
  defaultRule: { ...defaultMarkupRule },
  overrides: {},
}

export const roundingStepSchema = z.union([
  z.literal(1),
  z.literal(10),
  z.literal(100),
  z.literal(1000),
])

export const markupRuleSchema = z.object({
  markupBps: z.number().int().min(0).max(100_000),
  serviceFee: z.number().int().min(0).max(100_000_000),
  minimumProfit: z.number().int().min(0).max(100_000_000),
  minimum: z.number().int().min(1).max(100_000_000),
  roundingStep: roundingStepSchema,
})

const skuOverrideKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}]+$/u)
  .refine(
    (key) => !Object.hasOwn(Object.prototype, key) && key !== '__proto__' && key !== 'prototype',
    { message: '无效的商品标识' },
  )

export const skuPricingOverrideSchema = z.discriminatedUnion('mode', [
  markupRuleSchema.extend({ mode: z.literal('markup') }),
  z.object({
    mode: z.literal('fixed'),
    fixedPrice: z.number().int().min(1).max(100_000_000),
    protectCost: z.boolean().default(true),
    minimumProfit: z.number().int().min(0).max(100_000_000).default(0),
  }),
])

export const pricingPolicySchema = z.object({
  fxMode: z.enum(['auto', 'manual']).default('auto'),
  fxRateBps: z.number().int().min(1).max(1_000_000).default(defaultPricingPolicy.fxRateBps),
  defaultRule: markupRuleSchema.default(defaultMarkupRule),
  overrides: z
    .record(skuOverrideKeySchema, skuPricingOverrideSchema)
    .refine((value) => Object.keys(value).length <= 100, {
      message: '单商品定价规则最多配置 100 项',
    })
    .default({}),
})

export function normalizePricingPolicy(raw: unknown): PricingPolicy {
  const parsed = pricingPolicySchema.safeParse(raw)
  if (!parsed.success) {
    return {
      fxMode: defaultPricingPolicy.fxMode,
      fxRateBps: defaultPricingPolicy.fxRateBps,
      defaultRule: { ...defaultMarkupRule },
      overrides: {},
    }
  }
  const overrides: Record<string, SkuPricingOverride> = Object.create(null)
  for (const [key, value] of Object.entries(parsed.data.overrides)) {
    overrides[key] = { ...value }
  }
  return {
    fxMode: parsed.data.fxMode,
    fxRateBps: parsed.data.fxRateBps,
    defaultRule: { ...parsed.data.defaultRule },
    overrides: { ...overrides },
  }
}

export function hasConfiguredMarkup(policy: PricingPolicy): boolean {
  const r = policy.defaultRule
  if (r.markupBps > 0 || r.serviceFee > 0 || r.minimumProfit > 0 || r.minimum > 1 || r.roundingStep > 1)
    return true
  return Object.keys(policy.overrides).length > 0
}

export function paymentLimitError(settings: Settings, channel: Channel, amount: number) {
  if (channel === 'balance' || amount === 0) return ''
  const limits = settings.paymentLimits?.[channel] ?? defaultPaymentLimits[channel]
  return amount < limits.min || amount > limits.max
    ? `${channels[channel]}单笔支付范围为 ${money(limits.min)}–${money(limits.max)}，请调整余额抵扣或更换支付方式`
    : ''
}

const MAXIMUM_MINOR = 100_000_000
const MAXIMUM_MINOR_BIG = BigInt(MAXIMUM_MINOR)

function ceilDiv(numerator: bigint, denominator: bigint) {
  return (numerator + denominator - 1n) / denominator
}

export function convertedSubscriptionPrice(
  usdCents: number,
  rateE8: number,
  roundingStep: Product['roundingStep'] = 1,
) {
  if (!Number.isSafeInteger(usdCents) || usdCents <= 0 || usdCents > MAXIMUM_MINOR)
    throw new Error('美元报价超出可交易范围')
  if (!Number.isSafeInteger(rateE8) || rateE8 <= 0 || rateE8 > 10_000_000_000)
    throw new Error('汇率无效')
  if (![1, 10, 100, 1000].includes(roundingStep)) throw new Error('取整步长无效')
  const step = BigInt(roundingStep)
  const numerator = BigInt(usdCents) * BigInt(rateE8)
  const denominator = 100_000_000n * step
  const cnyCents = ceilDiv(numerator, denominator) * step
  if (cnyCents > MAXIMUM_MINOR_BIG) throw new Error('报价超出可交易范围')
  return Number(cnyCents)
}

function validateMarkupRule(rule: MarkupRule) {
  if (
    !Number.isSafeInteger(rule.markupBps) ||
    rule.markupBps < 0 ||
    rule.markupBps > 100_000 ||
    !Number.isSafeInteger(rule.serviceFee) ||
    rule.serviceFee < 0 ||
    rule.serviceFee > MAXIMUM_MINOR ||
    !Number.isSafeInteger(rule.minimumProfit) ||
    rule.minimumProfit < 0 ||
    rule.minimumProfit > MAXIMUM_MINOR ||
    !Number.isSafeInteger(rule.minimum) ||
    rule.minimum < 1 ||
    rule.minimum > MAXIMUM_MINOR ||
    ![1, 10, 100, 1000].includes(rule.roundingStep)
  )
    throw new Error('加价策略配置无效')
}

export function costBasedPrice(
  amountMinor: number,
  rule: MarkupRule,
  rateE8: number,
  currencyDecimals = 2,
): number {
  if (
    !Number.isSafeInteger(amountMinor) ||
    amountMinor <= 0 ||
    amountMinor > MAXIMUM_MINOR ||
    !Number.isInteger(currencyDecimals) ||
    currencyDecimals < 0 ||
    currencyDecimals > 6
  )
    throw new Error('成本报价超出可交易范围')
  if (!Number.isSafeInteger(rateE8) || rateE8 <= 0 || rateE8 > 10_000_000_000)
    throw new Error('汇率无效')
  validateMarkupRule(rule)
  const costDenominator = 100_000_000n * 10n ** BigInt(currencyDecimals)
  const costNumerator = BigInt(amountMinor) * BigInt(rateE8) * 100n
  const cost = ceilDiv(costNumerator, costDenominator)
  const markedUp =
    ceilDiv(costNumerator * BigInt(10_000 + rule.markupBps), costDenominator * 10_000n) +
    BigInt(rule.serviceFee)
  const minProfitFloor = cost + BigInt(rule.minimumProfit)
  const minimum = BigInt(rule.minimum)
  const unrounded =
    markedUp >= minProfitFloor
      ? markedUp >= minimum
        ? markedUp
        : minimum
      : minProfitFloor >= minimum
        ? minProfitFloor
        : minimum
  const step = BigInt(rule.roundingStep)
  const rounded = ceilDiv(unrounded, step) * step
  if (rounded > MAXIMUM_MINOR_BIG) throw new Error('报价超出可交易范围')
  return Number(rounded)
}

export type ResolvedSkuPricing =
  | { strategy: 'default'; rule: MarkupRule }
  | { strategy: 'override_markup'; rule: MarkupRule }
  | {
      strategy: 'override_fixed'
      override: Extract<SkuPricingOverride, { mode: 'fixed' }>
    }

export function resolveSkuPricing(
  policy: PricingPolicy,
  product: Pick<Product, 'id' | 'pricingMode' | 'upgrade'>,
): ResolvedSkuPricing {
  const override = Object.hasOwn(policy.overrides, product.id)
    ? policy.overrides[product.id]
    : undefined
  if (!override) return { strategy: 'default', rule: policy.defaultRule }
  if (override.mode === 'fixed') {
    if (product.pricingMode !== 'fixed' || product.upgrade) {
      return { strategy: 'default', rule: policy.defaultRule }
    }
    return { strategy: 'override_fixed', override }
  }
  return { strategy: 'override_markup', rule: override }
}

export interface PricedOffer {
  costCny: number
  minProfitFloor: number
  retailCny: number
  profitCny: number
  strategy: ResolvedSkuPricing['strategy']
  effectiveRateE8: number
  costProtected: boolean
  roundingStep: RoundingStep
}

export function priceOffer(options: {
  baseMinor: number
  currency: 'USD' | 'CNY'
  rateE8?: number
  policy: PricingPolicy
  product: Pick<Product, 'id' | 'pricingMode' | 'upgrade'> & { roundingStep?: RoundingStep }
}): PricedOffer {
  const { baseMinor, currency, policy, product } = options
  if (!Number.isSafeInteger(baseMinor) || baseMinor <= 0 || baseMinor > MAXIMUM_MINOR)
    throw new Error('上游报价超出可交易范围')

  const effectiveRateE8 =
    currency === 'CNY'
      ? 100_000_000
      : policy.fxMode === 'manual'
        ? policy.fxRateBps * 10_000
        : options.rateE8

  if (
    !effectiveRateE8 ||
    !Number.isSafeInteger(effectiveRateE8) ||
    effectiveRateE8 <= 0 ||
    effectiveRateE8 > 10_000_000_000
  )
    throw new Error('汇率无效')

  const costCnyBig =
    currency === 'CNY' ? BigInt(baseMinor) : ceilDiv(BigInt(baseMinor) * BigInt(effectiveRateE8), 100_000_000n)
  if (costCnyBig > MAXIMUM_MINOR_BIG) throw new Error('报价超出可交易范围')
  const costCny = Number(costCnyBig)

  const resolved = resolveSkuPricing(policy, product)
  if (resolved.strategy === 'override_fixed') {
    const { fixedPrice, protectCost, minimumProfit } = resolved.override
    if (
      !Number.isSafeInteger(fixedPrice) ||
      fixedPrice < 1 ||
      fixedPrice > MAXIMUM_MINOR ||
      !Number.isSafeInteger(minimumProfit) ||
      minimumProfit < 0 ||
      minimumProfit > MAXIMUM_MINOR
    )
      throw new Error('固定售价配置无效')
    const minProfitFloorBig = costCnyBig + BigInt(minimumProfit)
    if (minProfitFloorBig > MAXIMUM_MINOR_BIG) throw new Error('报价超出可交易范围')
    const minProfitFloor = Number(minProfitFloorBig)
    const costProtected = protectCost && fixedPrice < minProfitFloor
    const retailCny = costProtected ? minProfitFloor : fixedPrice
    return {
      costCny,
      minProfitFloor,
      retailCny,
      profitCny: retailCny - costCny,
      strategy: 'override_fixed',
      effectiveRateE8,
      costProtected,
      roundingStep: 1,
    }
  }

  const effectiveRoundingStep: RoundingStep =
    currency === 'USD' &&
    resolved.strategy === 'default' &&
    resolved.rule.roundingStep === 1 &&
    product.roundingStep
      ? product.roundingStep
      : resolved.rule.roundingStep
  const rule: MarkupRule = { ...resolved.rule, roundingStep: effectiveRoundingStep }
  validateMarkupRule(rule)
  const retailCny = costBasedPrice(baseMinor, rule, effectiveRateE8, 2)
  const minProfitFloorBig = costCnyBig + BigInt(rule.minimumProfit)
  const minProfitFloor = Number(
    minProfitFloorBig > MAXIMUM_MINOR_BIG ? MAXIMUM_MINOR_BIG : minProfitFloorBig,
  )
  return {
    costCny,
    minProfitFloor,
    retailCny,
    profitCny: retailCny - costCny,
    strategy: resolved.strategy,
    effectiveRateE8,
    costProtected: false,
    roundingStep: rule.roundingStep,
  }
}

export function formatMarkupRuleSummary(rule: MarkupRule): string {
  const parts: string[] = []
  if (rule.markupBps > 0) parts.push(`+${Number((rule.markupBps / 100).toFixed(2))}%`)
  if (rule.serviceFee > 0) parts.push(`+${money(rule.serviceFee)}`)
  if (rule.minimumProfit > 0) parts.push(`保底毛利 ${money(rule.minimumProfit)}`)
  if (rule.minimum > 1) parts.push(`最低 ${money(rule.minimum)}`)
  if (!parts.length) parts.push('原价无加价')
  const stepLabel = roundingOptions.find((o) => o.value === rule.roundingStep)?.label
  if (stepLabel && rule.roundingStep > 1) parts.push(stepLabel)
  return parts.join(' · ')
}
