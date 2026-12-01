'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { App, Button, Dropdown, Modal, Form, Input, Alert, Space, Tabs, Divider } from 'antd'
import {
  ArrowRightOutlined,
  LogoutOutlined,
  WalletOutlined,
  SafetyCertificateOutlined,
  KeyOutlined,
} from '@ant-design/icons'
import { authClient, authResult } from '../auth-client'
import { signInOpaque } from '../opaque-client'
import { useEffect, useState } from 'react'
import { useBotCheck } from './BotCheck'
import { useBrand, useSite } from './Providers'
import { api } from '../lib'
import { BrandMark } from './BrandMark'
import { defaultBrandName } from '../branding'
import { PasswordResetForm } from './PasswordResetForm'
import { UserAvatar } from './UserAvatar'

export function Brand({ light = false }: { light?: boolean }) {
  const { name, logoUrl } = useBrand()
  const [wordmark, badge] = name === defaultBrandName ? name.split(' ') : [name]
  return (
    <Link href="/" className={`brand ${light ? 'brand-light' : ''}`} aria-label={`${name} 首页`}>
      <span className="brand-mark">
        {logoUrl ? (
          <img src={logoUrl} alt="" width={36} height={36} />
        ) : (
          <BrandMark symbolColor={light ? '#171717' : '#fff'} />
        )}
      </span>
      <span className="brand-wordmark" title={name}>
        {wordmark}
      </span>
      {badge && <span className="brand-plus">{badge}</span>}
    </Link>
  )
}
export function LoginDialog() {
  const { loginOpen, loginIntent } = useSite()
  return loginOpen ? <LoginDialogContent key={loginIntent} /> : null
}

