import { defaultPricingPolicy, normalizePricingPolicy, priceOffer } from '../pricing'
import type { PricingPolicy, Product } from '../types'
import { ApiError, demo } from './config'
import { productView } from './data'
import { db } from './db'
import { exchangeRate } from './exchange-rates'
import { fetchMisebakoCatalog, purchasableMinor } from './integrations/misebako'

type Catalog = Awaited<ReturnType<typeof fetchMisebakoCatalog>>

export async function loadPricingPolicy(): Promise<PricingPolicy> {
  if (!db.setting?.findUnique) return defaultPricingPolicy
  const record = await db.setting.findUnique({ where: { id: 1 }, select: { body: true } })
  const body = record?.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) return defaultPricingPolicy
  return normalizePricingPolicy((body as Record<string, unknown>).pricing)
}

export function catalogProduct(
  item: Catalog['items'][number],
  currency: Catalog['currency'],
): Product {
  return {
    id: item.id,
    name: item.displayName,
    subtitle: item.upgrade ? '订阅升级' : '账号直充',
    description: item.description,
    price: purchasableMinor(item.unitMinor) ?? 0,
    features: [],
    plan: item.id,
    enabled: true,
    featured: false,
    upgrade: item.upgrade,
    pricingMode: item.pricingMode === 'FIXED' ? 'fixed' : 'input',
    priceCurrency: currency,
    roundingStep: 1,
    priceStatus: item.priceUnavailable ? 'pending' : 'ready',
    quoteFields: item.quoteFields,
  }
}

async function sourceProducts(all: boolean): Promise<Product[]> {
  if (demo) {
    const records = await db.product.findMany({
      where: all ? {} : { enabled: true },
      orderBy: [{ upgrade: 'asc' }, { price: 'asc' }, { id: 'asc' }],
    })
    return records.map(productView)
  }
  const { currency, items } = await fetchMisebakoCatalog()
  return items.map((item) => catalogProduct(item, currency))
}

export async function saleProduct(id: string) {
  const product = (await sourceProducts(false)).find((item) => item.id === id)
  if (!product) throw new ApiError(404, '商品已下架，请重新选择')
  if (product.priceStatus === 'pending') throw new ApiError(409, '此商品暂不可报价')
  return product
}

export async function products(all = false): Promise<Product[]> {
  const catalog = await sourceProducts(all)
  if (all) return catalog
  const policy = await loadPricingPolicy()
  const needsRate =
    policy.fxMode === 'auto' &&
    catalog.some(
      (item) =>
        item.pricingMode !== 'input' &&
        !item.upgrade &&
        item.priceCurrency === 'USD' &&
        item.price > 0,
    )
  const rate = needsRate ? await exchangeRate() : undefined
  return catalog.map((item) => {
    if (item.pricingMode === 'input' || item.upgrade) return item
    if (item.price <= 0) {
      return item.priceCurrency === 'USD'
        ? { ...item, price: 0, priceCurrency: 'CNY', priceStatus: 'pending' }
        : item
    }
    if (item.priceCurrency === 'USD' && policy.fxMode === 'auto' && !rate) {
      return { ...item, price: 0, priceCurrency: 'CNY', priceStatus: 'pending' }
    }
    try {
      const priced = priceOffer({
        baseMinor: item.price,
        currency: item.priceCurrency,
        rateE8: rate?.rateE8,
        policy,
        product: item,
      })
      return {
        ...item,
        price: priced.retailCny,
        priceCurrency: 'CNY',
        roundingStep: priced.roundingStep,
        priceStatus: priced.retailCny > 0 && item.priceStatus !== 'pending' ? 'ready' : 'pending',
      }
    } catch {
      return {
        ...item,
        price: 0,
        priceCurrency: 'CNY',
        priceStatus: 'pending',
      }
    }
  })
}
