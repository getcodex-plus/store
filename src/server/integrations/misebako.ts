import { z } from 'zod'
import { compactQuoteFieldAnswers, validateQuoteFieldAnswers } from '../../quote-fields'
import { ApiError, requireSetting } from '../config'

const currency = z.enum(['USD', 'CNY'])
const catalogCurrency = z.string().regex(/^[A-Z]{3}$/)
const minor = z.string().regex(/^(0|[1-9]\d{0,18})$/)
export function purchasableMinor(value: string | null) {
  const amount = Number(value)
  return value !== null && minor.safeParse(value).success && amount > 0 && amount <= 100_000_000
    ? amount
    : null
}
const sku = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}]+$/u)
const fieldKey = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/)
  .refine((value) => !Object.hasOwn(Object.prototype, value) && value !== 'prototype')
export const quoteField = z.object({
  key: fieldKey,
  label: z.string().min(1).max(100),
  type: z.enum(['text', 'select', 'integer_step', 'credential']).optional(),
  description: z.string().max(500).optional(),
  options: z.array(z.string()).optional(),
  min: z.int().positive().optional(),
  max: z.int().positive().optional(),
  step: z.int().positive().optional(),
  control: z.enum(['text', 'textarea']).optional(),
  maxLength: z.int().positive().optional(),
  optional: z.boolean().optional(),
})
export type MisebakoQuoteField = z.infer<typeof quoteField>

const catalogItem = z.object({
  id: sku,
  title: z.string().min(1),
  description: z.string(),
  product: z
    .object({
      id: sku,
      name: z.string().trim().min(1),
    })
    .optional(),
  pricingMode: z.enum(['FIXED', 'INPUT']),
  unitMinor: minor.nullable(),
  quoteFields: z
    .array(quoteField)
    .min(1)
    .max(8)
    .refine((fields) => new Set(fields.map((field) => field.key)).size === fields.length),
  merchantFixedPrice: z.boolean(),
  priceUnavailable: z.boolean().default(false),
  priceUntil: z.iso.datetime().nullable(),
})
const source = z.object({
  id: sku,
  purchaseMode: z.literal('PLUGIN'),
  fulfillmentMode: z.literal('DIRECT'),
  supplierFulfilled: z.literal(true),
})
const catalog = z.object({ currency: catalogCurrency, items: z.array(z.unknown()) })
const priceRequest = z.object({ id: z.uuid(), expiresAt: z.iso.datetime() })
const quote = z.object({
  id: z.uuid(),
  skuId: sku,
  quantity: z.literal(1),
  total: minor,
  currency,
  expiresAt: z.iso.datetime(),
  fulfillmentMode: z.literal('DIRECT'),
  accountMask: z.string().max(200).optional(),
  eligibilitySummary: z.string().max(200).optional(),
})
const standardDeclineCode = z.enum([
  'quote_session_expired',
  'quote_session_invalid',
  'quote_blocked_account_deactivated',
  'quote_blocked_account_ineligible',
  'quote_blocked_subscription_required',
  'quote_blocked_region',
  'quote_blocked_offer',
  'quote_blocked_product',
  'quote_expired',
  'invalid_quote_inputs',
])
const fieldDeclineCode = z.string().refine((value) => {
  const match = /^quote_([a-z][a-z0-9_]{0,31})_invalid$/.exec(value)
  return !!match && fieldKey.safeParse(match[1]).success
})
const declineCode = z.union([standardDeclineCode, fieldDeclineCode])
const priceStatus = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('expired') }),
  z.object({ status: z.literal('declined'), code: declineCode.optional().catch(undefined) }),
  z.object({ status: z.literal('quoted'), quote }),
])
const inputReason = z.enum(['credential_invalid', 'account_mismatch'])
const inputPrompt = z.object({
  fieldKey,
  hint: z.string().max(400).optional(),
  reason: inputReason.nullable().optional().catch(null),
  label: z.string().max(120).optional(),
})
const orderFailureReason = z.enum([
  'SUPPLIER_SESSION_ENDED',
  'SUPPLIER_ACCOUNT_INELIGIBLE',
  'SUPPLIER_SUBSCRIPTION_REQUIRED',
  'SUPPLIER_REGION_UNSUPPORTED',
  'SUPPLIER_PAYMENT_REJECTED',
  'SUPPLIER_PRICE_CHANGED',
  'DEADLINE_EXPIRED',
  'BUYER_CANCELLED',
  'PLUGIN_PURCHASE_FAILED',
])
const order = z.object({
  id: z.uuid(),
  quoteId: z.uuid(),
  skuId: sku,
  quantity: z.literal(1),
  total: minor,
  currency,
  external: z.literal(true),
  fulfillmentMode: z.literal('DIRECT'),
  status: z.enum(['PENDING', 'WAITING', 'DELIVERED', 'RELEASED', 'REFUNDED']),
  reason: orderFailureReason.nullable().optional().catch(null),
  needsInput: inputPrompt.optional(),
  inputUpdate: inputPrompt.optional(),
})
export type MisebakoOrder = z.infer<typeof order>

