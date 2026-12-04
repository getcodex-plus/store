import { z } from 'zod'
import type { FunnelSource } from '../funnel'
import { parseSession } from '../lib'
import { priceOffer } from '../pricing'
import {
  BILLING_NAME_KEY,
  compactQuoteFieldAnswers,
  declineFieldKey,
  isValidBillingName,
  validateQuoteFieldAnswers,
} from '../quote-fields'
import type { Product, Quote } from '../types'
import type { Quote as QuoteRecord } from '../generated/prisma/client'
import { catalogProduct, loadPricingPolicy, saleProduct } from './catalog'
import { ApiError, demo } from './config'
import { id } from './crypto'
import { jsonInput } from './data'
import { db, transaction, type DbClient } from './db'
import { exchangeRate } from './exchange-rates'
import { analyticsVisitor } from './funnel'
import {
  createMisebakoPriceRequest,
  getMisebakoPriceRequest,
  misebakoOrigin,
  purchasableMinor,
  quoteField,
} from './integrations/misebako'
import { checkRiskRate } from './risk'

export const snapshotSchema = z.object({
  mode: z.enum(['demo', 'misebako']),
  upstreamTotalMinor: z.string().regex(/^\d+$/).optional(),
  upstreamCurrency: z.enum(['USD', 'CNY']).optional(),
  costFloor: z.int().positive().optional(),
  minProfitFloor: z.int().positive().optional(),
  pricingStrategy: z.enum(['default', 'override_markup', 'override_fixed']).optional(),
  accountMask: z.string().optional(),
  eligibilitySummary: z.string().optional(),
})

export function publicQuote(record: QuoteRecord): Quote {
  const snapshot = snapshotSchema.safeParse(record.pricingSnapshot).data
  return {
    id: record.id,
    status: record.status === 'ready' && record.amount > 0 ? 'ready' : 'pending',
    productId: record.productId,
    email: record.email,
    amount: record.amount,
    targetPlan: record.targetPlan ?? undefined,
    expiresAt: record.expiresAt.toISOString(),
    accountMask: snapshot?.accountMask,
    eligibilitySummary: snapshot?.eligibilitySummary,
  }
}

async function quoteReadyEvent(client: DbClient, record: QuoteRecord) {
  if (record.analyticsVisitor)
    await client.funnelEvent.createMany({
      data: [
        {
          id: record.id,
          event: 'quote_ready',
          visitorKey: record.analyticsVisitor,
          productId: record.productId,
          source: record.attributionSource,
        },
      ],
      skipDuplicates: true,
    })
}

function sessionEmail(text: string) {
  try {
    return parseSession(text).user.email.trim().toLowerCase()
  } catch (error) {
    throw new ApiError(400, (error as Error).message)
  }
}

async function snapshotProduct(client: DbClient, product: Product) {
  const { priceStatus, quoteFields = [], ...attributes } = product
  const data = { ...attributes, quoteFields: quoteFields.map((field) => ({ ...field })) }
  return client.product.upsert({ where: { id: product.id }, create: data, update: data })
}

