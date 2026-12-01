import { convertedSubscriptionPrice } from '../pricing'
import type { Product } from '../types'
import { ApiError, demo } from './config'
import { productView } from './data'
import { db } from './db'
import { exchangeRate } from './exchange-rates'
import { fetchMisebakoCatalog, purchasableMinor } from './integrations/misebako'

type Catalog = Awaited<ReturnType<typeof fetchMisebakoCatalog>>

export function catalogProduct(
  item: Catalog['items'][number],
  currency: Catalog['currency'],
): Product {
  return {
    id: item.id,
    name: item.title,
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
  const needsRate = catalog.some((item) => item.priceCurrency === 'USD' && item.price > 0)
  const rate = needsRate ? await exchangeRate() : undefined
  return catalog.map((item) => {
    if (item.priceCurrency !== 'USD' || item.pricingMode === 'input') return item
    let price = 0
    if (rate && item.price > 0) {
      try {
        price = convertedSubscriptionPrice(item.price, rate.rateE8, item.roundingStep)
      } catch {}
    }
    return {
      ...item,
      price,
      priceCurrency: 'CNY',
      priceStatus: price && item.priceStatus !== 'pending' ? 'ready' : 'pending',
    }
  })
}
