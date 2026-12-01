import Link from 'next/link'
import { products } from '../server/services'

export async function storefrontCatalog() {
  return products().catch(() => null)
}

export function CatalogUnavailable({ retryHref }: { retryHref: '/' | '/upgrade' | '/compare' }) {
  return (
    <div className="support-note" role="status">
      <strong>商品目录暂时无法加载</strong>
      <p>
        现在无法确认在售商品和价格，请稍后重新加载。如果已经下单，请在原订单查看进度，不要重复购买。
      </p>
      <div className="catalog-links">
        <a href={retryHref}>重新加载商品目录</a>
        <Link href="/account">查看已有订单</Link>
      </div>
    </div>
  )
}
