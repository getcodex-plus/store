'use client'
import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Card,
  Form,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd'
import { ReloadOutlined } from '@ant-design/icons'
import { money } from '../lib'
import {
  formatMarkupRuleSummary,
  hasConfiguredMarkup,
  priceOffer,
  resolveSkuPricing,
  roundingOptions,
} from '../pricing'
import type {
  AdminData,
  MarkupRule,
  PricingPolicy,
  Product,
  RoundingStep,
  SkuPricingOverride,
} from '../types'

interface GlobalPricingFormValues {
  fxMode: 'auto' | 'manual'
  fxRate: number
  markupPercent: number
  serviceFeeYuan: number
  minimumProfitYuan: number
  minimumYuan: number
  roundingStep: RoundingStep
}

interface SkuPricingFormValues {
  mode: 'default' | 'markup' | 'fixed'
  markupPercent: number
  serviceFeeYuan: number
  minimumProfitYuan: number
  minimumYuan: number
  roundingStep: RoundingStep
  fixedPriceYuan: number
  protectCost: boolean
  fixedMinProfitYuan: number
}

function ruleToForm(rule: MarkupRule) {
  return {
    markupPercent: rule.markupBps / 100,
    serviceFeeYuan: rule.serviceFee / 100,
    minimumProfitYuan: rule.minimumProfit / 100,
    minimumYuan: rule.minimum / 100,
    roundingStep: rule.roundingStep,
  }
}

function formToRule(values: {
  markupPercent?: number
  serviceFeeYuan?: number
  minimumProfitYuan?: number
  minimumYuan?: number
  roundingStep?: RoundingStep
}): MarkupRule {
  return {
    markupBps: Math.max(0, Math.round((values.markupPercent ?? 0) * 100)),
    serviceFee: Math.max(0, Math.round((values.serviceFeeYuan ?? 0) * 100)),
    minimumProfit: Math.max(0, Math.round((values.minimumProfitYuan ?? 0) * 100)),
    minimum: Math.max(1, Math.round((values.minimumYuan ?? 0.01) * 100)),
    roundingStep: values.roundingStep ?? 1,
  }
}

function liveRateE8(exchangeRate?: AdminData['exchangeRate']): number | undefined {
  if (!exchangeRate?.available || !exchangeRate.rate || exchangeRate.rate <= 0) return undefined
  return Math.round(exchangeRate.rate * 100_000_000)
}

function formatMargin(profitCny: number, retailCny: number) {
  if (retailCny <= 0) return '0.0%'
  return `${((profitCny / retailCny) * 100).toFixed(1)}%`
}

