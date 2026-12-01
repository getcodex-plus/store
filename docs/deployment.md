# 部署与接入

生产环境包含 **Web**、**Worker** 与 **PostgreSQL 18**；Web 与 Worker 必须共用同一数据库和同一组密钥。

## 1. 准备上游接入

正式商品来自 **getcodex.plus** 上游（兼容 Misebako 买家 API，美元结算；正式站不会回退到演示套餐或本地旧目录）：

1. **准备买家账户**：在 getcodex.plus 上游建立独立买家账户，备好美元可用余额并核对消费限额。
2. **签发买家密钥**：创建原生买家 Bearer API Key，**仅授予** `quote:create`、`orders:create`、`orders:read`（公开目录无需密钥；切勿使用管理员或插件密钥）。
3. **确认白名单 SKU**：从上游买家目录 `/api/v1/catalog` 获取待售商品的本地 SKU ID（`items[].id`）：
   - 须为第三方直充（`DIRECT`）且带账号输入表单的商品（本站会二次校验）。
   - 作为订阅升级出售的 SKU 须为动态报价（`pricingMode: "INPUT"`），固定价无法按买家当前账号计算补差。

> 更换上游站点或买家账户前须先结清在途订单；同站轮换密钥时保持买家身份与权限不变。

## 2. 准备环境变量

首次部署从 [`.env.example`](../.env.example) 复制 `.env` 并限制读取权限（`chmod 600 .env`）；已有配置勿覆盖。

| 变量 | 说明 |
| --- | --- |
| `APP_MODE` / `APP_URL` / `ADMIN_EMAIL` | 设为 `live`、本站公网 HTTPS 源地址（用于支付回调与 SEO）及初始所有者邮箱 |
| `ENCRYPTION_KEY` / `BETTER_AUTH_SECRET` | 分别用 `openssl rand -hex 32` 生成独立值，与数据库分开备份，升级勿改 |
| `OPAQUE_SERVER_KEY` | 用 `bunx @serenity-kit/opaque@0.9.0 create-server-setup` 生成（或用 `OPAQUE_SERVER_KEY_FILE` 指定 `0600` 文件）；独立备份，升级勿改 |
| `POSTGRES_PASSWORD` / `DATABASE_URL` | 内置库设 `POSTGRES_PASSWORD` 并**移除**示例里的本地 `DATABASE_URL`；外部库填容器可达的完整 `DATABASE_URL` |
| `MISEBAKO_ORIGIN` / `MISEBAKO_API_KEY` | 上游 HTTPS 源地址（如 getcodex.plus 上游域名，不含 `/api`）与买家 Bearer 密钥；切勿用 `NEXT_PUBLIC_` 传递 |
| `MISEBAKO_DIRECT_SKUS` | 允许销售的上游 SKU ID（买家目录 `items[].id`），逗号分隔 |
| `MISEBAKO_UPGRADE_SKUS` | 上述白名单中作为订阅升级出售的 SKU 子集；不售升级可留空 |

## 3. 启动服务

### Docker 源码首次部署

```sh
docker compose -f compose.prod.yaml build
docker compose -f compose.prod.yaml up -d postgres
docker compose -f compose.prod.yaml run --rm web db:init
docker compose -f compose.prod.yaml run --rm web db:seed
docker compose -f compose.prod.yaml run --rm web db:verify
```

> `db:init` 仅用于空 schema；已有库请走 [数据库维护](database.md#更新已有数据库)。

初始化所有者密码（16–128 字符，通过受保护临时文件传入，不进命令行参数）：

```sh
docker compose -f compose.prod.yaml run --rm -T web sh -c \
  'umask 077; cat > /tmp/admin-password; BOOTSTRAP_PASSWORD_FILE=/tmp/admin-password bun scripts/bootstrap-admin.ts' \
  < /protected/path/admin-password
docker compose -f compose.prod.yaml up -d web worker
```

登录 `/admin` 确认所有者身份后，删除宿主机临时密码文件。

### 其他部署方式

| 方式 | 差异点 |
| --- | --- |
| **GHCR 镜像** | 固定 `GETCODEX_IMAGE` 为发布版本或摘要，命令叠加 `-f compose.ghcr.yaml`；用 `pull web worker` 代替 `build`，启动加 `--no-build` |
| **外部数据库** | 用 `-f compose.external.yaml` **替代** `-f compose.prod.yaml`，跳过启动 `postgres` |
| **Traefik 网关** | 预先准备网关网络、证书解析器与 `APP_DOMAIN`，命令叠加 `-f compose.traefik.yaml` |
| **本机 Bun** | 按 [README](../README.md#快速开始) 安装依赖并初始化正式库，使用 `BOOTSTRAP_PASSWORD_FILE` 运行 `bun run admin:bootstrap`，构建后分别托管 `bun run start` 与 `bun run worker` |

## 4. 上线前检查

1. **网关与网络**：配置 HTTPS 反向代理，Web 端口仅对网关开放；网关须解析代理链并将 `X-Forwarded-For` **覆盖**为单个客户端 IP。
2. **后台配置**：在「网站设置」填站名、支持邮箱和账号指引；在「支付与服务」配好支付、邮件及 Turnstile（详见 [业务与运营配置](store-guide.md)）。
3. **端到端核验**：确认服务器时钟同步、支付回调公网可达、Worker 已取得有效 USD/CNY 汇率；用获授权测试账号取得升级报价并核对人民币金额与有效期，再在目标环境验证真实支付、交付与邮件（`/robots.txt` 仅代表 Web 存活）。

日常更新、备份恢复与异常订单处置见 [运维与售后手册](ops-runbook.md)。