function LoginDialogContent() {
  const brand = useBrand()
  const { data, loginOpen, loginIntent, openLogin, refresh } = useSite()
  const { message } = App.useApp()
  const [form] = Form.useForm()
  const [sent, setSent] = useState(false)
  const [demoCode, setDemoCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [mode, setMode] = useState('email')
  const [recovery, setRecovery] = useState(loginIntent === 'reset')
  const [recoveryEmail, setRecoveryEmail] = useState<string | null>(null)
  const [mfa, setMfa] = useState('')
  const [mfaCode, setMfaCode] = useState('')
  const [mfaMethods, setMfaMethods] = useState<string[]>([])
  const [mfaDemoCode, setMfaDemoCode] = useState('')
  const [mfaCountdown, setMfaCountdown] = useState(0)
  const [botVerifiedUntil, setBotVerifiedUntil] = useState(0)
  const bot = useBotCheck('login', loginOpen && !recoveryEmail && !mfa && !botVerifiedUntil)
  const botOptions = async () => ({
    headers: {
      'x-turnstile-token': botVerifiedUntil > Date.now() ? '' : (await bot.verify()) || '',
    },
  })
  function retryBot(error: unknown) {
    // A wrong OTP does not invalidate the server receipt.
    if (
      botVerifiedUntil > Date.now() &&
      error instanceof Error &&
      !error.message.includes('安全验证')
    )
      return
    setBotVerifiedUntil(0)
    bot.reset()
  }
  useEffect(() => {
    if (!botVerifiedUntil) return
    const timer = setTimeout(
      () => setBotVerifiedUntil(0),
      Math.max(0, botVerifiedUntil - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [botVerifiedUntil])
  async function sendMfaCode() {
    authResult(await authClient.twoFactor.sendOtp({}))
    setMfaCountdown(60)
    if (data?.mode === 'demo') {
      const result = await api<{ demoCode?: string }>('/demo/code', {
        email: form.getFieldValue('email'),
      })
      setMfaDemoCode(result.demoCode || '')
    } else message.success('验证码已发送至你的账号邮箱')
  }
  async function finish(result: { twoFactorRedirect?: boolean; twoFactorMethods?: string[] }) {
    setBotVerifiedUntil(0)
    if (result.twoFactorRedirect) {
      const methods = result.twoFactorMethods || ['totp']
      const preferred = methods.includes('totp') ? 'totp' : 'otp'
      setMfaMethods(methods)
      setMfa(preferred)
      setMfaCode('')
      setMfaDemoCode('')
      setMfaCountdown(0)
      if (preferred === 'otp') await sendMfaCode()
      return
    }
    await refresh()
    if (recovery) {
      const session = authResult(await authClient.getSession())
      if (!session) throw new Error('验证已失效，请重新验证身份')
      setMfa('')
      setRecoveryEmail(session.user.email)
      return
    }
    openLogin(false)
    message.success('登录成功')
    form.resetFields()
    setSent(false)
    setDemoCode('')
    setMfa('')
    setMfaCode('')
    setMfaMethods([])
    setMfaDemoCode('')
  }
  async function passkey() {
    setBusy(true)
    try {
      const result = authResult(await authClient.signIn.passkey()) as {
        twoFactorRedirect?: boolean
      }
      bot.reset(false)
      await finish(result)
    } catch {
      message.error('未完成 Passkey 验证，请重试或使用其他登录方式')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (countdown <= 0) return
    const timer = setTimeout(() => setCountdown(countdown - 1), 1000)
    return () => clearTimeout(timer)
  }, [countdown])
  useEffect(() => {
    if (mfaCountdown <= 0) return
    const timer = setTimeout(() => setMfaCountdown((value) => value - 1), 1000)
    return () => clearTimeout(timer)
  }, [mfaCountdown])
  async function send() {
    try {
      await form.validateFields(['email'])
    } catch {
      return
    }
    let submitted = false
    try {
      setBusy(true)
      const email = form.getFieldValue('email')
      const options = await botOptions()
      submitted = true
      authResult(
        await authClient.emailOtp.sendVerificationOtp(
          {
            email,
            type: 'sign-in',
          },
          options,
        ),
      )
      bot.reset(false)
      // The server receipt lasts five minutes; require a fresh challenge slightly
      // earlier on the next action, without extending the deadline on resends.
      if (!botVerifiedUntil) setBotVerifiedUntil(Date.now() + 270_000)
      setSent(true)
      setCountdown(60)
      const result =
        data?.mode === 'demo'
          ? await api<{ demoCode?: string }>('/demo/code', { email: form.getFieldValue('email') })
          : {}
      setDemoCode(result.demoCode || '')
      if (!result.demoCode) message.success('验证码已发送，请检查邮箱')
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      if (submitted) retryBot(e)
      else bot.reset()
      message.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function submit(values: { email: string; code: string; password: string }) {
    setBusy(true)
    try {
      let referral
      try {
        const stored = JSON.parse(localStorage.getItem('getgpt_referral') || 'null')
        if (stored?.expires > Date.now()) referral = stored.code
      } catch {}
      const fetchOptions = {
        headers: {
          ...(await botOptions()).headers,
          ...(referral ? { 'x-getgpt-referral': referral } : {}),
          ...(recovery ? { 'x-getgpt-recovery': '1' } : {}),
        },
      }
      const result =
        mode === 'password'
          ? await signInOpaque(values.email, values.password, fetchOptions.headers)
          : authResult(
              await authClient.signIn.emailOtp(
                { email: values.email, otp: values.code },
                fetchOptions,
              ),
            )
      bot.reset(false)
      await finish(result as { twoFactorRedirect?: boolean; twoFactorMethods?: string[] })
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      retryBot(e)
      message.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={recovery ? '重置登录密码' : `欢迎来到 ${brand.name}`}
      open={loginOpen}
      onCancel={() => {
        openLogin(false)
        void refresh()
      }}
      footer={null}
      width={420}
      destroyOnHidden
    >
      {recoveryEmail ? (
        <PasswordResetForm
          email={recoveryEmail}
          onVerifyAgain={() => {
            setRecoveryEmail(null)
            setSent(false)
            setDemoCode('')
            setMfaCode('')
            form.resetFields(['code', 'password'])
          }}
          onComplete={async () => {
            await refresh()
            openLogin(false)
            message.success('密码已重置，所有会话已注销，请使用新密码重新登录')
          }}
        />
      ) : mfa ? (
        <>
          <h3>完成二步验证</h3>
          {mfaMethods.includes('totp') && mfaMethods.includes('otp') && (
            <Tabs
              activeKey={mfa}
              onChange={(value) => {
                setMfa(value)
                setMfaCode('')
              }}
              items={[
                { key: 'totp', label: '身份验证器' },
                { key: 'otp', label: '邮箱验证码' },
              ]}
            />
          )}
          <p className="muted">
            {mfa === 'totp'
              ? '输入身份验证器中的 6 位动态验证码。'
              : '输入发送至账号邮箱的 6 位验证码。'}
          </p>
          <label htmlFor="mfa-code" className="security-field-label">
            {mfa === 'totp' ? '身份验证器动态码' : '邮箱二步验证码'}
          </label>
          <Input
            id="mfa-code"
            value={mfaCode}
            onChange={(e) => setMfaCode(e.target.value)}
            autoComplete="one-time-code"
            placeholder={mfa === 'totp' ? '6 位动态验证码' : '6 位邮箱验证码'}
            inputMode="numeric"
            maxLength={6}
          />
          {mfa === 'otp' && (
            <>
              <Button
                className="mt-20 otp-countdown-btn"
                disabled={mfaCountdown > 0 || busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    await sendMfaCode()
                  } catch (e) {
                    message.error((e as Error).message)
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {mfaCountdown > 0 ? `${mfaCountdown}s 后可重新发送` : '发送邮箱验证码'}
              </Button>
              {mfaDemoCode && (
                <Alert className="mt-20" type="info" title={`本地演示二步验证码：${mfaDemoCode}`} />
              )}
            </>
          )}
          <Button
            className="mt-24"
            block
            type="primary"
            loading={busy}
            disabled={!/^\d{6}$/.test(mfaCode)}
            onClick={async () => {
              setBusy(true)
              try {
                authResult(
                  mfa === 'totp'
                    ? await authClient.twoFactor.verifyTotp({ code: mfaCode })
                    : await authClient.twoFactor.verifyOtp({ code: mfaCode }),
                )
                await finish({})
              } catch (e) {
                message.error((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            完成二步验证
          </Button>
          <Button
            className="mt-24"
            block
            disabled={busy}
            onClick={() => {
              setMfa('')
              setSent(false)
              setDemoCode('')
              form.resetFields(['code'])
            }}
          >
            {recovery ? '返回身份验证' : '返回登录'}
          </Button>
        </>
      ) : (
        <>
          <p className="muted">
            {recovery
              ? '通过邮箱验证码或 Passkey 登录，完成账号所需的二步验证后，即可设置新密码。'
              : '新用户可通过邮箱验证码创建账号。'}
          </p>
          <Button block icon={<KeyOutlined />} onClick={passkey} loading={busy}>
            使用 Passkey 登录
          </Button>
          <Divider plain>或</Divider>
          {!recovery && (
            <Tabs
              className="login-method-tabs"
              activeKey={mode}
              onChange={setMode}
              items={[
                { key: 'email', label: '邮箱验证码', disabled: busy },
                { key: 'password', label: '密码登录', disabled: busy },
              ]}
            />
          )}
          <Form
            name="account-login"
            form={form}
            layout="vertical"
            onFinish={submit}
            requiredMark={false}
            disabled={busy}
            initialValues={{ email: recovery ? data?.user?.email : undefined }}
          >
            <Form.Item
              name="email"
              label="邮箱地址"
              rules={[{ required: true, type: 'email', message: '请输入有效邮箱' }]}
            >
              <Input
                placeholder="you@example.com"
                autoComplete="email"
                onChange={() => {
                  setSent(false)
                  setDemoCode('')
                }}
              />
            </Form.Item>
            {mode === 'email' ? (
              <Form.Item label="验证码">
                <Space.Compact block>
                  <Form.Item
                    name="code"
                    noStyle
                    rules={[{ required: true, len: 6, message: '请输入 6 位验证码' }]}
                  >
                    <Input
                      aria-label="登录验证码"
                      placeholder="6 位验证码"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                    />
                  </Form.Item>
                  <Button
                    className="otp-countdown-btn"
                    onClick={send}
                    loading={busy && !sent}
                    disabled={countdown > 0 || busy}
                  >
                    {countdown > 0 ? `${countdown}s` : sent ? '重新获取验证码' : '获取验证码'}
                  </Button>
                </Space.Compact>
              </Form.Item>
            ) : (
              <Form.Item name="password" label="密码" rules={[{ required: true }]}>
                <Input.Password autoComplete="current-password" />
              </Form.Item>
            )}
            {demoCode && (
              <Alert
                type="info"
                showIcon
                title={`本地演示验证码：${demoCode}`}
                description="演示环境不发送邮件，请使用测试邮箱。"
              />
            )}
            {bot.widget}
            <Button type="primary" htmlType="submit" block loading={busy} className="mt-20">
              {recovery ? '验证身份并继续' : '登录 / 注册'}
            </Button>
            <Button
              block
              type="link"
              disabled={busy}
              onClick={() => {
                setRecovery(!recovery)
                setMode('email')
                form.resetFields(['password'])
              }}
            >
              {recovery ? '返回登录' : '忘记密码？'}
            </Button>
            {data?.mode === 'demo' && (
              <p className="tiny muted">
                后台演示账号：admin@example.com，同样通过本地验证码登录。
              </p>
            )}
          </Form>
        </>
      )}
    </Modal>
  )
}
export function SiteHeader() {
  const {
    data,
    error,
    openLogin,
    refresh,
    coupon,
    couponNotice,
    clearCoupon,
    dismissCouponNotice,
  } = useSite()
  const path = usePathname()
  const { message } = App.useApp()
  const admin = path.startsWith('/admin')
  const logout = async () => {
    authResult(await authClient.signOut())
    await refresh()
    message.success('已退出登录')
  }
  return (
    <>
      {!admin && (
        <header className="site-header">
          <div className="header-inner">
            <Brand />
            <nav aria-label="主导航">
              <Link className={path === '/' ? 'active' : ''} href="/#plans">
                充值套餐
              </Link>
              <Link className={path === '/upgrade' ? 'active' : ''} href="/upgrade">
                订阅升级
              </Link>
              <Link className={path === '/guide' ? 'active' : ''} href="/guide">
                购买指南
              </Link>
              <Link className={path === '/compare' ? 'active' : ''} href="/compare">
                套餐对比
              </Link>
              <Link className={path === '/referral' ? 'active' : ''} href="/referral">
                邀请有礼{' '}
                <span className="nav-gift" aria-hidden="true">
                  ↗
                </span>
              </Link>
            </nav>
            <div className="header-actions">
              {data?.user ? (
                <>
                  <Link href="/account" className="account-shortcut">
                    我的订单
                  </Link>
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: [
                        {
                          key: 'wallet',
                          label: <Link href="/wallet">我的钱包</Link>,
                          icon: <WalletOutlined />,
                        },
                        {
                          key: 'security',
                          label: <Link href="/security">账号安全</Link>,
                          icon: <KeyOutlined />,
                        },
                        ...(data.user.permissions.includes('admin:access')
                          ? [
                              {
                                key: 'admin',
                                label: <Link href="/admin">管理后台</Link>,
                                icon: <SafetyCertificateOutlined />,
                              },
                            ]
                          : []),
                        {
                          key: 'logout',
                          label: '退出登录',
                          icon: <LogoutOutlined />,
                          onClick: logout,
                        },
                      ],
                    }}
                  >
                    <Button shape="circle" aria-label="账号菜单">
                      <UserAvatar user={data.user} size={28} />
                    </Button>
                  </Dropdown>
                </>
              ) : (
                <Button disabled={!data} type="primary" onClick={() => openLogin(true)}>
                  登录 / 注册 <ArrowRightOutlined />
                </Button>
              )}
            </div>
          </div>
        </header>
      )}
      {data?.mode === 'demo' && !admin && (
        <div className="demo-banner">
          <span className="status-dot" /> 本地演示 · 套餐价格为示例，不会真实扣款或充值
        </div>
      )}
      {coupon?.valid && !admin && (
        <div className="coupon-banner" role="status" aria-live="polite">
          <div className="coupon-banner-inner">
            <span className="status-dot accent" />
            <span>
              已启用优惠码 <code className="coupon-code-chip">{coupon.code}</code>
              {coupon.summary ? ` · ${coupon.summary}` : ''}
              {coupon.scopeLabel ? ` · ${coupon.scopeLabel}` : ''}
              {coupon.firstOrderOnly ? ' · 仅限首单' : ''}
              {coupon.requireLogin && !data?.user ? ' · 需登录使用' : ''}
            </span>
            <span className="coupon-banner-actions">
              {coupon.requireLogin && !data?.user && (
                <button type="button" className="coupon-banner-btn" onClick={() => openLogin(true)}>
                  立即登录
                </button>
              )}
              <button
                type="button"
                className="coupon-banner-btn"
                onClick={() => {
                  clearCoupon()
                  message.info('已移除当前优惠码')
                }}
              >
                移除优惠码
              </button>
            </span>
          </div>
        </div>
      )}
      {couponNotice && !admin && (
        <div className="coupon-banner invalid" role="alert">
          <div className="coupon-banner-inner">
            <span>{couponNotice}</span>
            <span className="coupon-banner-actions">
              <button type="button" className="coupon-banner-btn" onClick={dismissCouponNotice}>
                关闭
              </button>
            </span>
          </div>
        </div>
      )}
      {error && !admin && (
        <div className="container">
          <Alert
            type="error"
            title="暂时无法连接服务"
            description={error}
            action={<Button onClick={refresh}>重试</Button>}
          />
        </div>
      )}
      <LoginDialog />
    </>
  )
}
export function SiteFooter({ supportEmail }: { supportEmail: string }) {
  const brand = useBrand()
  const path = usePathname()
  const { data } = useSite()
  const email = data?.settings.supportEmail ?? supportEmail
  if (path.startsWith('/admin')) return null
  return (
    <footer className="site-footer">
      <div className="container footer-content">
        <div>
          <Brand />
          <p>让好工具，触手可及。</p>
          <span className="tiny muted">独立充值服务，与 OpenAI 无隶属关系。</span>
        </div>
        <div className="footer-links">
          <Link href="/compare">套餐对比</Link>
          <Link href="/upgrade">订阅升级</Link>
          <Link href="/guide">购买指南</Link>
          <Link href="/help/payment">到账与退款</Link>
          {email && <a href={`mailto:${email}`}>联系支持</a>}
          <Link href="/wallet">我的钱包</Link>
          <Link href="/privacy">隐私说明</Link>
          <Link href="/terms">服务说明</Link>
        </div>
        <span className="footer-copy">
          © {new Date().getFullYear()} {brand.name}
        </span>
      </div>
    </footer>
  )
}
