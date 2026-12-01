# 订单与服务配置

## 接入 Misebako

1. 在 **Misebako 主站**使用 `BASE_CURRENCY=USD`。这是上游店铺的结算币种，不是本站环境变量；`misebako-aicdk` 只接受美元报价。安装并启用插件，把 `redeemModeDefault` 设为 `direct`。
2. 在 Misebako 后台同步插件供应目录。选择 `remoteId` 为 `direct:<product_id>` 的目标行，将其绑定到 Misebako 自己的 SKU，履约方式选 `DIRECT`，定价选 `COST_PLUS`（可零加成）；同步供应条款和账号表单后发布。**升级行**须在插件目录 `supplier_catalog` 中标记为 `extra.business = "upgrade"`，且发布后的买家目录 `/api/v1/catalog` 显示 `pricingMode: "INPUT"`。固定价不能按买家当前订阅算补差。
3. 为本站创建独立的 Misebako 买家账户，备好美元可用余额并核对消费限额。使用该账户的原生 Bearer 密钥，只授予 `quote:create`（请求及读取报价）、`orders:create`（下单及为原单更新账号信息）、`orders:read`（查询履约状态）。公开目录无需携带密钥。不要使用管理员、插件或 reseller-edge 密钥。
4. 在**本站**的 Web 与 Worker 配置相同的服务端环境变量：

   | 变量 | 值 |
   | --- | --- |
   | `MISEBAKO_ORIGIN` | 受信任的 Misebako HTTPS 源地址，不含 `/api` 路径 |
   | `MISEBAKO_API_KEY` | 上述买家账户的原生 Bearer 凭证 |
   | `MISEBAKO_DIRECT_SKUS` | 允许销售的 **Misebako 本地 SKU ID**，即买家目录 `items[].id`，以逗号分隔。不要填插件远端商品编号或 `direct:<product_id>` |
   | `MISEBAKO_UPGRADE_SKUS` | 上一列表中已核对为订阅升级的本地 SKU；不出售升级时可留空 |

Misebako 的买家目录不会公开插件标识。发布人与店铺运营者须确认白名单中的 SKU 确实绑定上述插件；本站再检查其为第三方供货的 `DIRECT` 商品并具有插件表单。未发布、下架或不在白名单中的 SKU 不销售。正式店不会以演示套餐或本地旧目录代替上游商品。

目录、买家额度、真实价格与上游插件配置由 Misebako 管理，不要把供应方接口地址或凭据配置在本站。更换 Misebako 站点或买家账户前，须先结清在途订单；相同站点内轮换密钥时，请保持买家身份和有效权限不变。

## 购买与履约

1. 买家选择商品或订阅升级目标，按该 SKU 的表单提供有权使用的账号信息。必填项（如额度数量）须按表单要求填写；标为选填的字段（如 `misebako-aicdk` 提供的账单姓名 `billing_name`）留空时不提交，由上游使用默认值。
2. 服务器向 Misebako 的 `/api/v1/price-requests` 请求账号报价。等待报价完成后，买家核对本次总额与有效期；过期、被拒绝或更换账号都必须重新报价。动态升级不是普通套餐价格相减。
3. 买家在本站创建订单并付款。游客可使用联系邮箱接收通知，验证邮箱登录后可认领相应订单。钱包充值与余额抵扣需要登录。
4. 确认付款后，Worker 向 Misebako `POST /api/v1/orders` 提交原上游 `quoteId`，以**本站订单号**作为 `Idempotency-Key`。响应丢失时，以同一买家身份、同一报价和同一键重试；收到上游订单号后只轮询 `GET /api/v1/orders/{id}`。不要更换报价、生成新键或另下一单。需要更新账号信息（`needsInput`）或处理中开放可选更新（`inputUpdate`）时，只提交到原订单的 `/credentials`。

账号 Session 不进入本站持久存储或客服工具。本站按人民币收款，Worker 从汇率服务刷新 USD/CNY 并写入数据库，**无需配置静态汇率环境变量**。没有有效汇率时不能确认新报价。有效报价锁定上游美元金额、当次汇率和本站人民币金额；截止时间取上游报价与汇率有效期中较早的一项。

## 优惠与邀请

「优惠码管理」支持定额或百分比优惠、最低订单金额、有效期、名额与买家限制。动态商品先取得真实报价再计算最终优惠；钱包充值不得用券。订单保存下单时的价格和优惠快照，后续目录或汇率变化不会修改已建订单。带券链接参数为 `?coupon=CODE` 或 `?promo=CODE`。

默认邀请返佣按等级结算，见[邀请返现与提现](invitations-and-withdrawals.md)。`bun run db:update-commercial-policy` 只更新默认邀请等级费率，不覆盖 Misebako 商品或既有订单。

## 支付与邮件

在后台「支付与服务」配置支付和邮件集成，再到「网站设置」启用渠道。

| 服务 | 必填配置 |
| --- | --- |
| XorPay | App ID、Secret |
| GMPay | 兼容当前查单与回调接口的网关 URL、PID、Secret |
| 易支付 | 选择 v1 或 v2，填写对应商户及签名密钥 |
| Resend / Sendflare | API Key、已验证的发件地址 |
| SMTP | 发信地址、服务器与 TLS 凭证 |
| Turnstile | Site Key、Secret Key，域名与 `APP_URL` 一致 |

保存生成新的配置版本；已建订单继续使用原支付配置。支付回调地址为 `/api/payments/notify/{provider}/{configRevision}`，只有服务端确认的支付结果才入账，浏览器跳转不能代替付款确认。

## 取消与退款

买家可取消还未发起渠道支付的待付订单，已抵扣的余额退回钱包。付款或履约结果不确定时，先核对支付流水和 Misebako 原单，不要重新履约或提前退款。确认失败的套餐订单由管理员在后台发起退款：XorPay 渠道款可选自动原路退回，结果不明时先对账；手动渠道退款则登记金额和凭证。游客退钱包前需验证邮箱认领订单。
