import Link from 'next/link'
import { CatalogUnavailable, storefrontCatalog } from '../_storefront-catalog'
import { pageMetadata } from '../../seo'
import { Support } from '../../components/Support'
import { PlanPrice } from '../../components/PlanPrice'

export const dynamic = 'force-dynamic'
export const generateMetadata = () =>
  pageMetadata(
    'ChatGPT 套餐对比｜账号直充与订阅升级',
    '比较在售商品的服务内容与报价方式，选择适合自己账号的套餐。',
    '/compare',
  )

export default async function Compare() {
  const catalog = await storefrontCatalog()
  return (
    <main className="container prose-page comparison-page">
      <div className="eyebrow">套餐与价格</div>
      <h1>ChatGPT 套餐对比</h1>
      <p className="lead">先看服务内容，再确认账号条件与本次价格。</p>
      {catalog === null ? (
        <CatalogUnavailable retryHref="/compare" />
      ) : catalog.length ? (
        <>
          <p className="comparison-scroll-hint tiny muted">
            左右滑动可查看完整服务内容与本次价格。
          </p>
          <div className="comparison-scroll" role="region" aria-label="在售商品对比" tabIndex={0}>
            <table className="comparison-table">
              <caption>在售商品</caption>
              <thead>
                <tr>
                  <th scope="col">套餐</th>
                  <th scope="col">服务内容</th>
                  <th scope="col">本次价格</th>
                </tr>
              </thead>
              <tbody>
                {catalog.map((product) => (
                  <tr key={product.id}>
                    <th scope="row">
                      <Link href={`/plans/${encodeURIComponent(product.id)}`}>{product.name}</Link>
                    </th>
                    <td>
                      <p>{product.description || product.subtitle}</p>
                      {product.features.length > 0 && (
                        <ul>
                          {product.features.map((feature) => (
                            <li key={feature}>{feature}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td className="comparison-price">
                      <PlanPrice product={product} variant="table" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p>
          暂时没有上架的商品，请稍后再来，或先<Link href="/guide">查看购买指南</Link>。
        </p>
      )}
      <h2>已有订阅，应该选哪个？</h2>
      <p>
        要更换订阅档位，请先查看<Link href="/upgrade">可选升级目标</Link>。升级按账号报价，
        不能用两个套餐的标价相减。账号不符合条件时，请勿改为购买普通充值以代替升级。
      </p>
      <h2>会自动续费吗？</h2>
      <p>
        本站按订单一次性收款，不自动续扣。实际服务期限以商品说明为准。请在账号内另行确认自身的续费设置。
      </p>
      <Link href="/guide" className="text-link">
        查看购买指南 →
      </Link>
      <Support />
    </main>
  )
}
