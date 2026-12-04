import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  config: { demo: false },
  quoteFindFirst: vi.fn(),
  quoteUpdateMany: vi.fn(),
  quoteFindUniqueOrThrow: vi.fn(),
  settingFindUnique: vi.fn(),
  getPriceRequest: vi.fn(),
  exchangeRate: vi.fn(),
  origin: 'https://store.example',
}))

vi.mock('./db', async (original) => ({
  ...(await original<typeof import('./db')>()),
  db: {
    quote: { findFirst: mocks.quoteFindFirst },
    setting: { findUnique: mocks.settingFindUnique },
  },
  transaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>) =>
    fn({
      quote: {
        updateMany: mocks.quoteUpdateMany,
        findUniqueOrThrow: mocks.quoteFindUniqueOrThrow,
      },
      funnelEvent: { createMany: vi.fn() },
    }),
  ),
}))
vi.mock('./config', async (original) => ({
  ...(await original<typeof import('./config')>()),
  get demo() {
    return mocks.config.demo
  },
}))
vi.mock('./exchange-rates', async (original) => ({
  ...(await original<typeof import('./exchange-rates')>()),
  exchangeRate: mocks.exchangeRate,
}))
vi.mock('./integrations/misebako', async (original) => ({
  ...(await original<typeof import('./integrations/misebako')>()),
  misebakoOrigin: () => mocks.origin,
  getMisebakoPriceRequest: mocks.getPriceRequest,
}))

import { readQuote } from './quotes'

const pendingRecord = {
  id: 'q_local_pending',
  browserDigest: 'browser-1',
  productId: 'direct-plus',
  email: 'buyer@example.com',
  amount: 0,
  status: 'pending',
  targetPlan: 'ChatGPT Plus',
  upstreamOrigin: mocks.origin,
  upstreamPriceRequestId: '742d1101-bcc7-4372-9fb5-c942ac596846',
  expiresAt: new Date(Date.now() + 300_000),
  pricingSnapshot: { mode: 'misebako', upstreamCurrency: 'USD' },
  product: {
    pricingMode: 'fixed',
    upgrade: false,
    quoteFields: [
      { key: 'session', label: 'ChatGPT Session', type: 'credential', control: 'textarea' },
      { key: 'billing_name', label: '账单姓名', type: 'text', maxLength: 64, optional: true },
      { key: 'region_hint', label: '地区备注', type: 'text', optional: true },
    ],
  },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.config.demo = false
  mocks.quoteFindFirst.mockResolvedValue(pendingRecord)
  mocks.settingFindUnique.mockResolvedValue(null)
})

describe('Misebako quote decline mapping', () => {
  it('maps quote_billing_name_invalid to a targeted billing_name ApiError', async () => {
    mocks.getPriceRequest.mockResolvedValueOnce({
      status: 'declined',
      code: 'quote_billing_name_invalid',
    })
    await expect(readQuote(pendingRecord.id, 'browser-1')).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('账单姓名'),
      details: { code: 'quote_billing_name_invalid', fieldKey: 'billing_name' },
    })
  })

  it('maps generic quote_<field>_invalid codes using the product field label', async () => {
    mocks.getPriceRequest.mockResolvedValueOnce({
      status: 'declined',
      code: 'quote_region_hint_invalid',
    })
    await expect(readQuote(pendingRecord.id, 'browser-1')).rejects.toMatchObject({
      status: 409,
      message: '请核对「地区备注」后再重新询价',
      details: { code: 'quote_region_hint_invalid', fieldKey: 'region_hint' },
    })
  })

  it('maps quote_session_expired and quote_blocked_account_deactivated cleanly', async () => {
    mocks.getPriceRequest
      .mockResolvedValueOnce({ status: 'declined', code: 'quote_session_expired' })
      .mockResolvedValueOnce({ status: 'declined', code: 'quote_blocked_account_deactivated' })
      .mockResolvedValueOnce({ status: 'declined', code: 'invalid_quote_inputs' })

    await expect(readQuote(pendingRecord.id, 'browser-1')).rejects.toMatchObject({
      status: 409,
      details: { code: 'quote_session_expired', fieldKey: 'session' },
    })
    await expect(readQuote(pendingRecord.id, 'browser-1')).rejects.toMatchObject({
      status: 409,
      message: '该账号已停用，请更换账号',
      details: { code: 'quote_blocked_account_deactivated' },
    })
    await expect(readQuote(pendingRecord.id, 'browser-1')).rejects.toMatchObject({
      status: 409,
      message: '请核对已填信息，再重新获取报价',
      details: { code: 'invalid_quote_inputs' },
    })
  })

  it('applies reseller markup strategy and records raw costFloor and minProfitFloor on Misebako quotes', async () => {
    const expiresAt = new Date(Date.now() + 300_000)
    mocks.settingFindUnique.mockResolvedValueOnce({
      body: {
        pricing: {
          fxMode: 'manual',
          fxRateBps: 72000, // 7.2000
          defaultRule: {
            markupBps: 1500, // +15%
            serviceFee: 500, // +¥5
            minimumProfit: 2000, // ¥20
            minimum: 100,
            roundingStep: 100,
          },
          overrides: {},
        },
      },
    })
    mocks.getPriceRequest.mockResolvedValueOnce({
      status: 'quoted',
      quote: {
        id: '11111111-1111-4111-8111-111111111111',
        skuId: 'direct-plus',
        quantity: 1,
        total: '2000', // $20.00 -> cost ¥144.00 -> +15% + ¥5 = ¥170.60 -> rounded ¥171.00
        currency: 'USD',
        expiresAt: expiresAt.toISOString(),
        fulfillmentMode: 'DIRECT',
        accountMask: 'b***@example.com',
      },
    })
    mocks.quoteFindUniqueOrThrow.mockImplementationOnce(async () => ({
      ...pendingRecord,
      status: 'ready',
      amount: 17100,
      upstreamQuoteId: '11111111-1111-4111-8111-111111111111',
      expiresAt,
      pricingSnapshot: mocks.quoteUpdateMany.mock.calls[0][0].data.pricingSnapshot,
    }))

    const ready = await readQuote(pendingRecord.id, 'browser-1')
    expect(mocks.exchangeRate).not.toHaveBeenCalled()
    expect(ready).toMatchObject({ status: 'ready', amount: 17100, accountMask: 'b***@example.com' })
    expect(mocks.quoteUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amount: 17100,
          pricingSnapshot: expect.objectContaining({
            mode: 'misebako',
            upstreamTotalMinor: '2000',
            upstreamCurrency: 'USD',
            costFloor: 14400,
            minProfitFloor: 16400,
            pricingStrategy: 'default',
            fxMode: 'manual',
            fxRateE8: 720_000_000,
          }),
        }),
      }),
    )
  })
})