export async function quote(
  productId: string,
  sessionText: string,
  browser: string,
  attribution: { source: FunnelSource; analytics: boolean } = {
    source: 'direct',
    analytics: false,
  },
  inputs: Record<string, string> = {},
): Promise<Quote> {
  const email = sessionEmail(sessionText)
  await checkRiskRate('quote-target', { target: email })
  const base = {
    id: id('q_'),
    browserDigest: browser,
    productId,
    email,
    analyticsVisitor: attribution.analytics ? analyticsVisitor(browser) : null,
    attributionSource: attribution.source,
  }
  if (Object.hasOwn(inputs, 'session')) throw new ApiError(400, '请勿重复提交账号信息')
  if (demo) {
    const product = await saleProduct(productId)
    if (product.quoteFields?.length) {
      const compacted = compactQuoteFieldAnswers(product.quoteFields, {
        ...inputs,
        session: sessionText,
      })
      if (!validateQuoteFieldAnswers(product.quoteFields, compacted))
        throw new ApiError(422, '填写的账号信息或商品选项无效', { code: 'invalid_quote_inputs' })
      const billingField = product.quoteFields.find((field) => field.key === BILLING_NAME_KEY)
      if (
        billingField &&
        compacted[BILLING_NAME_KEY] !== undefined &&
        !isValidBillingName(compacted[BILLING_NAME_KEY], billingField.maxLength)
      )
        throw new ApiError(
          422,
          '账单姓名格式不正确：最多 64 个字符，至少包含一个字母或汉字，可使用空格、句点、连字符或撇号，也可留空',
          { code: 'quote_billing_name_invalid', fieldKey: BILLING_NAME_KEY },
        )
    }
    if (product.price <= 0) throw new ApiError(409, '此演示商品未配置示例报价')
    const policy = await loadPricingPolicy()
    const rate =
      product.priceCurrency === 'USD' && policy.fxMode === 'auto'
        ? await exchangeRate(true)
        : undefined
    let priced: ReturnType<typeof priceOffer>
    try {
      priced = priceOffer({
        baseMinor: product.price,
        currency: product.priceCurrency,
        rateE8: rate?.rateE8,
        policy,
        product,
      })
    } catch {
      throw new ApiError(409, '商品报价超出可交易范围')
    }
    const amount = priced.retailCny
    if (!amount) throw new ApiError(409, '此演示商品未配置示例报价')
    return transaction(async (client) => {
      const record = await client.quote.create({
        data: {
          ...base,
          targetPlan: product.plan,
          amount,
          expiresAt: new Date(
            Math.min(Date.now() + 9 * 60_000, rate ? Date.parse(rate.expiresAt) : Infinity),
          ),
          pricingSnapshot: jsonInput({
            mode: 'demo',
            costFloor: priced.costCny,
            minProfitFloor: priced.minProfitFloor,
            pricingStrategy: priced.strategy,
            exchangeRate: rate,
          }),
        },
      })
      await quoteReadyEvent(client, record)
      return publicQuote(record)
    })
  }
  const origin = misebakoOrigin()
  const {
    pending: request,
    item,
    currency,
  } = await createMisebakoPriceRequest(productId, { ...inputs, session: sessionText })
  const product = catalogProduct(item, currency)
  if (Date.parse(request.expiresAt) <= Date.now()) throw new ApiError(409, '询价请求已过期')
  return transaction(async (client) => {
    await snapshotProduct(client, product)
    return publicQuote(
      await client.quote.create({
        data: {
          ...base,
          targetPlan: product.name,
          status: 'pending',
          amount: 0,
          upstreamOrigin: origin,
          upstreamPriceRequestId: request.id,
          expiresAt: request.expiresAt,
          pricingSnapshot: jsonInput({ mode: 'misebako', upstreamCurrency: product.priceCurrency }),
        },
      }),
    )
  })
}