export function PricingManager({
  mode,
  products,
  catalogUnavailable,
  policy,
  exchangeRate,
  canReadPricing,
  canWritePricing,
  busy,
  onSavePricing,
  onRefreshFx,
}: {
  mode: 'demo' | 'live'
  products: Product[]
  catalogUnavailable?: boolean
  policy: PricingPolicy
  exchangeRate?: AdminData['exchangeRate']
  canReadPricing: boolean
  canWritePricing: boolean
  busy: boolean
  onSavePricing: (next: PricingPolicy, done?: () => void) => Promise<void>
  onRefreshFx?: () => Promise<void>
}) {
  const [globalForm] = Form.useForm<GlobalPricingFormValues>()
  const [skuForm] = Form.useForm<SkuPricingFormValues>()
  const globalDirty = useRef(false)
  const [editingProduct, setEditingProduct] = useState<Product | null>(null)

  const watchedGlobal = Form.useWatch([], globalForm)
  const watchedSku = Form.useWatch([], skuForm)

  useEffect(() => {
    if (!canReadPricing || globalDirty.current) return
    globalForm.setFieldsValue({
      fxMode: policy.fxMode,
      fxRate: policy.fxRateBps / 10_000,
      ...ruleToForm(policy.defaultRule),
    })
  }, [canReadPricing, policy, globalForm])

  const autoRateE8 = liveRateE8(exchangeRate)
  const previewRateE8 =
    (watchedGlobal?.fxMode ?? policy.fxMode) === 'manual'
      ? Math.max(1, Math.round((watchedGlobal?.fxRate ?? policy.fxRateBps / 10_000) * 10_000)) *
        10_000
      : autoRateE8
  const sampleFallbackRateE8 = previewRateE8 ?? 720_000_000

  let sampleGlobalPreview: ReturnType<typeof priceOffer> | null = null
  if (canReadPricing) {
    try {
      const draftPolicy: PricingPolicy = {
        fxMode: watchedGlobal?.fxMode ?? policy.fxMode,
        fxRateBps: Math.max(
          1,
          Math.round((watchedGlobal?.fxRate ?? policy.fxRateBps / 10_000) * 10_000),
        ),
        defaultRule: formToRule(watchedGlobal ?? ruleToForm(policy.defaultRule)),
        overrides: {},
      }
      sampleGlobalPreview = priceOffer({
        baseMinor: 2000,
        currency: 'USD',
        rateE8: sampleFallbackRateE8,
        policy: draftPolicy,
        product: { id: '__sample__', pricingMode: 'fixed', upgrade: false },
      })
    } catch {
      sampleGlobalPreview = null
    }
  }

  function openSkuModal(product: Product) {
    const existing = Object.hasOwn(policy.overrides, product.id)
      ? policy.overrides[product.id]
      : undefined
    const allowFixed = product.pricingMode === 'fixed' && !product.upgrade
    let suggestedFixedYuan = 100
    if (allowFixed && product.price > 0) {
      try {
        const currentPriced = priceOffer({
          baseMinor: product.price,
          currency: product.priceCurrency,
          rateE8: autoRateE8,
          policy,
          product,
        })
        suggestedFixedYuan = currentPriced.retailCny / 100
      } catch {
        suggestedFixedYuan = product.price / 100
      }
    }
    skuForm.resetFields()
    if (!existing) {
      skuForm.setFieldsValue({
        mode: 'default',
        ...ruleToForm(policy.defaultRule),
        fixedPriceYuan: suggestedFixedYuan,
        protectCost: true,
        fixedMinProfitYuan: 0,
      })
    } else if (existing.mode === 'markup') {
      skuForm.setFieldsValue({
        mode: 'markup',
        ...ruleToForm(existing),
        fixedPriceYuan: suggestedFixedYuan,
        protectCost: true,
        fixedMinProfitYuan: 0,
      })
    } else {
      skuForm.setFieldsValue({
        mode: allowFixed ? 'fixed' : 'default',
        ...ruleToForm(policy.defaultRule),
        fixedPriceYuan: existing.fixedPrice / 100,
        protectCost: existing.protectCost,
        fixedMinProfitYuan: existing.minimumProfit / 100,
      })
    }
    setEditingProduct(product)
  }

  async function saveGlobal(values: GlobalPricingFormValues) {
    const next: PricingPolicy = {
      fxMode: values.fxMode,
      fxRateBps:
        values.fxMode === 'manual'
          ? Math.max(1, Math.round(values.fxRate * 10_000))
          : policy.fxRateBps,
      defaultRule: formToRule(values),
      overrides: policy.overrides,
    }
    await onSavePricing(next, () => {
      globalDirty.current = false
    })
  }

  async function saveSkuOverride(values: SkuPricingFormValues) {
    if (!editingProduct) return
    const nextOverrides: Record<string, SkuPricingOverride> = { ...policy.overrides }
    if (values.mode === 'default') {
      delete nextOverrides[editingProduct.id]
    } else if (values.mode === 'markup') {
      nextOverrides[editingProduct.id] = {
        mode: 'markup',
        ...formToRule(values),
      }
    } else {
      nextOverrides[editingProduct.id] = {
        mode: 'fixed',
        fixedPrice: Math.max(1, Math.round(values.fixedPriceYuan * 100)),
        protectCost: Boolean(values.protectCost),
        minimumProfit: values.protectCost
          ? Math.max(0, Math.round((values.fixedMinProfitYuan ?? 0) * 100))
          : 0,
      }
    }
    await onSavePricing({ ...policy, overrides: nextOverrides }, () => setEditingProduct(null))
  }

  async function clearSkuOverride(productId: string) {
    const nextOverrides = { ...policy.overrides }
    delete nextOverrides[productId]
    await onSavePricing({ ...policy, overrides: nextOverrides })
  }

  const editingCanFix = Boolean(
    editingProduct && editingProduct.pricingMode === 'fixed' && !editingProduct.upgrade,
  )

  function buildDraftSkuPolicy(): PricingPolicy | null {
    if (!editingProduct) return null
    const nextOverrides: Record<string, SkuPricingOverride> = { ...policy.overrides }
    const selectedMode = watchedSku?.mode ?? 'default'
    if (selectedMode === 'default') {
      delete nextOverrides[editingProduct.id]
    } else if (selectedMode === 'markup') {
      nextOverrides[editingProduct.id] = {
        mode: 'markup',
        ...formToRule(watchedSku ?? ruleToForm(policy.defaultRule)),
      }
    } else if (editingCanFix) {
      nextOverrides[editingProduct.id] = {
        mode: 'fixed',
        fixedPrice: Math.max(1, Math.round((watchedSku?.fixedPriceYuan ?? 0.01) * 100)),
        protectCost: Boolean(watchedSku?.protectCost ?? true),
        minimumProfit: watchedSku?.protectCost
          ? Math.max(0, Math.round((watchedSku?.fixedMinProfitYuan ?? 0) * 100))
          : 0,
      }
    }
    return { ...policy, overrides: nextOverrides }
  }

  const draftSkuPolicy = buildDraftSkuPolicy()
  let modalFixedPreview: ReturnType<typeof priceOffer> | null = null
  if (editingProduct && editingCanFix && editingProduct.price > 0 && draftSkuPolicy) {
    try {
      modalFixedPreview = priceOffer({
        baseMinor: editingProduct.price,
        currency: editingProduct.priceCurrency,
        rateE8:
          policy.fxMode === 'manual' ? policy.fxRateBps * 10_000 : (autoRateE8 ?? 720_000_000),
        policy: draftSkuPolicy,
        product: editingProduct,
      })
    } catch {
      modalFixedPreview = null
    }
  }

  const modalInputSamples =
    editingProduct && !editingCanFix && draftSkuPolicy
      ? [1000, 3000, 10000].map((usdCents) => {
          try {
            const priced = priceOffer({
              baseMinor: usdCents,
              currency: 'USD',
              rateE8:
                policy.fxMode === 'manual'
                  ? policy.fxRateBps * 10_000
                  : (autoRateE8 ?? 720_000_000),
              policy: draftSkuPolicy,
              product: editingProduct,
            })
            return { usdCents, priced }
          } catch {
            return { usdCents, priced: null }
          }
        })
      : []

  const effectiveRateAvailable = policy.fxMode === 'manual' || Boolean(autoRateE8)

  return (
    <>
      {canReadPricing && !hasConfiguredMarkup(policy) && (
        <Alert
          className="mb-24"
          type="warning"
          showIcon
          title="当前默认加价为 0%，未单独调价的商品将按上游成本价出售"
          description="下游代理商请配置成本加价比例、固定服务费、最低毛利或单商品固定售价；定价需预留支付渠道手续费与邀请返现空间。"
        />
      )}

      {canReadPricing && (
        <Card
          title="全局加价策略"
          className="mb-24"
          extra={
            <Space wrap>
              <Tag color={policy.fxMode === 'manual' ? 'purple' : 'blue'}>
                {policy.fxMode === 'manual'
                  ? `手动汇率 1 USD = ${(policy.fxRateBps / 10_000).toFixed(4)} CNY`
                  : exchangeRate?.available
                    ? `自动汇率 1 USD = ${exchangeRate.rate} CNY`
                    : '自动汇率待更新'}
              </Tag>
              {!canWritePricing && <Tag>只读</Tag>}
            </Space>
          }
        >
          <p className="muted">
            上游报价为采购成本，不会直接作为买家售价。未单独配置的直充与订阅升级商品默认采用以下规则：
            <strong>
              {' '}
              max(折合成本 × (1 + 加价比例) + 固定服务费, 折合成本 + 最低毛利, 最低售价)
            </strong>
            ，并按取整步长向上取整。成本与利润规则仅对有权限的后台用户可见。
          </p>
          <Form
            form={globalForm}
            layout="vertical"
            disabled={!canWritePricing || busy}
            onValuesChange={() => {
              globalDirty.current = true
            }}
            onFinish={(values) => void saveGlobal(values)}
          >
            <div className="form-two">
              <Form.Item name="fxMode" label="美元成本汇率来源" rules={[{ required: true }]}>
                <Select
                  aria-label="美元成本汇率来源"
                  options={[
                    { value: 'auto', label: '自动汇率（后台定时刷新）' },
                    { value: 'manual', label: '手动固定换算率' },
                  ]}
                />
              </Form.Item>
              {(watchedGlobal?.fxMode ?? policy.fxMode) === 'manual' ? (
                <Form.Item
                  name="fxRate"
                  label="手动汇率（1 USD = ? CNY）"
                  rules={[{ required: true, type: 'number', min: 0.0001, max: 100 }]}
                  extra="使用固定换算率时，美元商品不依赖外部汇率刷新，可直接报价。"
                >
                  <InputNumber
                    aria-label="手动汇率"
                    min={0.0001}
                    max={100}
                    precision={4}
                    style={{ width: '100%' }}
                  />
                </Form.Item>
              ) : (
                <Form.Item label="当前自动汇率">
                  <Space wrap>
                    <span>
                      {exchangeRate?.available
                        ? `1 USD = ${exchangeRate.rate} CNY`
                        : '暂无有效汇率，美元商品暂不可报价'}
                    </span>
                    {canWritePricing && onRefreshFx && (
                      <Button
                        size="small"
                        icon={<ReloadOutlined />}
                        loading={busy}
                        onClick={() => void onRefreshFx()}
                      >
                        刷新汇率
                      </Button>
                    )}
                  </Space>
                </Form.Item>
              )}
            </div>
            <div className="form-three">
              <Form.Item
                name="markupPercent"
                label="成本加价比例（%）"
                rules={[{ required: true, type: 'number', min: 0, max: 1000 }]}
              >
                <InputNumber
                  aria-label="成本加价比例"
                  min={0}
                  max={1000}
                  precision={2}
                  style={{ width: '100%' }}
                />
              </Form.Item>
              <Form.Item
                name="serviceFeeYuan"
                label="固定服务费（元）"
                rules={[{ required: true, type: 'number', min: 0, max: 1000000 }]}
              >
                <InputNumber
                  aria-label="固定服务费"
                  min={0}
                  max={1000000}
                  precision={2}
                  style={{ width: '100%' }}
                />
              </Form.Item>
              <Form.Item
                name="minimumProfitYuan"
                label="最低毛利（元）"
                extra="保底毛利未扣除支付通道费与邀请返现；优惠码选「保留最低利润」时以此作为底线。"
                rules={[{ required: true, type: 'number', min: 0, max: 1000000 }]}
              >
                <InputNumber
                  aria-label="最低毛利"
                  min={0}
                  max={1000000}
                  precision={2}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </div>
            <div className="form-two">
              <Form.Item
                name="minimumYuan"
                label="最低售价（元）"
                rules={[{ required: true, type: 'number', min: 0.01, max: 1000000 }]}
              >
                <InputNumber
                  aria-label="最低售价"
                  min={0.01}
                  max={1000000}
                  precision={2}
                  style={{ width: '100%' }}
                />
              </Form.Item>
              <Form.Item name="roundingStep" label="人民币售价向上取整" rules={[{ required: true }]}>
                <Select aria-label="人民币售价向上取整" options={roundingOptions} />
              </Form.Item>
            </div>
            {sampleGlobalPreview && (
              <div className="pricing-preview-box mb-24">
                <span>
                  试算示例（上游 $20.00
                  {!previewRateE8 ? ' · 按示例汇率 7.20' : ''}）：
                </span>
                <span>折合成本 {money(sampleGlobalPreview.costCny)}</span>
                <span>→</span>
                <strong>前台售价 {money(sampleGlobalPreview.retailCny)}</strong>
                <span
                  className={
                    sampleGlobalPreview.profitCny > 0
                      ? 'pricing-profit-positive'
                      : 'pricing-profit-warn'
                  }
                >
                  预计毛利 +{money(sampleGlobalPreview.profitCny)}（
                  {formatMargin(sampleGlobalPreview.profitCny, sampleGlobalPreview.retailCny)}）
                </span>
              </div>
            )}
            {canWritePricing && (
              <Button type="primary" htmlType="submit" loading={busy}>
                保存全局加价策略
              </Button>
            )}
          </Form>
        </Card>
      )}

      <Card
        title={mode === 'demo' ? '本地演示目录与调价' : 'Misebako 商品目录与单品调价'}
        extra={
          <Tag>
            {canWritePricing
              ? `已单独调价 ${Object.keys(policy.overrides).length} 项`
              : '只读'}
          </Tag>
        }
      >
        {catalogUnavailable ? (
          <Alert
            type="warning"
            showIcon
            title="商品目录暂不可用"
            description="请检查 Misebako 连接和允许上架的 SKU 配置，然后刷新。本次未展示本地缓存价格。"
          />
        ) : (
          <Table<Product>
            rowKey="id"
            dataSource={products}
            scroll={{ x: canReadPricing ? 960 : 680 }}
            pagination={false}
            locale={{ emptyText: '当前没有可展示的商品' }}
            columns={[
              {
                title: '商品 / SKU',
                dataIndex: 'name',
                width: 220,
                render: (_, product) => (
                  <div>
                    <strong>{product.name}</strong>
                    <div className="tiny muted mono wrap-anywhere">{product.id}</div>
                  </div>
                ),
              },
              {
                title: '服务类型',
                dataIndex: 'upgrade',
                width: 110,
                render: (upgrade: boolean) => (upgrade ? '订阅升级' : '账号直充'),
              },
              {
                title: canReadPricing ? '上游成本' : '目录价格（原币）',
                key: 'cost',
                width: 170,
                render: (_, product) => {
                  if (product.pricingMode === 'input' || product.upgrade) {
                    return `按账号实时报价 · ${product.priceCurrency}`
                  }
                  if (product.priceStatus === 'pending' || product.price <= 0) {
                    return `暂无有效报价 · ${product.priceCurrency}`
                  }
                  const original = `${product.priceCurrency} ${(product.price / 100).toFixed(2)}`
                  if (!canReadPricing || product.priceCurrency === 'CNY') return original
                  let cnyCost: number | null = null
                  if (effectiveRateAvailable) {
                    try {
                      cnyCost = priceOffer({
                        baseMinor: product.price,
                        currency: product.priceCurrency,
                        rateE8: autoRateE8,
                        policy,
                        product,
                      }).costCny
                    } catch {
                      cnyCost = null
                    }
                  }
                  return (
                    <div>
                      <div>{original}</div>
                      {cnyCost !== null && (
                        <div className="tiny muted">折合 {money(cnyCost)}</div>
                      )}
                    </div>
                  )
                },
              },
              ...(canReadPricing
                ? [
                    {
                      title: '定价策略',
                      key: 'strategy',
                      width: 210,
                      render: (_: unknown, product: Product) => {
                        const resolved = resolveSkuPricing(policy, product)
                        if (resolved.strategy === 'override_fixed') {
                          return (
                            <div>
                              <Tag color="purple">固定售价</Tag>
                              <div className="tiny muted">
                                {money(resolved.override.fixedPrice)} ·{' '}
                                {resolved.override.protectCost
                                  ? resolved.override.minimumProfit > 0
                                    ? `保底毛利 ${money(resolved.override.minimumProfit)}`
                                    : '成本保底'
                                  : '不限成本保底'}
                              </div>
                            </div>
                          )
                        }
                        if (resolved.strategy === 'override_markup') {
                          return (
                            <div>
                              <Tag color="blue">独立加价</Tag>
                              <div className="tiny muted">
                                {formatMarkupRuleSummary(resolved.rule)}
                              </div>
                            </div>
                          )
                        }
                        return (
                          <div>
                            <Tag>全局策略</Tag>
                            <div className="tiny muted">
                              {formatMarkupRuleSummary(resolved.rule)}
                            </div>
                          </div>
                        )
                      },
                    },
                    {
                      title: '预计前台售价与毛利',
                      key: 'retail',
                      width: 210,
                      render: (_: unknown, product: Product) => {
                        if (product.pricingMode === 'input' || product.upgrade) {
                          return (
                            <div>
                              <span>按账号报价后加价</span>
                              <div className="tiny muted">实时核算成本与毛利</div>
                            </div>
                          )
                        }
                        if (product.priceStatus === 'pending' || product.price <= 0) {
                          return <span className="muted">暂不可报价</span>
                        }
                        if (product.priceCurrency === 'USD' && !effectiveRateAvailable) {
                          return <span className="muted">等待有效汇率</span>
                        }
                        try {
                          const priced = priceOffer({
                            baseMinor: product.price,
                            currency: product.priceCurrency,
                            rateE8: autoRateE8,
                            policy,
                            product,
                          })
                          return (
                            <div>
                              <strong>{money(priced.retailCny)}</strong>
                              <div
                                className={`tiny ${
                                  priced.profitCny > 0
                                    ? 'pricing-profit-positive'
                                    : priced.profitCny === 0
                                      ? 'pricing-profit-warn'
                                      : 'pricing-profit-loss'
                                }`}
                              >
                                {priced.profitCny > 0
                                  ? `毛利 +${money(priced.profitCny)}（${formatMargin(priced.profitCny, priced.retailCny)}）`
                                  : priced.profitCny === 0
                                    ? '毛利 ¥0.00（平价）'
                                    : `亏损 -${money(Math.abs(priced.profitCny))}`}
                              </div>
                              {priced.costProtected && (
                                <Tag color="warning" style={{ marginTop: 4 }}>
                                  已触发成本保底
                                </Tag>
                              )}
                            </div>
                          )
                        } catch {
                          return <span className="muted">超出可交易范围</span>
                        }
                      },
                    },
                  ]
                : []),
              {
                title: '状态',
                key: 'availability',
                width: 100,
                render: (_, product) =>
                  !product.enabled ? (
                    <Tag>已下架</Tag>
                  ) : product.priceStatus === 'pending' ? (
                    <Tag color="warning">暂不可售</Tag>
                  ) : (
                    <Tag color="success">已上架</Tag>
                  ),
              },
              ...(canWritePricing
                ? [
                    {
                      title: '操作',
                      key: 'action',
                      width: 160,
                      render: (_: unknown, product: Product) => {
                        const hasOverride = Object.hasOwn(policy.overrides, product.id)
                        return (
                          <Space wrap size={0}>
                            <Button
                              type="link"
                              disabled={busy}
                              onClick={() => openSkuModal(product)}
                            >
                              调整价格
                            </Button>
                            {hasOverride && (
                              <Popconfirm
                                title="清除单品调价，恢复使用全局加价策略？"
                                onConfirm={() => void clearSkuOverride(product.id)}
                              >
                                <Button type="link" disabled={busy}>
                                  恢复全局
                                </Button>
                              </Popconfirm>
                            )}
                          </Space>
                        )
                      },
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Card>

      <Modal
        forceRender
        title={editingProduct ? `调整商品价格 · ${editingProduct.name}` : '调整商品价格'}
        open={Boolean(editingProduct)}
        onCancel={() => {
          if (!busy) setEditingProduct(null)
        }}
        footer={null}
        width={620}
      >
        <Form
          form={skuForm}
          layout="vertical"
          disabled={busy}
          onFinish={(values) => void saveSkuOverride(values)}
        >
          {editingProduct && (
            <>
              <p className="tiny muted">
                SKU：<span className="mono">{editingProduct.id}</span> ·{' '}
                {editingProduct.upgrade ? '订阅升级' : '账号直充'}
                {editingCanFix && editingProduct.price > 0
                  ? ` · 当前上游成本 ${editingProduct.priceCurrency} ${(editingProduct.price / 100).toFixed(2)}`
                  : ' · 按账号实时报价'}
              </p>
              <Form.Item name="mode" label="定价方式" rules={[{ required: true }]}>
                <Select
                  aria-label="单品定价方式"
                  options={[
                    { value: 'default', label: '跟随全局加价策略' },
                    { value: 'markup', label: '独立加价策略（按上游成本加价）' },
                    {
                      value: 'fixed',
                      label: editingCanFix
                        ? '固定人民币售价'
                        : '固定人民币售价（仅固定价直充商品可用）',
                      disabled: !editingCanFix,
                    },
                  ]}
                />
              </Form.Item>

              {watchedSku?.mode === 'markup' && (
                <>
                  <div className="form-three">
                    <Form.Item
                      name="markupPercent"
                      label="成本加价比例（%）"
                      rules={[{ required: true, type: 'number', min: 0, max: 1000 }]}
                    >
                      <InputNumber min={0} max={1000} precision={2} style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item
                      name="serviceFeeYuan"
                      label="固定服务费（元）"
                      rules={[{ required: true, type: 'number', min: 0, max: 1000000 }]}
                    >
                      <InputNumber min={0} max={1000000} precision={2} style={{ width: '100%' }} />
                    </Form.Item>
                    <Form.Item
                      name="minimumProfitYuan"
                      label="最低毛利（元）"
                      rules={[{ required: true, type: 'number', min: 0, max: 1000000 }]}
                    >
                      <InputNumber min={0} max={1000000} precision={2} style={{ width: '100%' }} />
                    </Form.Item>
                  </div>
                  <div className="form-two">
                    <Form.Item
                      name="minimumYuan"
                      label="最低售价（元）"
                      rules={[{ required: true, type: 'number', min: 0.01, max: 1000000 }]}
                    >
                      <InputNumber
                        min={0.01}
                        max={1000000}
                        precision={2}
                        style={{ width: '100%' }}
                      />
                    </Form.Item>
                    <Form.Item
                      name="roundingStep"
                      label="售价向上取整"
                      rules={[{ required: true }]}
                    >
                      <Select options={roundingOptions} />
                    </Form.Item>
                  </div>
                </>
              )}

              {watchedSku?.mode === 'fixed' && editingCanFix && (
                <>
                  <Form.Item
                    name="fixedPriceYuan"
                    label="固定人民币售价（元）"
                    rules={[{ required: true, type: 'number', min: 0.01, max: 1000000 }]}
                  >
                    <InputNumber
                      aria-label="固定人民币售价"
                      min={0.01}
                      max={1000000}
                      precision={2}
                      style={{ width: '100%' }}
                    />
                  </Form.Item>
                  <div className="form-two">
                    <Form.Item
                      name="protectCost"
                      label="成本保底保护"
                      valuePropName="checked"
                      extra="开启后，若上游涨价或汇率波动导致成本高于固定售价，将自动上浮保护。"
                    >
                      <Switch />
                    </Form.Item>
                    {watchedSku?.protectCost && (
                      <Form.Item
                        name="fixedMinProfitYuan"
                        label="保底最低毛利（元）"
                        extra="成本 + 最低毛利高于固定售价时触发上浮。"
                        rules={[{ required: true, type: 'number', min: 0, max: 1000000 }]}
                      >
                        <InputNumber min={0} max={1000000} precision={2} style={{ width: '100%' }} />
                      </Form.Item>
                    )}
                  </div>
                </>
              )}

              {modalFixedPreview && (
                <div className="pricing-preview-box mb-24">
                  <span>
                    实时试算
                    {editingProduct.priceCurrency === 'USD' && !effectiveRateAvailable
                      ? '（按示例汇率 7.20）'
                      : ''}
                    ：
                  </span>
                  <span>成本 {money(modalFixedPreview.costCny)}</span>
                  <span>→</span>
                  <strong>售价 {money(modalFixedPreview.retailCny)}</strong>
                  <span
                    className={
                      modalFixedPreview.profitCny > 0
                        ? 'pricing-profit-positive'
                        : modalFixedPreview.profitCny === 0
                          ? 'pricing-profit-warn'
                          : 'pricing-profit-loss'
                    }
                  >
                    {modalFixedPreview.profitCny >= 0
                      ? `毛利 +${money(modalFixedPreview.profitCny)}（${formatMargin(modalFixedPreview.profitCny, modalFixedPreview.retailCny)}）`
                      : `亏损 -${money(Math.abs(modalFixedPreview.profitCny))}`}
                  </span>
                  {modalFixedPreview.costProtected && <Tag color="warning">已触发成本保底</Tag>}
                </div>
              )}

              {modalInputSamples.length > 0 && (
                <div className="pricing-sample-list mb-24">
                  <div className="tiny muted">
                    动态报价试算示例
                    {!effectiveRateAvailable ? '（当前无自动汇率，按示例汇率 7.20 计算）' : ''}：
                  </div>
                  {modalInputSamples.map(({ usdCents, priced }) =>
                    priced ? (
                      <div key={usdCents} className="pricing-sample-row">
                        <span>上游 ${(usdCents / 100).toFixed(2)}</span>
                        <span>成本 {money(priced.costCny)}</span>
                        <strong>售价 {money(priced.retailCny)}</strong>
                        <span
                          className={
                            priced.profitCny > 0
                              ? 'pricing-profit-positive'
                              : 'pricing-profit-warn'
                          }
                        >
                          毛利 +{money(priced.profitCny)}（
                          {formatMargin(priced.profitCny, priced.retailCny)}）
                        </span>
                      </div>
                    ) : null,
                  )}
                </div>
              )}

              <Button type="primary" htmlType="submit" loading={busy} block>
                保存单品价格设置
              </Button>
            </>
          )}
        </Form>
      </Modal>
    </>
  )
}
