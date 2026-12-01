# GetCodex Plus Store

**面向 Misebako 的自托管直充与订阅升级商城。**

正式商品来自 Misebako 中由 `misebako-aicdk` 发布的直充 SKU。本站只调用 Misebako 开放的买家 API；报价、账号适用条件及履约由 Misebako 确认。账户、收款、钱包和售后记录仍由本站管理。

[快速开始](#快速开始) · [生产部署](docs/deployment.md) · [使用文档](#使用文档) · [参与开发](CONTRIBUTING.md) · [版本发布](docs/releasing.md)

## 功能

- **商品与升级**：展示允许销售的直充 SKU；已有订阅的买家可提交账号信息，获取适用于当前账号的升级报价。
- **购买与支付**：账号核验、限时报价、游客购买、钱包抵扣及混合支付；支持 XorPay、GMPay 和易支付。
- **履约与售后**：确认付款后，Worker 按同一订单标识向 Misebako 下单并跟踪结果；需要更新账号信息时在原订单内提交。
- **营销与返现**：优惠码、带券链接、推广员专属码、可配置邀请等级、收益结算及提现审核。
- **账号与管理**：邮箱验证码、OPAQUE 密码、Passkey、TOTP、角色权限、业务审计和风控记录。
- **站点运营**：Resend、Sendflare 或 SMTP 邮件，Turnstile，SEO、可选 GA4 与 Tawk.to 客服。

普通购买和订阅升级均按单收款，不自动续扣。升级金额以限时有效的账号报价为准，不使用两个套餐标价相减。提现由管理员实际转账后登记；退款由管理员在后台发起，XorPay 渠道款可选自动原路退回，手动退款需登记凭证。

## 运行方式

```text
买家 → Web 商城 → 支付渠道
          │
          └── 数据库 ← Worker → Misebako（商品、报价与直充订单）
```

Web 和 Worker 是两个独立进程，连接同一数据库。Web 从 Misebako 读取目录、提交账号报价；Worker 原单履约并同步进度。支付通过验签后的渠道回调确认。

技术栈：Next.js 16 App Router、React 19、Ant Design 6、Bun、Prisma 7、PostgreSQL 18 和 Better Auth。需要持久数据库与常驻 Worker，不支持纯静态部署。

## 快速开始

准备 Bun **1.4.4+**、Node.js **22.12+** 和 Docker Compose。CI 与容器固定使用 Bun 1.4.4；已有 PostgreSQL 18 时可直接配置数据库连接。

```sh
git clone https://github.com/getcodex-plus/store.git
cd store
cp .env.example .env
bun install --frozen-lockfile
docker compose up -d db
bun run db:init
bun run db:seed
bun run db:verify
bun run dev
```

已有 `.env` 时保留原文件并检查配置。默认开发数据库仅监听 `127.0.0.1:55439`；`db:init` 要求已有的空 schema，不会清空旧库。

另开终端启动后台任务：

```sh
bun run worker
```

访问 **<http://localhost:3000>**，后台为 **<http://localhost:3000/admin>**。访问地址需与 `.env` 中的 `APP_URL` 一致。

在 **后台 → 系统管理 → 网站设置 → 网站品牌** 修改站名、上传 PNG Logo，再点击「保存设置」。未配置时沿用 GetCodex Plus 和内置图标；修改无需重新构建或重启。

默认 `APP_MODE=demo` 仅允许本地访问：使用示例商品，模拟报价、支付与交付，不访问 Misebako，不发送真实邮件。验证码显示在页面。使用 `ADMIN_EMAIL` 对应邮箱登录可体验后台。自动生成的演示密钥保存在 `.data/`。

## 部署到生产环境

[生产部署指南](docs/deployment.md) 包含 Docker、本机进程部署、环境变量、初始管理员和网关接入。日常运维（备份、恢复演练、数据库变更、回滚、事故处置）见 [运维手册](docs/ops-runbook.md)。

| 部署文件                                         | 用途                                            |
| ------------------------------------------------ | ----------------------------------------------- |
| [`compose.yaml`](compose.yaml)                   | 本地开发数据库                                  |
| [`compose.prod.yaml`](compose.prod.yaml)         | Web、Worker 与带密码的生产数据库                |
| [`compose.ghcr.yaml`](compose.ghcr.yaml)         | 叠加使用 `ghcr.io/getcodex-plus/store` 发布镜像 |
| [`compose.external.yaml`](compose.external.yaml) | 使用外部数据库，独立运行                        |
| [`compose.traefik.yaml`](compose.traefik.yaml)   | 叠加接入已有 Traefik 网关                       |

生产环境需设置 `APP_MODE=live`、本站 HTTPS 地址、`MISEBAKO_ORIGIN`、`MISEBAKO_API_KEY` 和 `MISEBAKO_DIRECT_SKUS`。将升级 SKU 另行列入 `MISEBAKO_UPGRADE_SKUS`。完成管理员初始化及真实渠道联调；网关负责解析代理链，并向应用提供单个客户端 IP。**从旧版升级须先备份并结清旧订单**，见[数据库切换](docs/database.md#切换到-misebako)。

## 使用文档

- **订单与售后**：[Misebako 接入、报价与履约](docs/orders-and-services.md) · [客服处理](docs/support-playbook.md)
- **店铺运营**：[邀请返现与提现](docs/invitations-and-withdrawals.md) · [风控](docs/risk-control.md) · [SEO 与统计](docs/growth-and-seo.md)
- **开发与运维**：[开发与测试](docs/development.md) · [数据库维护](docs/database.md) · [生产部署](docs/deployment.md) · [运维手册](docs/ops-runbook.md) · [版本发布](docs/releasing.md)

## 参与和反馈

提交问题或改动前请阅读 [贡献指南](CONTRIBUTING.md)。安全问题按 [安全说明](SECURITY.md) 私下报告。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。
