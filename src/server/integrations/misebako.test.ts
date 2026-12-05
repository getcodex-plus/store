import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertMisebakoReceipt,
  createMisebakoPriceRequest,
  fetchMisebakoCatalog,
  getMisebakoOrder,
  getMisebakoPriceRequest,
  misebakoOrigin,
  placeMisebakoOrder,
  submitMisebakoCredential,
} from './misebako'

const origin = 'https://store.example'
const requestId = '742d1101-bcc7-4372-9fb5-c942ac596846'
const quoteId = '75ee2981-541d-4122-a399-35f154d3b21b'
const orderId = '67601a58-dd67-4c64-9996-3e2be23a72aa'
const future = '2099-01-01T00:00:00.000Z'
const offer = {
  id: 'target-pro',
  title: 'Pro',
  description: '根据当前订阅报价',
  supplierFulfilled: true,
  purchaseMode: 'PLUGIN',
  fulfillmentMode: 'DIRECT',
  pricingMode: 'INPUT',
  unitMinor: null,
  priceUntil: null,
  merchantFixedPrice: false,
  quoteFields: [{ key: 'session', label: '账号信息', type: 'credential', control: 'textarea' }],
}
const receipt = {
  id: orderId,
  quoteId,
  skuId: offer.id,
  quantity: 1,
  external: true,
  fulfillmentMode: 'DIRECT',
  total: '3107',
  currency: 'USD',
  status: 'WAITING',
  needsInput: { fieldKey: 'session', hint: '请更新账号信息', reason: 'credential_invalid' },
}
const wire = (body: unknown, status = 200) => Response.json(body, { status })
const fetcher = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubEnv('MISEBAKO_ORIGIN', `${origin}/`)
  vi.stubEnv('MISEBAKO_API_KEY', 'store-buyer-test')
  vi.stubEnv('MISEBAKO_DIRECT_SKUS', `${offer.id}, recharge, other, manual`)
  vi.stubEnv('MISEBAKO_UPGRADE_SKUS', offer.id)
  vi.stubGlobal('fetch', fetcher)
})
afterEach(() => {
  fetcher.mockReset()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Misebako native buyer contract', () => {
  it('only lists published allowlisted supplier-direct offers, without leaking the key to the public catalog', async () => {
    fetcher.mockResolvedValue(
      wire({
        currency: 'USD',
        items: [
          { ...offer, id: 'unlisted' },
          { ...offer, id: 'other', supplierFulfilled: false },
          { ...offer, id: 'manual', fulfillmentMode: 'MANUAL' },
          { ...offer, id: 'other', purchaseMode: 'OTHER' },
          { ...offer, id: 'recharge', unitMinor: '207', pricingMode: 'FIXED', priceUntil: future },
          offer,
        ],
      }),
    )
    const catalog = await fetchMisebakoCatalog()
    expect(
      catalog.items.map(({ id, upgrade, priceUnavailable }) => ({ id, upgrade, priceUnavailable })),
    ).toEqual([
      { id: 'recharge', upgrade: false, priceUnavailable: false },
      { id: offer.id, upgrade: true, priceUnavailable: false },
    ])
    expect(fetcher.mock.calls[0][0]).toBe(`${origin}/api/v1/catalog`)
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)
  })

  it('uses upstream product.name as displayName and disambiguates multiple SKUs under the same product', async () => {
    vi.stubEnv(
      'MISEBAKO_DIRECT_SKUS',
      'chatgpt-plus-eg-direct,chatgpt-upgrade-plus-direct,chatgpt-upgrade-pro-100-direct,legacy-no-product',
    )
    vi.stubEnv('MISEBAKO_UPGRADE_SKUS', 'chatgpt-upgrade-plus-direct,chatgpt-upgrade-pro-100-direct')
    fetcher.mockResolvedValueOnce(
      wire({
        currency: 'USD',
        items: [
          {
            ...offer,
            id: 'chatgpt-plus-eg-direct',
            title: '埃及',
            product: { id: 'chatgpt-plus', name: 'ChatGPT Plus' },
            pricingMode: 'FIXED',
            unitMinor: '1800',
            merchantFixedPrice: true,
          },
          {
            ...offer,
            id: 'chatgpt-upgrade-plus-direct',
            title: '升级至 Plus',
            product: { id: 'chatgpt-upgrade', name: 'ChatGPT 升级' },
          },
          {
            ...offer,
            id: 'chatgpt-upgrade-pro-100-direct',
            title: '升级至 Pro 100',
            product: { id: 'chatgpt-upgrade', name: 'ChatGPT 升级' },
          },
          {
            ...offer,
            id: 'legacy-no-product',
            title: 'Fallback SKU Title',
            pricingMode: 'FIXED',
            unitMinor: '500',
            merchantFixedPrice: true,
          },
        ],
      }),
    )
    const catalog = await fetchMisebakoCatalog()
    expect(catalog.items.map(({ id, displayName }) => ({ id, displayName }))).toEqual([
      { id: 'chatgpt-plus-eg-direct', displayName: 'ChatGPT Plus' },
      { id: 'chatgpt-upgrade-plus-direct', displayName: 'ChatGPT 升级 · 升级至 Plus' },
      { id: 'chatgpt-upgrade-pro-100-direct', displayName: 'ChatGPT 升级 · 升级至 Pro 100' },
      { id: 'legacy-no-product', displayName: 'Fallback SKU Title' },
    ])
  })

  it('fails closed without an explicit source allowlist and when upgrade SKUs are outside it', async () => {
    vi.stubEnv('MISEBAKO_DIRECT_SKUS', '')
    await expect(fetchMisebakoCatalog()).rejects.toMatchObject({ status: 503 })
    vi.stubEnv('MISEBAKO_DIRECT_SKUS', 'recharge')
    await expect(fetchMisebakoCatalog()).rejects.toMatchObject({ status: 503 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not send credentials to a store using a ledger the supplier cannot quote', async () => {
    fetcher.mockResolvedValueOnce(wire({ currency: 'CNY', items: [offer] }))
    await expect(
      createMisebakoPriceRequest(offer.id, { session: 'private' }),
    ).rejects.toMatchObject({
      status: 503,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('refuses to submit credentials when a published SKU is no longer direct or its price is stale', async () => {
    for (const changed of [
      { ...offer, fulfillmentMode: 'MANUAL' },
      { ...offer, pricingMode: 'FIXED', unitMinor: '1000', merchantFixedPrice: true },
      { ...offer, quoteFields: [{ key: 'other', type: 'text', label: 'Other' }] },
      {
        ...offer,
        id: 'recharge',
        unitMinor: '1000',
        pricingMode: 'FIXED',
        priceUntil: '2020-01-01T00:00:00.000Z',
      },
      { ...offer, id: 'recharge', unitMinor: '0', pricingMode: 'FIXED', merchantFixedPrice: true },
    ]) {
      fetcher.mockResolvedValueOnce(wire({ currency: 'USD', items: [changed] }))
      await expect(createMisebakoPriceRequest(changed.id, { session: 'private' })).rejects.toThrow()
    }
    expect(fetcher.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
  })

  it('uses plugin input fields for a single-unit asynchronous quote and preserves the exact currency and amount', async () => {
    const inputs = { session: 'buyer-private-session', codex_credits_quantity: '250' }
    fetcher
      .mockResolvedValueOnce(
        wire({
          currency: 'USD',
          items: [
            {
              ...offer,
              quoteFields: [
                ...offer.quoteFields,
                {
                  key: 'codex_credits_quantity',
                  label: '额度',
                  type: 'integer_step',
                  min: 250,
                  max: 250000,
                  step: 250,
                },
              ],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(wire({ id: requestId, expiresAt: future }, 202))
      .mockResolvedValueOnce(wire({ status: 'pending' }))
      .mockResolvedValueOnce(
        wire({
          status: 'quoted',
          quote: {
            id: quoteId,
            skuId: offer.id,
            quantity: 1,
            total: '3107',
            currency: 'USD',
            fulfillmentMode: 'DIRECT',
            expiresAt: future,
            accountMask: 'a***@example.com',
          },
        }),
      )
    await expect(createMisebakoPriceRequest(offer.id, inputs)).resolves.toMatchObject({
      pending: { id: requestId, expiresAt: future },
      item: { id: offer.id, upgrade: true },
      currency: 'USD',
    })
    expect(fetcher.mock.calls[1][0]).toBe(`${origin}/api/v1/price-requests`)
    const options = fetcher.mock.calls[1][1]!
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' })
    expect(new Headers(options.headers).get('Authorization')).toBe('Bearer store-buyer-test')
    expect(JSON.parse(String(options.body))).toEqual({ skuId: offer.id, quantity: 1, inputs })
    await expect(getMisebakoPriceRequest(requestId)).resolves.toEqual({ status: 'pending' })
    await expect(getMisebakoPriceRequest(requestId)).resolves.toMatchObject({
      status: 'quoted',
      quote: { id: quoteId, total: '3107', currency: 'USD' },
    })
    expect(fetcher.mock.calls[2][0]).toBe(`${origin}/api/v1/price-requests/${requestId}`)
    expect(fetcher.mock.calls.slice(2).every(([, init]) => !init?.body)).toBe(true)
  })

  it('creates by approved quote and idempotency key and renews only the original order', async () => {
    fetcher
      .mockResolvedValueOnce(wire(receipt))
      .mockResolvedValueOnce(wire(receipt))
      .mockResolvedValueOnce(wire({ ...receipt, status: 'PENDING', needsInput: undefined }))
    const placed = await placeMisebakoOrder(quoteId, 'o_local_order')
    assertMisebakoReceipt(placed, { quoteId, skuId: offer.id, total: '3107', currency: 'USD' })
    expect(fetcher.mock.calls[0][0]).toBe(`${origin}/api/v1/orders`)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ quoteId })
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('Idempotency-Key')).toBe(
      'o_local_order',
    )
    const waiting = await getMisebakoOrder(orderId)
    expect(waiting.needsInput).toEqual({
      fieldKey: 'session',
      hint: '请更新账号信息',
      reason: 'credential_invalid',
    })
    expect(() =>
      assertMisebakoReceipt(waiting, {
        quoteId,
        skuId: offer.id,
        total: '3107',
        currency: 'CNY',
        orderId,
      }),
    ).toThrow()
    await submitMisebakoCredential(orderId, 'renewed-session')
    expect(fetcher.mock.calls[2][0]).toBe(`${origin}/api/v1/orders/${orderId}/credentials`)
    expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({
      fieldKey: 'session',
      value: 'renewed-session',
    })
  })

  it('supports optional billing_name fields, drops blank optional values, and preserves field decline codes', async () => {
    const withBillingName = {
      ...offer,
      quoteFields: [
        ...offer.quoteFields,
        {
          key: 'billing_name',
          label: '账单姓名',
          type: 'text',
          description: '留空则使用默认值',
          maxLength: 64,
          optional: true,
        },
      ],
    }
    fetcher
      .mockResolvedValueOnce(wire({ currency: 'USD', items: [withBillingName] }))
      .mockResolvedValueOnce(wire({ id: requestId, expiresAt: future }, 202))
      .mockResolvedValueOnce(wire({ currency: 'USD', items: [withBillingName] }))
      .mockResolvedValueOnce(wire({ id: requestId, expiresAt: future }, 202))
      .mockResolvedValueOnce(wire({ currency: 'USD', items: [withBillingName] }))
      .mockResolvedValueOnce(wire({ status: 'declined', code: 'quote_billing_name_invalid' }))
      .mockResolvedValueOnce(wire({ status: 'declined', code: 'invalid_quote_inputs' }))
      .mockResolvedValueOnce(wire({ currency: 'EUR', items: [withBillingName] }))

    const omitted = await createMisebakoPriceRequest(offer.id, {
      session: 'buyer-private-session',
      billing_name: '   ',
    })
    expect(omitted.item.quoteFields[1]).toMatchObject({ key: 'billing_name', optional: true })
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
      skuId: offer.id,
      quantity: 1,
      inputs: { session: 'buyer-private-session' },
    })

    await createMisebakoPriceRequest(offer.id, {
      session: 'buyer-private-session',
      billing_name: 'Jane Doe',
    })
    expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body))).toEqual({
      skuId: offer.id,
      quantity: 1,
      inputs: { session: 'buyer-private-session', billing_name: 'Jane Doe' },
    })

    await expect(
      createMisebakoPriceRequest(offer.id, {
        session: 'buyer-private-session',
        unknown_field: 'x',
      }),
    ).rejects.toMatchObject({ code: 'invalid_quote_inputs', status: 422 })

    await expect(getMisebakoPriceRequest(requestId)).resolves.toEqual({
      status: 'declined',
      code: 'quote_billing_name_invalid',
    })
    await expect(getMisebakoPriceRequest(requestId)).resolves.toEqual({
      status: 'declined',
      code: 'invalid_quote_inputs',
    })
    await expect(fetchMisebakoCatalog()).rejects.toMatchObject({ status: 503 })
  })

  it('parses optional inputUpdate, allowlisted order failure reasons, and input_update_busy errors', async () => {
    fetcher
      .mockResolvedValueOnce(
        wire({
          ...receipt,
          status: 'PENDING',
          needsInput: undefined,
          inputUpdate: {
            fieldKey: 'session',
            label: 'ChatGPT Session',
            hint: '订单仍在处理。如需更换，请使用原 ChatGPT 账号的新 Session。',
            reason: null,
          },
        }),
      )
      .mockResolvedValueOnce(
        wire({
          ...receipt,
          status: 'RELEASED',
          needsInput: undefined,
          reason: 'SUPPLIER_SESSION_ENDED',
        }),
      )
      .mockResolvedValueOnce(
        wire({
          ...receipt,
          status: 'RELEASED',
          needsInput: undefined,
          reason: 'untrusted-freeform-text',
        }),
      )
      .mockResolvedValueOnce(wire({ code: 'input_update_busy' }, 409))

    const updating = await getMisebakoOrder(orderId)
    expect(updating.inputUpdate).toEqual({
      fieldKey: 'session',
      label: 'ChatGPT Session',
      hint: '订单仍在处理。如需更换，请使用原 ChatGPT 账号的新 Session。',
      reason: null,
    })
    await expect(getMisebakoOrder(orderId)).resolves.toMatchObject({
      status: 'RELEASED',
      reason: 'SUPPLIER_SESSION_ENDED',
    })
    await expect(getMisebakoOrder(orderId)).resolves.toMatchObject({
      status: 'RELEASED',
      reason: null,
    })
    await expect(submitMisebakoCredential(orderId, 'renewed-session')).rejects.toMatchObject({
      code: 'input_update_busy',
      status: 409,
    })
  })

  it('maps untrusted error bodies and third-party fields to safe errors before they reach the buyer or logs', async () => {
    fetcher
      .mockResolvedValueOnce(wire({ status: 'declined', code: 'buyer-private-text' }))
      .mockResolvedValueOnce(wire({ code: 'buyer-private-text', title: 'private' }, 409))
      .mockResolvedValueOnce(wire({ code: 'quote_expired' }, 401))
      .mockResolvedValueOnce(wire({ code: 'quote_expired' }, 409))
      .mockResolvedValueOnce(wire({ ...receipt, external: false }))
    await expect(getMisebakoPriceRequest(requestId)).resolves.toEqual({ status: 'declined' })
    await expect(getMisebakoOrder(orderId)).rejects.toMatchObject({ code: 'upstream_unavailable' })
    await expect(placeMisebakoOrder(quoteId, 'o_local_order')).rejects.toMatchObject({
      code: 'upstream_unavailable',
    })
    await expect(placeMisebakoOrder(quoteId, 'o_local_order')).rejects.toMatchObject({
      code: 'quote_expired',
    })
    await expect(getMisebakoOrder(orderId)).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('accepts only a configured absolute origin, never an external plaintext endpoint or a credential-bearing URL', () => {
    for (const value of [
      'http://public.example',
      `${origin}/api`,
      'https://key@store.example',
      `${origin}?key=secret`,
    ]) {
      vi.stubEnv('MISEBAKO_ORIGIN', value)
      expect(() => misebakoOrigin()).toThrow()
    }
    vi.stubEnv('MISEBAKO_ORIGIN', 'http://127.0.0.1:3800/')
    expect(misebakoOrigin()).toBe('http://127.0.0.1:3800')
  })
})
