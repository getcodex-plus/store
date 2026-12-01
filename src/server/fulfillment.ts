import { z } from 'zod'
import { demo } from './config'
import { db, transaction, upstreamTransaction } from './db'
import { completeOrderInTransaction, lockOrderForCompletion } from './services'
import {
  assertMisebakoReceipt,
  getMisebakoOrder,
  MisebakoError,
  misebakoOrigin,
  placeMisebakoOrder,
} from './integrations/misebako'

const upstreamPrice = z.object({
  upstreamTotalMinor: z.string().regex(/^(0|[1-9]\d{0,18})$/),
  upstreamCurrency: z.enum(['USD', 'CNY']),
})
const demoPrice = z.object({ mode: z.literal('demo') })

export async function fulfillOrder(orderId: string): Promise<boolean> {
  if (!demo) {
    await db.order.updateMany({
      where: {
        id: orderId,
        kind: 'purchase',
        status: 'processing',
        upstreamOrderId: null,
        submissionAttempted: false,
        quote: { upstreamQuoteId: { not: null }, upstreamOrigin: { not: null } },
      },
      data: { submissionAttempted: true },
    })
  }
  return transaction(async (client) => {
    const order = await lockOrderForCompletion(client, orderId)
    if (!order || order.kind !== 'purchase') return true
    if (order.status === 'unpaid') return false
    if (order.status !== 'processing' && order.status !== 'needs_session') return true
    const quote = order.quoteId && (await client.quote.findUnique({ where: { id: order.quoteId } }))
    if (!quote || order.productId !== quote.productId) throw new MisebakoError('invalid_response')
    if (demo) {
      if (
        quote.upstreamOrigin ||
        quote.upstreamQuoteId ||
        order.upstreamOrderId ||
        !demoPrice.safeParse(quote.pricingSnapshot).success
      )
        throw new MisebakoError('invalid_response')
      await completeOrderInTransaction(client, order)
      return true
    }
    if (!quote.upstreamOrigin || quote.upstreamOrigin !== misebakoOrigin())
      throw new MisebakoError('store_changed')
    const price = upstreamPrice.safeParse(quote.pricingSnapshot)
    if (!quote.upstreamQuoteId || !price.success) throw new MisebakoError('invalid_response')
    if (!order.upstreamOrderId && (!order.submissionAttempted || order.status !== 'processing'))
      return false
    let receipt
    try {
      receipt = order.upstreamOrderId
        ? await getMisebakoOrder(order.upstreamOrderId)
        : await placeMisebakoOrder(quote.upstreamQuoteId, order.id)
    } catch (error) {
      if (
        order.upstreamOrderId ||
        !(error instanceof MisebakoError) ||
        error.code !== 'quote_expired'
      )
        throw error
      await client.order.update({
        where: { id: order.id },
        data: {
          status: 'failed',
          fulfillmentStatus: 'quote_expired',
          failureReason: 'quote_expired',
        },
      })
      return true
    }
    assertMisebakoReceipt(receipt, {
      orderId: order.upstreamOrderId,
      quoteId: quote.upstreamQuoteId,
      skuId: quote.productId,
      total: price.data.upstreamTotalMinor,
      currency: price.data.upstreamCurrency,
    })
    if (
      receipt.needsInput &&
      (receipt.needsInput.fieldKey !== 'session' ||
        !['PENDING', 'WAITING'].includes(receipt.status))
    )
      throw new MisebakoError('invalid_response')
    const stopped = receipt.status === 'RELEASED' || receipt.status === 'REFUNDED'
    const optionalSessionUpdate =
      !stopped &&
      !receipt.needsInput &&
      ['PENDING', 'WAITING'].includes(receipt.status) &&
      receipt.inputUpdate?.fieldKey === 'session'
    const status = stopped ? 'failed' : receipt.needsInput ? 'needs_session' : 'processing'
    const fulfillmentStatus = optionalSessionUpdate ? 'input_update' : receipt.status.toLowerCase()
    const updated = await client.order.update({
      where: { id: order.id },
      data: {
        upstreamOrderId: receipt.id,
        fulfillmentStatus,
        status,
        ...(stopped && {
          failureReason: receipt.reason
            ? `upstream_${receipt.reason.toLowerCase()}`
            : `upstream_${receipt.status.toLowerCase()}`,
        }),
      },
    })
    if (receipt.status === 'DELIVERED') {
      await completeOrderInTransaction(client, updated)
      return true
    }
    return stopped
  }, upstreamTransaction)
}
