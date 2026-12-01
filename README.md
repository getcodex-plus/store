# GetCodex Plus Store

**面向 getcodex.plus 的自托管直充与订阅升级商城。**

作为 getcodex.plus 下游分销商城，本站通过上游开放买家 API（兼容 Misebako 协议）读取直充商品、请求限时账号报价并跟踪履约；账号体系、收款、钱包、返佣与售后均由本站独立管理。

[快速开始](#快速开始) · [生产部署](docs/deployment.md) · [文档目录](#文档目录) · [参与开发](CONTRIBUTING.md)

## 核心能力

- **直充与升级**：展示白名单直充 SKU，按单收款（不自动续扣）；升级价格以限时账号报价为准。
- **收款与钱包**：支持游客下单、钱包抵扣与混合支付，内置 XorPay、GMPay 和易支付。
- **幂等履约**：付款确认后由独立 Worker 以原单标识向上游下单并轮询进度，支持原单补交账号信息。
- **营销与返现**：支持营销优惠码、KOL 专属码、分级邀请返现与提现审核。
- **安全与运营**：邮箱验证码 / OPAQUE 密码 / Passkey / TOTP、RBAC、内嵌 GoRules 风控、SEO、GA4 与 Tawk.to 客服。

## 运行架构

```text
买家 ──► Web 商城 ──► 支付渠道（验签回调入账）
            │
            └── PostgreSQL 18 ◄── Worker ──► getcodex.plus 上游（目录、报价与直充履约）
```

Web 与 Worker 为两个独立进程，共用同一数据库与密钥。技术栈：Next.js 16、React 19、Ant Design 6、Bun、Prisma 7、PostgreSQL 18、Better Auth（需持久数据库与常驻 Worker，不支持纯静态部署）。

## 快速开始

环境要求：Bun **1.4.4+**、Node.js **22.12+**、Docker Compose（或已有 PostgreSQL 18）。

```sh
git clone https://github.com/getcodex-plus/store.git
cd store
cp .env.example .env          # 已有 .env 请保留并核对
bun install --frozen-lockfile
docker compose up -d db       # 默认监听 127.0.0.1:55439
bun run db:init               # 仅用于空 schema，不会清空旧库
bun run db:seed
bun run db:verify
bun run dev
```

另开终端启动 Worker：

```sh
bun run worker
```

- 商城：**<http://localhost:3000>**，后台：**<http://localhost:3000/admin>**（访问地址须与 `APP_URL` 一致）。
- 默认 `APP_MODE=demo` 仅允许本地访问：使用示例商品并模拟报价、支付与交付，不请求上游、不发真实邮件，验证码直接显示在页面；演示密钥保存在 `.data/`。使用 `ADMIN_EMAIL` 登录即可体验后台。
- 站名与 Logo 可在后台 **系统管理 → 网站设置 → 网站品牌** 在线修改，无需重建或重启。

## 生产部署速览

完整步骤、上游接入、环境变量及上线前检查见 [部署与接入](docs/deployment.md)。

| Compose 文件 | 用途 |
| --- | --- |
| [`compose.yaml`](compose.yaml) | 本地开发数据库 |
| [`compose.prod.yaml`](compose.prod.yaml) | 生产全套（Web + Worker + 内置数据库） |
| [`compose.ghcr.yaml`](compose.ghcr.yaml) | 叠加使用 `ghcr.io/getcodex-plus/store` 发布镜像 |
| [`compose.external.yaml`](compose.external.yaml) | 使用外部数据库（替代 `compose.prod.yaml`） |
| [`compose.traefik.yaml`](compose.traefik.yaml) | 叠加接入已有 Traefik 网关 |

> 从旧版升级须先备份并结清旧订单，详见 [旧版停机切换](docs/database.md#旧版停机切换)。

## 文档目录

| 文档 | 内容 |
| --- | --- |
| [部署与接入](docs/deployment.md) | 上游凭据、环境变量、Docker / 本机部署、网关与上线前检查 |
| [数据库维护](docs/database.md) | 初始化、版本迁移、旧版停机切换与开发改表流程 |
| [业务与运营配置](docs/store-guide.md) | 购买履约、支付邮件与退款、优惠码与邀请提现、风控与 IP、SEO 与客服 |
| [运维与售后手册](docs/ops-runbook.md) | 更新回滚、备份与恢复演练、订单巡检（A/B/C/D）、客服处理 SOP |
| [参与开发](CONTRIBUTING.md) | 本地测试检查、提交规范与版本发布流程 |
| [安全说明](SECURITY.md) | 漏洞私下报告渠道与部署安全边界 |

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。