export async function readQuote(quoteId: string, browser: string): Promise<Quote> {
  const record = await db.quote.findFirst({
    where: { id: quoteId, browserDigest: browser },
    include: { product: { select: { quoteFields: true, pricingMode: true, upgrade: true } } },
  })
  if (!record) throw new ApiError(404, '未找到本次报价')
  if (record.expiresAt.getTime() <= Date.now()) throw new ApiError(409, '报价已过期，请重新询价')
  if (record.status === 'ready' && record.amount > 0) return publicQuote(record)
  if (demo || !record.upstreamPriceRequestId || record.upstreamOrigin !== misebakoOrigin())
    throw new ApiError(409, '报价来源已变更，请重新询价')
  const result = await getMisebakoPriceRequest(record.upstreamPriceRequestId)
  if (result.status === 'pending') return publicQuote(record)
  if (result.status === 'declined') {
    const fields = z.array(quoteField).catch([]).parse(record.product?.quoteFields)
    const code = result.code
    const fieldKey = declineFieldKey(code, fields)
    const messages: Record<string, string> = {
      quote_session_expired: '账号信息已过期，请重新复制后询价',
      quote_session_invalid: '账号信息无效，请重新复制完整信息',
      quote_blocked_account_deactivated: '该账号已停用，请更换账号',
      quote_blocked_account_ineligible: '该账号不符合购买条件，请更换账号或商品',
      quote_blocked_subscription_required: '该商品需要有效订阅，请确认当前账号的订阅状态',
      quote_blocked_region: '所选服务暂不支持该账号所在地区',
      quote_blocked_offer: '该账号不适用此优惠，请选择其他商品',
      quote_blocked_product: '商品暂不可购买，请返回目录重新选择',
      quote_expired: '报价已过期，请重新询价',
      invalid_quote_inputs: '请核对已填信息，再重新获取报价',
      quote_billing_name_invalid:
        '账单姓名格式不正确：最多 64 个字符，至少包含一个字母或汉字，可使用空格、句点、连字符或撇号，也可留空',
    }
    let message: string
    if (code && Object.hasOwn(messages, code)) {
      message = messages[code]
    } else if (fieldKey) {
      const matched = fields.find((field) => field.key === fieldKey)
      message = matched
        ? `请核对「${matched.label}」后再重新询价`
        : '请核对已填信息，再重新获取报价'
    } else if (code && /^quote_[a-z][a-z0-9_]{0,31}_invalid$/.test(code)) {
      message = '请核对已填信息，再重新获取报价'
    } else {
      message = '该账号暂不能购买所选服务，请核对账号或选择其他套餐'
    }
    throw new ApiError(409, message, {
      ...(code ? { code } : {}),
      ...(fieldKey ? { fieldKey } : {}),
    })
  }
  if (result.status === 'expired') throw new ApiError(409, '报价已过期，请重新询价')
  const offer = result.quote
  const pending = snapshotSchema.parse(record.pricingSnapshot)
  if (offer.skuId !== record.productId || offer.currency !== pending.upstreamCurrency)
    throw new ApiError(502, '报价与所选商品不符，请重新询价')
  const total = purchasableMinor(offer.total)
  if (!total) throw new ApiError(409, '商品报价超出可交易范围')
  const policy = await loadPricingPolicy()
  const rate =
    offer.currency === 'USD' && policy.fxMode === 'auto' ? await exchangeRate(true) : undefined
  let priced: ReturnType<typeof priceOffer>
  try {
    priced = priceOffer({
      baseMinor: total,
      currency: offer.currency,
      rateE8: rate?.rateE8,
      policy,
      product: {
        id: record.productId,
        pricingMode: record.product?.pricingMode === 'fixed' ? 'fixed' : 'input',
        upgrade: Boolean(record.product?.upgrade),
      },
    })
  } catch {
    throw new ApiError(409, '商品报价超出可交易范围')
  }
  const amount = priced.retailCny
  const expiresAt = new Date(
    Math.min(Date.parse(offer.expiresAt), rate ? Date.parse(rate.expiresAt) : Infinity),
  )
  if (expiresAt.getTime() <= Date.now()) throw new ApiError(409, '报价已过期，请重新询价')
  return transaction(async (client) => {
    await client.quote.updateMany({
      where: { id: record.id, status: 'pending', expiresAt: { gt: new Date() } },
      data: {
        status: 'ready',
        amount,
        upstreamQuoteId: offer.id,
        expiresAt,
        pricingSnapshot: jsonInput({
          mode: 'misebako',
          upstreamTotalMinor: offer.total,
          upstreamCurrency: offer.currency,
          costFloor: priced.costCny,
          minProfitFloor: priced.minProfitFloor,
          pricingStrategy: priced.strategy,
          fxMode: policy.fxMode,
          fxRateE8: priced.effectiveRateE8,
          exchangeRate: rate,
          accountMask: offer.accountMask,
          eligibilitySummary: offer.eligibilitySummary,
        }),
      },
    })
    const ready = await client.quote.findUniqueOrThrow({ where: { id: record.id } })
    if (ready.status !== 'ready' || ready.expiresAt.getTime() <= Date.now())
      throw new ApiError(409, '报价已过期，请重新询价')
    await quoteReadyEvent(client, ready)
    return publicQuote(ready)
  })
}
