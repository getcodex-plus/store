import { expect, test } from '@playwright/test'
import { googleAnalyticsId } from '../src/google-analytics'

test.beforeEach(async ({ page }) => {
  await page.route('https://www.googletagmanager.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  )
})

test('CSP permits the application and blocks untrusted inline code and external requests', async ({
  page,
  request,
}) => {
  // Inject before HTML parsing. DevTools Runtime.evaluate can bypass inline
  // script checks and is not a faithful simulation of reflected HTML injection.
  await page.route('**/checkout?product=plus', async (route) => {
    const response = await route.fetch()
    const html = (await response.text()).replace(
      '</head>',
      '<script>window.__cspProbe = true</script></head>',
    )
    await route.fulfill({ response, body: html })
  })
  const response = await page.goto('/checkout?product=plus')
  expect(response?.headers()['content-security-policy']).toContain("'strict-dynamic'")
  await expect(page.getByLabel('账号会话信息', { exact: true })).toBeVisible()
  await expect(
    page.locator('script[src*="googletagmanager"],script[src*="google-analytics"]'),
  ).toHaveCount(googleAnalyticsId(process.env.NEXT_PUBLIC_GA_ID) ? 1 : 0)
  const result = await page.evaluate(async () => {
    let externalBlocked = false
    try {
      await fetch('https://example.invalid/credential-probe', {
        method: 'POST',
        body: 'synthetic-only',
      })
    } catch {
      externalBlocked = true
    }
    return {
      executed: (window as Window & { __cspProbe?: boolean }).__cspProbe === true,
      externalBlocked,
    }
  })
  expect(result).toEqual({ executed: false, externalBlocked: true })
  const forbidden = await request.get('/api/admin')
  expect(forbidden.status()).toBe(401)
  expect(forbidden.headers()['cache-control']).toContain('no-store')
  expect(forbidden.headers()['referrer-policy']).toBe('no-referrer')
})
