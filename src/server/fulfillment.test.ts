import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  config: { demo: false },
  order: vi.fn(),
  update: vi.fn(),
  markAttempt: vi.fn(),
  quote: vi.fn(),
  place: vi.fn(),
  get: vi.fn(),
  complete: vi.fn(),
  store: 'https://store.example',
}))
vi.mock('./db', () => ({
  db: { order: { updateMany: mocks.markAttempt } },
  upstreamTransaction: {},
  transaction: (run: (client: unknown) => unknown) =>
    run({
      order: { update: mocks.update },
      quote: { findUnique: mocks.quote },
    }),
}))
vi.mock('./config', async (original) => ({
  ...(await original<typeof import('./config')>()),
  get demo() {
    return mocks.config.demo
  },
}))
vi.mock('./services', () => ({
  completeOrderInTransaction: mocks.complete,
  lockOrderForCompletion: mocks.order,
}))
vi.mock('./integrations/misebako', async (original) => ({
  ...(await original<typeof import('./integrations/misebako')>()),
  misebakoOrigin: () => mocks.store,
  placeMisebakoOrder: mocks.place,
  getMisebakoOrder: mocks.get,
}))
import { fulfillOrder } from './fulfillment'
import { MisebakoError } from './integrations/misebako'

const quoteId = 'c0d59551-5f92-464e-9efb-e9c4aa154ba7'
const upstreamOrderId = '0b64aab6-d312-4c15-bddc-fcd74e510c5b'
const paid = {
  id: 'o_local_paid',
  status: 'processing',
  kind: 'purchase',
  quoteId: 'q_local',
  productId: 'upgrade-pro',
  upstreamOrderId: null,
  submissionAttempted: true,
}
const quote = {
  id: paid.quoteId,
  productId: paid.productId,
  upstreamQuoteId: quoteId,
  upstreamOrigin: mocks.store,
  pricingSnapshot: { upstreamCurrency: 'USD', upstreamTotalMinor: '3591' },
}
const receipt = {
  id: upstreamOrderId,
  quoteId,
  skuId: paid.productId,
  total: '3591',
  currency: 'USD',
  status: 'PENDING',
  quantity: 1,
  fulfillmentMode: 'DIRECT',
  external: true,
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.config.demo = false
  mocks.order.mockResolvedValue(paid)
  mocks.quote.mockResolvedValue(quote)
  mocks.update.mockImplementation(async ({ data }) => ({ ...paid, ...data }))
})

