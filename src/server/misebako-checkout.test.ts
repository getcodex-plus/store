import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) {
    const url = new URL(process.env.TEST_DATABASE_URL)
    url.searchParams.set('schema', `test_upgrade_${crypto.randomUUID().replaceAll('-', '')}`)
    process.env.DATABASE_URL = url.toString()
  }
  process.env.APP_MODE = 'live'
  process.env.APP_URL = 'https://shop.example'
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32)
})

import { seedDatabase } from '../../scripts/seed'
import { POST as notifyPayment } from '../app/api/payments/notify/[provider]/[revision]/route'
import { products } from './catalog'
import { userView } from './data'
import { cleanupTestDatabase, prepareTestDatabase } from './database-test-support'
import { db, transaction } from './db'
import { fulfillOrder } from './fulfillment'
import { analyticsVisitor, recordView } from './funnel'
import { integration, saveIntegration } from './integrations/config'
import { xorpaySignature } from './integrations/signatures'
import { quote, readQuote } from './quotes'
import { buyerOrder, confirmSession, newOrder, paymentInfo } from './services'

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip
suite('Misebako subscription upgrade checkout in live mode', () => {
  beforeAll(async () => {
    await prepareTestDatabase()
    await transaction(seedDatabase)
  }, 30_000)
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  afterAll(cleanupTestDatabase)

  it('records allowlisted first views without a local product and ignores other SKUs even if cached', async () => {
    const sku = 'unquoted-upgrade'
    const stale = 'previously-listed'
    vi.stubEnv('MISEBAKO_DIRECT_SKUS', sku)
    vi.stubEnv('MISEBAKO_UPGRADE_SKUS', sku)
    const browser = 'first-product-visitor'
    await db.product.create({
      data: {
        id: stale,
        name: stale,
        subtitle: '',
        description: '',
        price: 100,
        features: [],
        plan: stale,
      },
    })
    try {
      expect(await db.product.count({ where: { id: sku } })).toBe(0)
      await recordView(browser, 'plan_view', sku, 'bing')
      await recordView(browser, 'plan_view', sku, 'bing')
      await recordView(browser, 'plan_view', stale, 'bing')
      await recordView(browser, 'plan_view', 'arbitrary-sku', 'bing')
      expect(
        await db.funnelEvent.findMany({
          where: { visitorKey: analyticsVisitor(browser) },
          select: { event: true, source: true, productId: true },
        }),
      ).toEqual([{ event: 'plan_view', source: 'bing', productId: sku }])
    } finally {
      await db.product.delete({ where: { id: stale } })
    }
  })

  it('charges only the accepted account-specific quote and fulfills it once after a lost response', async () => {
    const origin = 'https://misebako.example'
    const sku = 'published-upgrade'
    vi.stubEnv('MISEBAKO_ORIGIN', origin)
    vi.stubEnv('MISEBAKO_API_KEY', 'store-buyer-test')
    vi.stubEnv('MISEBAKO_DIRECT_SKUS', `${sku},manual`)
    vi.stubEnv('MISEBAKO_UPGRADE_SKUS', sku)
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString()
    await db.exchangeRate.update({
      where: { id: 'USD_CNY' },
      data: {
        rateE8: 700_000_000n,
        sourceDate: now.toISOString().slice(0, 10),
        fetchedAt: now,
        expiresAt,
      },
    })
    const buyer = userView(
      await db.user.create({
        data: { id: 'upgrade-buyer', email: 'buyer@example.com', referralCode: 'test-buyer' },
      }),
    )
    const wallet = { userId: buyer.id }
    await db.wallet.create({ data: { ...wallet, balance: 50_000 } })
    const browser = 'upgrade-checkout-browser'
    const email = 'subscriber@example.com'
    const credential = crypto.randomUUID()
    const session = JSON.stringify({
      user: { email },
      accessToken: credential,
      sessionToken: credential,
    })
    const newCredential = crypto.randomUUID()
    const replacementSession = (accountEmail: string) =>
      JSON.stringify({
        user: { email: accountEmail },
        accessToken: newCredential,
        sessionToken: newCredential,
      })
    const offer = {
      id: sku,
      title: 'Pro subscription upgrade',
      description: 'For existing subscribers',
      supplierFulfilled: true,
      purchaseMode: 'PLUGIN',
      fulfillmentMode: 'DIRECT',
      pricingMode: 'INPUT',
      unitMinor: null,
      priceUntil: null,
      merchantFixedPrice: false,
      quoteFields: [
        { key: 'session', label: 'ChatGPT Session', type: 'credential', control: 'textarea' },
        {
          key: 'billing_name',
          label: '账单姓名',
          type: 'text',
          maxLength: 64,
          optional: true,
        },
      ],
    }
    const requestId = crypto.randomUUID()
    const quoteId = crypto.randomUUID()
    const upstreamOrderId = crypto.randomUUID()
    const terms = {
      skuId: sku,
      quantity: 1,
      total: '3107',
      currency: 'USD',
      fulfillmentMode: 'DIRECT',
    }
    const receipt = { ...terms, quoteId, id: upstreamOrderId, external: true }
    const waiting = { ...receipt, status: 'WAITING', needsInput: { fieldKey: 'session' } }
    const sessionUpdates: unknown[] = []
    let quoteReady = false
    const submissions: { body: unknown; key: string | null }[] = []
    const fetcher = vi.fn<typeof fetch>(async (url, options) => {
      const { pathname, origin: requestedOrigin } = new URL(String(url))
      expect(requestedOrigin).toBe(origin)
      switch (`${options?.method} ${pathname}`) {
        case 'GET /api/v1/catalog':
          return Response.json({
            currency: 'USD',
            items: [
              offer,
              { ...offer, id: 'unlisted' },
              { ...offer, id: 'manual', fulfillmentMode: 'MANUAL' },
            ],
          })
        case 'POST /api/v1/price-requests':
          expect(JSON.parse(String(options?.body))).toEqual({
            skuId: sku,
            quantity: 1,
            inputs: { session },
          })
          return Response.json({ id: requestId, expiresAt }, { status: 202 })
        case `GET /api/v1/price-requests/${requestId}`:
          return Response.json(
            quoteReady
              ? {
                  status: 'quoted',
                  quote: { ...terms, id: quoteId, expiresAt, accountMask: 's***@example.com' },
                }
              : { status: 'pending' },
          )
        case 'POST /api/v1/orders':
          submissions.push({
            body: JSON.parse(String(options?.body)),
            key: new Headers(options?.headers).get('Idempotency-Key'),
          })
          if (submissions.length === 1) throw new TypeError('receipt lost in transit')
          return Response.json(waiting)
        case `GET /api/v1/orders/${upstreamOrderId}`:
          return Response.json(
            sessionUpdates.length ? { ...receipt, status: 'DELIVERED' } : waiting,
          )
        case `POST /api/v1/orders/${upstreamOrderId}/credentials`:
          sessionUpdates.push(JSON.parse(String(options?.body)))
          return Response.json({ ...receipt, status: 'PENDING' })
        default:
          throw new Error(`Unexpected request: ${options?.method} ${pathname}`)
      }
    })
    vi.stubGlobal('fetch', fetcher)

    expect(await db.product.count({ where: { id: sku } })).toBe(0)
    expect(await products()).toMatchObject([
      { id: sku, upgrade: true, price: 0, pricingMode: 'input' },
    ])
    const pending = await quote(sku, session, browser)
    const localQuote = { id: pending.id }
    expect(pending).toMatchObject({ status: 'pending', amount: 0, email, productId: sku })
    const pendingRecord = await db.quote.findUniqueOrThrow({ where: localQuote })
    expect(pendingRecord).toMatchObject({
      upstreamOrigin: origin,
      upstreamPriceRequestId: requestId,
      upstreamQuoteId: null,
    })
    expect(JSON.stringify(pendingRecord)).not.toContain(credential)
    const beforeUnauthorizedRead = fetcher.mock.calls.length
    await expect(readQuote(pending.id, 'different-browser')).rejects.toMatchObject({ status: 404 })
    expect(fetcher).toHaveBeenCalledTimes(beforeUnauthorizedRead)
    await expect(readQuote(pending.id, browser)).resolves.toMatchObject({ status: 'pending' })
    const purchase = { quoteId: pending.id, channel: 'balance' as const, requestKey: 'buy-upgrade' }
    await expect(newOrder(buyer, browser, purchase)).rejects.toMatchObject({ status: 409 })
    expect(await db.order.count({ where: { quoteId: pending.id } })).toBe(0)
    expect(await db.job.count({ where: { order: { quoteId: pending.id } } })).toBe(0)
    expect(await db.wallet.findUniqueOrThrow({ where: wallet })).toMatchObject({ balance: 50_000 })

    quoteReady = true
    const ready = await readQuote(pending.id, browser)
    expect(ready).toMatchObject({
      id: pending.id,
      status: 'ready',
      amount: 21_749,
      accountMask: 's***@example.com',
    })
    const confirmed = await db.quote.findUniqueOrThrow({ where: localQuote })
    expect(confirmed).toMatchObject({
      upstreamOrigin: origin,
      upstreamPriceRequestId: requestId,
      upstreamQuoteId: quoteId,
      pricingSnapshot: {
        mode: 'misebako',
        upstreamTotalMinor: '3107',
        upstreamCurrency: 'USD',
        costFloor: 21_749,
      },
    })
    expect(JSON.stringify(confirmed)).not.toContain(credential)
    const order = await newOrder(buyer, browser, purchase)
    expect(order).toMatchObject({ status: 'processing', amount: 21_749, productId: sku, email })
    await expect(newOrder(buyer, browser, purchase)).resolves.toMatchObject({ id: order.id })
    expect(await db.job.count({ where: { orderId: order.id, done: false } })).toBe(1)
    expect(submissions).toHaveLength(0)

    const storedOrder = () => db.order.findUniqueOrThrow({ where: { id: order.id } })
    await expect(fulfillOrder(order.id)).rejects.toMatchObject({ code: 'upstream_unavailable' })
    expect(await storedOrder()).toMatchObject({
      status: 'processing',
      upstreamOrderId: null,
      submissionAttempted: true,
    })
    await expect(fulfillOrder(order.id)).resolves.toBe(false)
    expect(await storedOrder()).toMatchObject({ status: 'needs_session', upstreamOrderId })
    const beforeSession = fetcher.mock.calls.length
    await expect(
      confirmSession(null, order.id, replacementSession(email), browser),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      confirmSession(buyer, order.id, replacementSession('another@example.com'), browser),
    ).rejects.toMatchObject({ status: 400 })
    expect(fetcher).toHaveBeenCalledTimes(beforeSession)
    expect(await storedOrder()).toMatchObject({ status: 'needs_session', upstreamOrderId })
    await expect(
      confirmSession(buyer, order.id, replacementSession(email), browser),
    ).resolves.toEqual({ resumed: true })
    expect(await storedOrder()).toMatchObject({ status: 'processing', upstreamOrderId })
    await expect(
      confirmSession(buyer, order.id, replacementSession(email), browser),
    ).resolves.toEqual({ resumed: true })
    expect(sessionUpdates).toEqual([{ fieldKey: 'session', value: replacementSession(email) }])
    await expect(fulfillOrder(order.id)).resolves.toBe(true)
    const completed = await storedOrder()
    expect(completed).toMatchObject({
      status: 'completed',
      upstreamOrderId,
      completedAt: expect.any(Date),
    })
    expect(JSON.stringify(completed)).not.toContain(credential)
    expect(JSON.stringify(completed)).not.toContain(newCredential)
    expect(JSON.stringify(await db.quote.findUniqueOrThrow({ where: localQuote }))).not.toContain(
      newCredential,
    )
    const afterDelivery = fetcher.mock.calls.length
    await expect(fulfillOrder(order.id)).resolves.toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(afterDelivery)
    expect(submissions).toEqual(Array(2).fill({ body: { quoteId }, key: order.id }))
    expect(await db.wallet.findUniqueOrThrow({ where: wallet })).toMatchObject({ balance: 28_251 })
    expect(await db.walletEntry.findMany({ where: { orderId: order.id } })).toMatchObject([
      { kind: 'purchase', amount: -21_749, balanceAfter: 28_251 },
    ])
  })

  it('withholds an existing cashier URL after quote expiry but records a signed late payment exactly once', async () => {
    const origin = 'https://misebako.example'
    vi.stubEnv('MISEBAKO_ORIGIN', origin)
    const secret = crypto.randomUUID()
    await saveIntegration(
      {
        provider: 'xorpay',
        enabled: true,
        public: { appId: 'live-checkout-test' },
        secrets: { secret },
      },
      'test-operator',
    )
    const { id: revision } = await integration('xorpay')
    const email = 'late-buyer@example.com'
    const browser = 'late-payment-browser'
    const sku = 'expiring-upgrade'
    const amount = 1234
    const expiresAt = new Date(Date.now() + 120_000)
    const localQuote = await db.quote.create({
      data: {
        id: 'q_expiring',
        email,
        browserDigest: browser,
        expiresAt,
        amount,
        upstreamOrigin: origin,
        upstreamQuoteId: crypto.randomUUID(),
        product: {
          create: {
            id: sku,
            name: sku,
            subtitle: '',
            description: '',
            price: 0,
            plan: sku,
            features: [],
            upgrade: true,
          },
        },
      },
    })
    const order = await db.order.create({
      data: {
        id: 'o_expiring',
        quoteId: localQuote.id,
        productId: sku,
        productName: sku,
        email,
        contactEmail: email,
        guestBrowserDigest: browser,
        listAmount: amount,
        amount,
        externalAmount: amount,
        status: 'unpaid',
        channel: 'alipay',
        provider: 'xorpay',
        integrationId: revision,
        rateBps: 0,
        settlementDays: 0,
        firstOrderOnly: false,
      },
    })
    const paymentUrl = 'https://cashier.example/test-payment'
    const transactionId = 'gateway-expiring-checkout'
    const fetcher = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toBe('https://xorpay.com/api/pay/live-checkout-test')
      return Response.json({ status: 'ok', aoid: transactionId, info: { qr: paymentUrl } })
    })
    vi.stubGlobal('fetch', fetcher)
    const getPayment = () => paymentInfo(null, order.id, '127.0.0.1', browser)
    await expect(getPayment()).resolves.toEqual({ paymentUrl })
    expect(await buyerOrder(null, browser, order.id)).toMatchObject({
      paymentAttempted: true,
      paymentExpiresAt: expiresAt.toISOString(),
    })
    const expiredAt = new Date(Date.now() - 60_000)
    await db.quote.update({ where: { id: localQuote.id }, data: { expiresAt: expiredAt } })
    const expired = await buyerOrder(null, browser, order.id)
    expect(expired).toMatchObject({
      status: 'unpaid',
      paymentAttempted: true,
      paymentExpiresAt: expiredAt.toISOString(),
    })
    expect(expired).not.toHaveProperty('paymentUrl')
    await expect(getPayment()).rejects.toMatchObject({ status: 409 })
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      paymentUrl,
      paymentId: transactionId,
      status: 'unpaid',
    })
    expect(fetcher).toHaveBeenCalledOnce()

    const fields = {
      aoid: transactionId,
      order_id: order.id,
      pay_price: '12.34',
      pay_time: String(Math.floor(Date.now() / 1000)),
    }
    const callback = (sign: string) =>
      notifyPayment(
        new NextRequest(`https://shop.example/api/payments/notify/xorpay/${revision}`, {
          method: 'POST',
          body: new URLSearchParams({ ...fields, sign }),
        }),
        { params: Promise.resolve({ provider: 'xorpay', revision }) },
      )
    expect((await callback('invalid-signature')).status).toBe(400)
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0)
    const signature = xorpaySignature(
      [fields.aoid, fields.order_id, fields.pay_price, fields.pay_time],
      secret,
    )
    for (const response of await Promise.all([callback(signature), callback(signature)])) {
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('ok')
    }
    await expect(getPayment()).resolves.toEqual({ paid: true })
    expect(await buyerOrder(null, browser, order.id)).toMatchObject({
      id: order.id,
      status: 'processing',
      amount,
      paymentExpiresAt: undefined,
    })
    expect(await db.paymentEvent.findMany({ where: { orderId: order.id } })).toMatchObject([
      { provider: 'xorpay', transactionId, orderId: order.id },
    ])
    expect(await db.job.count({ where: { orderId: order.id, done: false } })).toBe(1)
    expect(fetcher).toHaveBeenCalledOnce()
  })
})