const problems = {
  invalid_quote_inputs: [422, '填写的账号信息或商品选项无效'],
  quote_inputs_required: [422, '填写的账号信息或商品选项无效'],
  quote_expired: [409, '本次报价已过期'],
  price_expired: [409, '商品报价已过期，请稍后重新检查'],
  ceiling_exceeded: [409, '商品报价已变动，请重新询价'],
  sku_inactive: [409, '此商品已下架'],
  quote_used: [409, '本次报价已被使用'],
  order_not_awaiting_input: [409, '订单暂不需要更新账号信息'],
  input_update_busy: [409, '正在核对上游状态，请稍后再提交'],
  order_cancelled: [409, '上游订单已取消，请联系管理员核对'],
  idempotency_conflict: [409, '订单信息不一致，请联系管理员核对'],
  insufficient_balance: [503, '供货服务暂不可用，请联系管理员'],
  limit_exceeded: [503, '供货服务暂不可用，请联系管理员'],
  payment_spending_suspended: [503, '供货服务暂不可用，请联系管理员'],
  upstream_cost_required: [503, '供货服务暂不可用，请联系管理员'],
  rate_limited: [429, '请求过于频繁，请稍后重试'],
  upstream_unavailable: [503, '暂时无法联系 Misebako，请稍后重试'],
  invalid_response: [502, 'Misebako 返回的信息无法核验'],
  store_changed: [503, '订单绑定的 Misebako 站点与当前配置不符'],
} as const
type ProblemCode = keyof typeof problems
export class MisebakoError extends ApiError {
  constructor(public readonly code: ProblemCode) {
    const [status, message] = problems[code]
    super(status, message)
  }
}

export function misebakoOrigin() {
  const raw = requireSetting('MISEBAKO_ORIGIN')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ApiError(503, 'Misebako 服务地址配置无效')
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new ApiError(503, 'Misebako 服务地址须为受信任的 HTTPS 源地址（本机可用 HTTP）')
  return url.origin
}

function configuredSkus() {
  const read = (text: string) =>
    text
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  const direct = new Set(read(requireSetting('MISEBAKO_DIRECT_SKUS')))
  const upgrades = new Set(read(process.env.MISEBAKO_UPGRADE_SKUS ?? ''))
  if (
    !direct.size ||
    [...direct].some((id) => !sku.safeParse(id).success) ||
    [...upgrades].some((id) => !direct.has(id))
  )
    throw new ApiError(503, 'Misebako 商品配置无效，请核对已发布的直充及升级 SKU')
  return { direct, upgrades }
}

export function isConfiguredMisebakoSku(id: string) {
  return configuredSkus().direct.has(id)
}

