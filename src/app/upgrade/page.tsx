import Link from 'next/link'
import { CatalogUnavailable, storefrontCatalog } from '../_storefront-catalog'
import { pageMetadata } from '../../seo'
import { PlanCard } from '../../components/PlanCard'
import { Support } from '../../components/Support'

export const dynamic = 'force-dynamic'
export const generateMetadata = () =>
  pageMetadata(
    'ChatGPT 订阅升级｜查看目标套餐与账号报价',
    '已有 ChatGPT 订阅？选择升级目标，检查当前账号能否升级，再核对本次总额与报价有效期。',
    '/upgrade',
  )

export default async function Upgrade() {
  const offers = (await storefrontCatalog())?.filter((product) => product.upgrade)
  return (
    <main className="container prose-page">
      <div className="eyebrow">已有订阅</div>
      <h1>ChatGPT 订阅升级</h1>
      <p className="lead">选择目标套餐，用自己的账号获取升级报价。询价不会扣款。</p>
      <h2>选择升级目标</h2>
      {offers === undefined ? (
        <CatalogUnavailable retryHref="/upgrade" />
      ) : offers.length ? (
        <div className="plan-grid">
          {offers.map((product) => (
            <PlanCard key={product.id} product={product} />
          ))}
        </div>
      ) : (
        <p>
          目前没有上架的升级服务。<Link href="/#plans">查看其他商品 →</Link>
        </p>
      )}
      <h2>如何确认升级价格？</h2>
      <p>
        本次费用由当前账号与目标套餐共同决定，不是两个套餐的标价之差。提交账号信息后，会先检查是否支持升级。
        只有取得有效报价才能下单。更换账号或报价过期后，需要重新询价。
      </p>
      <h2>付款后在哪里查看进度？</h2>
      <p>
        保留原订单页；如提示更新账号信息，请在原订单提交，无需再付款。更换设备时可用联系邮箱登录查单。
      </p>
      <div className="catalog-links">
        <Link href="/guide">账号信息准备指南</Link>
        <Link href="/help/payment">付款与售后说明</Link>
      </div>
      <Support />
    </main>
  )
}
