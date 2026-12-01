import Link from 'next/link'
import type { Product } from '../types'
import { PlanPrice } from './PlanPrice'

export function PlanCard({ product }: { product: Product }) {
  const productId = encodeURIComponent(product.id)
  return (
    <article className={`plan-card ${product.featured ? 'featured' : ''}`}>
      <div className="plan-card-top">
        <span className="plan-symbol" aria-hidden="true">
          {product.featured ? '✳' : '✦'}
        </span>
        {product.upgrade ? (
          <span className="recommend">订阅升级</span>
        ) : (
          product.featured && <span className="recommend">推荐套餐</span>
        )}
      </div>
      <h3>{product.name}</h3>
      <p className="plan-subtitle">
        {product.features.length ? product.subtitle : product.description || product.subtitle}
      </p>
      <PlanPrice product={product} variant="card" />
      <Link
        className={product.featured ? 'primary-link plan-button' : 'secondary-link plan-button'}
        href={
          product.priceStatus === 'pending'
            ? `/plans/${productId}`
            : `/checkout?product=${productId}`
        }
      >
        {product.priceStatus === 'pending'
          ? '查看商品状态'
          : product.upgrade
            ? '查看升级报价'
            : '选择此套餐'}{' '}
        <span aria-hidden="true">→</span>
      </Link>
      {product.features.length > 0 && (
        <ul>
          {product.features.map((feature) => (
            <li key={feature}>
              <span>✓</span>
              {feature}
            </li>
          ))}
        </ul>
      )}
      <Link
        href={`/plans/${productId}`}
        className="plan-detail"
        aria-label={`了解套餐详情：${product.name}`}
      >
        了解套餐详情 ↗
      </Link>
    </article>
  )
}
