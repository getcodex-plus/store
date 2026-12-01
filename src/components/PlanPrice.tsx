'use client'
import type { Product } from '../types'
import { money } from '../lib'
import { productCouponPreview } from '../coupons'
import { useSite } from './Providers'

export function PlanPrice({
  product,
  variant = 'card',
}: {
  product: Product
  variant?: 'card' | 'hero' | 'table' | 'detail'
}) {
  const { coupon } = useSite()
  const label =
    product.priceStatus === 'pending'
      ? '暂不可购买'
      : product.pricingMode === 'input' || product.upgrade
        ? '按账号报价'
        : null
  const preview = label ? null : productCouponPreview(product, coupon)
  const discounted = preview?.eligible && preview.discountAmount > 0
  const content = (
    <>
      <strong className={label ? 'quote-price-label' : undefined}>
        {label || money(discounted ? preview.finalAmount : product.price)}
      </strong>
      {discounted && (
        <>
          <del className={`price-original ${variant === 'hero' ? 'inverse' : ''}`}>
            {money(preview.listAmount)}
          </del>
          <span className={`coupon-diff-badge ${variant === 'hero' ? 'inverse' : ''}`}>
            已省 {money(preview.discountAmount)}
          </span>
        </>
      )}
      {!discounted && preview?.reason?.startsWith('满 ') && (
        <span className="coupon-threshold-hint">{preview.reason}</span>
      )}
    </>
  )
  if (variant === 'card')
    return (
      <div className="plan-price-block" aria-live="polite" aria-atomic="true">
        <span className="plan-price-caption">{discounted ? '券后价格' : '本次价格'}</span>
        <div className="price">{content}</div>
      </div>
    )
  return (
    <div
      className={
        { detail: 'detail-price', table: 'comparison-price-stack', hero: 'entry-price' }[variant]
      }
      aria-live="polite"
      aria-atomic="true"
    >
      {content}
    </div>
  )
}
