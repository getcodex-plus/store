import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import Home from './app/page'
import Upgrade from './app/upgrade/page'
import Compare from './app/compare/page'
import Plan, { generateMetadata } from './app/plans/[id]/page'
import { products } from './server/services'

vi.mock('./server/services', () => ({ products: vi.fn() }))
vi.mock('./server/site-settings', () => ({ siteBrand: async () => ({ name: 'Test' }) }))
vi.mock('./components/JsonLd', () => ({ JsonLd: () => null }))
vi.mock('./components/Support', () => ({ Support: () => null }))

it.each([
  ['/', Home, '暂时没有上架的商品'],
  ['/upgrade', Upgrade, '目前没有上架的升级服务'],
  ['/compare', Compare, '暂时没有上架的商品'],
] as const)(
  'renders a recoverable catalog outage, distinct from an empty catalog, on %s',
  async (path, render, emptyText) => {
    vi.mocked(products).mockRejectedValueOnce(new Error('catalog unavailable'))
    const unavailable = renderToStaticMarkup(await render())
    expect(unavailable).toContain('商品目录暂时无法加载')
    expect(unavailable).toContain(`href="${path}">重新加载商品目录`)
    expect(unavailable).toContain('href="/account"')
    expect(unavailable).not.toContain(emptyText)
    expect(unavailable).not.toContain('充值套餐准备中')
    expect(unavailable).not.toContain('href="/checkout?product=')
    expect(unavailable).not.toContain('¥')
    vi.mocked(products).mockResolvedValueOnce([])
    const empty = renderToStaticMarkup(await render())
    expect(empty).toContain(emptyText)
    expect(empty).not.toContain('商品目录暂时无法加载')
  },
)

it('propagates outages from product details and metadata instead of declaring the SKU missing', async () => {
  const params = Promise.resolve({ id: 'existing-offer' })
  const failure = new Error('catalog unavailable')
  vi.mocked(products).mockRejectedValue(failure)
  await expect(generateMetadata({ params })).rejects.toBe(failure)
  await expect(Plan({ params })).rejects.toBe(failure)
  vi.mocked(products).mockResolvedValue([])
  await expect(generateMetadata({ params })).rejects.toMatchObject({
    digest: 'NEXT_HTTP_ERROR_FALLBACK;404',
  })
})
