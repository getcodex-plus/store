import type { Channel, Product, Settings } from './types'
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

export function paymentLimitError(settings: Settings, channel: Channel, amount: number) {
  if (channel === 'balance' || amount === 0) return ''
  const limits = settings.paymentLimits?.[channel] ?? defaultPaymentLimits[channel]
  return amount < limits.min || amount > limits.max
    ? `${channels[channel]}单笔支付范围为 ${money(limits.min)}–${money(limits.max)}，请调整余额抵扣或更换支付方式`
    : ''
}

export function convertedSubscriptionPrice(
  usdCents: number,
  rateE8: number,
  roundingStep: Product['roundingStep'] = 1,
) {
  const maximumMinor = 100_000_000
  if (!Number.isSafeInteger(usdCents) || usdCents <= 0 || usdCents > maximumMinor)
    throw new Error('美元报价超出可交易范围')
  if (!Number.isSafeInteger(rateE8) || rateE8 <= 0 || rateE8 > 10_000_000_000)
    throw new Error('汇率无效')
  if (![1, 10, 100, 1000].includes(roundingStep)) throw new Error('取整步长无效')
  const step = BigInt(roundingStep)
  const numerator = BigInt(usdCents) * BigInt(rateE8)
  const denominator = 100_000_000n * step
  const cnyCents = ((numerator + denominator - 1n) / denominator) * step
  if (cnyCents > BigInt(maximumMinor)) throw new Error('报价超出可交易范围')
  return Number(cnyCents)
}
