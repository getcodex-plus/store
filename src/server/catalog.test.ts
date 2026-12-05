import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  config: { demo: false },
  settingFindUnique: vi.fn(),
  fetchMisebakoCatalog: vi.fn(),
  exchangeRate: vi.fn(),
}))

vi.mock('./config', async (original) => ({
  ...(await original<typeof import('./config')>()),
  get demo() {
    return mocks.config.demo
  },
}))
vi.mock('./db', async (original) => ({
  ...(await original<typeof import('./db')>()),
  db: { setting: { findUnique: mocks.settingFindUnique } },
}))
vi.mock('./exchange-rates', async (original) => ({
  ...(await original<typeof import('./exchange-rates')>()),
  exchangeRate: mocks.exchangeRate,
}))
vi.mock('./integrations/misebako', async (original) => ({
  ...(await original<typeof import('./integrations/misebako')>()),
  fetchMisebakoCatalog: mocks.fetchMisebakoCatalog,
}))

import { products } from './catalog'

const upstreamItems = [
  {
    id: 'direct-plus',
    title: '埃及',
    displayName: 'ChatGPT Plus',
    product: { id: 'chatgpt-plus', name: 'ChatGPT Plus' },
    description: 'Plus',
    pricingMode: 'FIXED' as const,
    unitMinor: '1800',
    quoteFields: [{ key: 'session', label: 'Session', type: 'credential' as const }],
    merchantFixedPrice: true,
    priceUnavailable: false,
    priceUntil: null,
    upgrade: false,
  },
  {
    id: 'direct-go',
    title: '埃及',
    displayName: 'ChatGPT Go',
    product: { id: 'chatgpt-go', name: 'ChatGPT Go' },
    description: 'Go',
    pricingMode: 'FIXED' as const,
    unitMinor: '500',
    quoteFields: [{ key: 'session', label: 'Session', type: 'credential' as const }],
    merchantFixedPrice: true,
    priceUnavailable: false,
    priceUntil: null,
    upgrade: false,
  },
  {
    id: 'upgrade-pro',
    title: '升级至 Pro 100',
    displayName: 'ChatGPT 升级',
    product: { id: 'chatgpt-upgrade', name: 'ChatGPT 升级' },
    description: 'Upgrade',
    pricingMode: 'INPUT' as const,
    unitMinor: null,
    quoteFields: [{ key: 'session', label: 'Session', type: 'credential' as const }],
    merchantFixedPrice: false,
    priceUnavailable: false,
    priceUntil: null,
    upgrade: true,
  },
]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.config.demo = false
  mocks.fetchMisebakoCatalog.mockResolvedValue({ currency: 'USD', items: upstreamItems })
})

describe('storefront catalog pricing application', () => {
  it('applies global markup and per-SKU fixed overrides for buyers while keeping raw upstream prices for admin', async () => {
    mocks.settingFindUnique.mockResolvedValue({
      body: {
        pricing: {
          fxMode: 'manual',
          fxRateBps: 72000, // 7.20
          defaultRule: {
            markupBps: 1000, // +10%
            serviceFee: 500, // +¥5
            minimumProfit: 1000, // ¥10 min profit
            minimum: 100,
            roundingStep: 100,
          },
          overrides: {
            'direct-plus': {
              mode: 'fixed',
              fixedPrice: 15800, // ¥158.00
              protectCost: true,
              minimumProfit: 1000,
            },
          },
        },
      },
    })

    const storefront = await products(false)
    expect(mocks.exchangeRate).not.toHaveBeenCalled()
    // direct-plus: fixed override ¥158.00 (cost $18 * 7.2 = ¥129.60, floor ¥139.60 <= ¥158.00)
    expect(storefront.find((item) => item.id === 'direct-plus')).toMatchObject({
      name: 'ChatGPT Plus',
      price: 15800,
      priceCurrency: 'CNY',
      priceStatus: 'ready',
    })
    // direct-go: $5 * 7.2 = ¥36.00 cost -> 10%+¥5=¥44.60 vs minProfit ¥10 -> ¥46.00
    expect(storefront.find((item) => item.id === 'direct-go')).toMatchObject({
      name: 'ChatGPT Go',
      price: 4600,
      priceCurrency: 'CNY',
      priceStatus: 'ready',
    })
    // upgrade-pro: input pricing stays 0 until account quote
    expect(storefront.find((item) => item.id === 'upgrade-pro')).toMatchObject({
      price: 0,
      pricingMode: 'input',
      upgrade: true,
    })

    // Admin view (all = true) retains raw upstream USD costs
    const adminCatalog = await products(true)
    expect(adminCatalog.find((item) => item.id === 'direct-plus')).toMatchObject({
      price: 1800,
      priceCurrency: 'USD',
    })
  })
})