async function request<Output>(
  path: string,
  schema: z.ZodType<Output>,
  options: { body?: object; idempotencyKey?: string } = {},
): Promise<Output> {
  const origin = misebakoOrigin()
  const key = requireSetting('MISEBAKO_API_KEY')
  const headers = new Headers({ Accept: 'application/json', 'Accept-Language': 'zh-CN' })
  if (path !== '/catalog') headers.set('Authorization', `Bearer ${key}`)
  if (options.body) headers.set('Content-Type', 'application/json')
  if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey)
  let response: Response
  try {
    response = await fetch(`${origin}/api/v1${path}`, {
      method: options.body ? 'POST' : 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new MisebakoError('upstream_unavailable')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (response.status === 429) throw new MisebakoError('rate_limited')
    if (
      response.status >= 400 &&
      response.status < 500 &&
      typeof body?.code === 'string' &&
      Object.hasOwn(problems, body.code) &&
      (body.code !== 'quote_expired' || response.status === 409)
    )
      throw new MisebakoError(body.code as ProblemCode)
    throw new MisebakoError('upstream_unavailable')
  }
  const result = schema.safeParse(await response.json().catch(() => null))
  if (!result.success) throw new MisebakoError('invalid_response')
  return result.data
}

export async function fetchMisebakoCatalog() {
  const { direct, upgrades } = configuredSkus()
  const result = await request('/catalog', catalog)
  if (result.currency !== 'USD')
    throw new ApiError(503, 'Misebako 店铺须使用美元账本，请联系管理员核对设置')
  const items = result.items.flatMap((raw) => {
    const binding = source.safeParse(raw)
    if (!binding.success || !direct.has(binding.data.id)) return []
    const parsed = catalogItem.safeParse(raw)
    if (!parsed.success) throw new MisebakoError('invalid_response')
    const item = parsed.data
    const upgrade = upgrades.has(item.id)
    if (
      !item.quoteFields.some((field) => field.key === 'session' && field.type === 'credential') ||
      (upgrade && (item.pricingMode !== 'INPUT' || item.merchantFixedPrice))
    )
      return []
    const stale =
      item.pricingMode === 'FIXED' &&
      (!purchasableMinor(item.unitMinor) ||
        (!item.merchantFixedPrice &&
          (!item.priceUntil || Date.parse(item.priceUntil) <= Date.now())))
    return [{ ...item, upgrade, priceUnavailable: item.priceUnavailable || stale }]
  })
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new MisebakoError('invalid_response')
  const productCounts = new Map<string, number>()
  for (const item of items) {
    if (item.product) {
      productCounts.set(item.product.id, (productCounts.get(item.product.id) ?? 0) + 1)
    }
  }
  return {
    currency: 'USD' as const,
    items: items.map((item) => {
      const skuTitle = item.title.trim()
      const productName = item.product?.name
      const displayName = !productName
        ? skuTitle
        : (productCounts.get(item.product!.id) ?? 0) > 1 && skuTitle && skuTitle !== productName
          ? `${productName} · ${skuTitle}`
          : productName
      return { ...item, displayName }
    }),
  }
}

export async function createMisebakoPriceRequest(skuId: string, inputs: Record<string, string>) {
  const { currency, items } = await fetchMisebakoCatalog()
  const item = items.find((offer) => offer.id === skuId)
  if (!item) throw new ApiError(404, '此商品未在本站上架')
  if (item.priceUnavailable) throw new MisebakoError('price_expired')
  const compacted = compactQuoteFieldAnswers(item.quoteFields, inputs)
  if (!validateQuoteFieldAnswers(item.quoteFields, compacted))
    throw new MisebakoError('invalid_quote_inputs')
  const pending = await request('/price-requests', priceRequest, {
    body: { skuId, quantity: 1, inputs: compacted },
  })
  return { pending, item, currency }
}

function checkedId(id: string) {
  if (!z.uuid().safeParse(id).success) throw new MisebakoError('invalid_response')
  return encodeURIComponent(id)
}

export function getMisebakoPriceRequest(id: string) {
  return request(`/price-requests/${checkedId(id)}`, priceStatus)
}

export function placeMisebakoOrder(quoteId: string, idempotencyKey: string) {
  checkedId(quoteId)
  if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(idempotencyKey)) throw new MisebakoError('invalid_response')
  return request('/orders', order, { body: { quoteId }, idempotencyKey })
}

export function getMisebakoOrder(id: string) {
  return request(`/orders/${checkedId(id)}`, order)
}

export function submitMisebakoCredential(id: string, value: string) {
  return request(`/orders/${checkedId(id)}/credentials`, order, {
    body: { fieldKey: 'session', value },
  })
}

export function assertMisebakoReceipt(
  receipt: MisebakoOrder,
  expected: {
    quoteId: string
    skuId: string
    total: string
    currency: string
    orderId?: string | null
  },
) {
  if (
    (expected.orderId && receipt.id !== expected.orderId) ||
    receipt.quoteId !== expected.quoteId ||
    receipt.skuId !== expected.skuId ||
    receipt.total !== expected.total ||
    receipt.currency !== expected.currency
  )
    throw new MisebakoError('invalid_response')
}