describe('Misebako paid-order worker', () => {
  it('does not contact the supplier or complete unpaid, terminal, or wallet top-up orders', async () => {
    for (const fields of [{ status: 'unpaid' }, { status: 'failed' }, { kind: 'topup' }]) {
      mocks.order.mockResolvedValueOnce({ ...paid, ...fields })
      await fulfillOrder(paid.id)
    }
    expect(mocks.place).not.toHaveBeenCalled()
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  it('replays the same quote and idempotency key after a lost response, then only polls the accepted order', async () => {
    mocks.place
      .mockRejectedValueOnce(new MisebakoError('upstream_unavailable'))
      .mockResolvedValueOnce(receipt)
    await expect(fulfillOrder(paid.id)).rejects.toMatchObject({ code: 'upstream_unavailable' })
    expect(mocks.update).not.toHaveBeenCalled()
    await expect(fulfillOrder(paid.id)).resolves.toBe(false)
    expect(mocks.place.mock.calls).toEqual([
      [quoteId, paid.id],
      [quoteId, paid.id],
    ])
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: paid.id },
      data: {
        upstreamOrderId,
        status: 'processing',
        fulfillmentStatus: 'pending',
      },
    })
    expect(mocks.complete).not.toHaveBeenCalled()
    mocks.order.mockResolvedValue({ ...paid, upstreamOrderId })
    mocks.get.mockResolvedValue({ ...receipt, status: 'DELIVERED' })
    await expect(fulfillOrder(paid.id)).resolves.toBe(true)
    expect(mocks.get).toHaveBeenCalledWith(upstreamOrderId)
    expect(mocks.place).toHaveBeenCalledTimes(2)
    expect(mocks.complete).toHaveBeenCalledOnce()
  })

  it('waits for a replacement session on the same order and continues tracking the upstream deadline', async () => {
    mocks.order.mockResolvedValue({ ...paid, upstreamOrderId })
    mocks.get.mockResolvedValueOnce({
      ...receipt,
      status: 'WAITING',
      needsInput: { fieldKey: 'session' },
    })
    await expect(fulfillOrder(paid.id)).resolves.toBe(false)
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { upstreamOrderId, status: 'needs_session', fulfillmentStatus: 'waiting' },
      }),
    )
    mocks.order.mockResolvedValue({ ...paid, status: 'needs_session', upstreamOrderId })
    mocks.get.mockResolvedValueOnce({ ...receipt, status: 'RELEASED' })
    await expect(fulfillOrder(paid.id)).resolves.toBe(true)
    expect(mocks.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          upstreamOrderId,
          status: 'failed',
          fulfillmentStatus: 'released',
          failureReason: 'upstream_released',
        },
      }),
    )
    expect(mocks.place).not.toHaveBeenCalled()
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  it('tracks optional inputUpdate while processing and records safe upstream failure reasons', async () => {
    mocks.order.mockResolvedValue({ ...paid, upstreamOrderId })
    mocks.get.mockResolvedValueOnce({
      ...receipt,
      status: 'PENDING',
      inputUpdate: { fieldKey: 'session', reason: null },
    })
    await expect(fulfillOrder(paid.id)).resolves.toBe(false)
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { upstreamOrderId, status: 'processing', fulfillmentStatus: 'input_update' },
      }),
    )

    mocks.get.mockResolvedValueOnce({ ...receipt, status: 'PENDING' })
    await expect(fulfillOrder(paid.id)).resolves.toBe(false)
    expect(mocks.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { upstreamOrderId, status: 'processing', fulfillmentStatus: 'pending' },
      }),
    )

    mocks.get.mockResolvedValueOnce({
      ...receipt,
      status: 'RELEASED',
      reason: 'SUPPLIER_SESSION_ENDED',
    })
    await expect(fulfillOrder(paid.id)).resolves.toBe(true)
    expect(mocks.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          upstreamOrderId,
          status: 'failed',
          fulfillmentStatus: 'released',
          failureReason: 'upstream_supplier_session_ended',
        },
      }),
    )
  })

  it('does not replace a confirmed expired quote after payment or assume an ambiguous conflict is non-delivery', async () => {
    mocks.place
      .mockRejectedValueOnce(new MisebakoError('idempotency_conflict'))
      .mockRejectedValueOnce(new MisebakoError('quote_expired'))
    await expect(fulfillOrder(paid.id)).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(mocks.update).not.toHaveBeenCalled()
    await expect(fulfillOrder(paid.id)).resolves.toBe(true)
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: paid.id },
      data: {
        status: 'failed',
        fulfillmentStatus: 'quote_expired',
        failureReason: 'quote_expired',
      },
    })
    expect(mocks.place.mock.calls).toEqual([
      [quoteId, paid.id],
      [quoteId, paid.id],
    ])
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  it('refuses changed bindings, wrong receipts and missing cost snapshots rather than crediting the buyer', async () => {
    mocks.quote
      .mockResolvedValueOnce({ ...quote, upstreamOrigin: 'https://new.example' })
      .mockResolvedValueOnce({ ...quote, pricingSnapshot: null })
    await expect(fulfillOrder(paid.id)).rejects.toMatchObject({ code: 'store_changed' })
    await expect(fulfillOrder(paid.id)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(mocks.place).not.toHaveBeenCalled()
    for (const change of [
      { total: '1' },
      { quoteId: 'wrong' },
      { skuId: 'other' },
      { currency: 'CNY' },
    ]) {
      mocks.place.mockResolvedValueOnce({ ...receipt, status: 'DELIVERED', ...change })
      await expect(fulfillOrder(paid.id)).rejects.toMatchObject({ code: 'invalid_response' })
    }
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.complete).not.toHaveBeenCalled()
  })

  it('simulates only explicitly local demo quotes, never a real bound order after a mode switch', async () => {
    mocks.config.demo = true
    await expect(fulfillOrder(paid.id)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(mocks.complete).not.toHaveBeenCalled()
    mocks.quote.mockResolvedValue({
      ...quote,
      upstreamQuoteId: null,
      upstreamOrigin: null,
      pricingSnapshot: { mode: 'demo' },
    })
    await expect(fulfillOrder(paid.id)).resolves.toBe(true)
    expect(mocks.place).not.toHaveBeenCalled()
    expect(mocks.complete).toHaveBeenCalledOnce()
  })
})
