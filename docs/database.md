# 数据库维护

## 新建数据库

创建 PostgreSQL 18 数据库和空 schema，配置 `DATABASE_URL` 后依次执行：

```sh
bun run db:init
bun run db:seed
bun run db:verify
```

- `db:init` 仅接受已存在的空 schema，并在同一事务中登记当前结构包含的迁移版本。
- `db:seed` 写入默认设置与角色，仅演示模式创建示例 SKU。
- 切勿使用 `prisma db push` 替代初始化或迁移，它不会安装全部约束和触发器。

## 更新已有数据库

迁移入口以 v0.2.2 结构为基线（更早版本需先用对应更新脚本升至 v0.2.2）；从 v0.2.2 切换至新版直充上游架构须额外完成下节停机步骤。

1. 备份数据库并在副本上验证更新。
2. 用**新版本**执行迁移与校验：
   ```sh
   # 本机
   bun run db:migrate && bun run db:verify

   # 生产 Compose
   docker compose -f compose.prod.yaml run --rm --no-deps web migrate
   docker compose -f compose.prod.yaml run --rm --no-deps web db:verify
   ```
3. 校验通过后同时启动新 Web 和 Worker；已删除旧字段的 schema 不可再启动旧进程。

迁移按编号顺序执行、逐文件提交，`schema_version` 记录校验和。禁止修改已执行的迁移；系统不提供反向迁移，回滚数据须使用迁移前备份。

## 旧版停机切换

迁移 `0005_misebako_direct`（从旧版卡密/库存模式切至直充上游 API）为**停机切换**，不可混跑新旧 Worker：

1. **停单清尾**：在旧版关闭新购买，保留支付回调和旧 Worker，核对并结清全部旧购买订单（仅允许已完成、已取消、已退款）、在途任务及待核实上游操作。切勿为通过校验手工伪造终态。
2. **备份与归档**：停止旧 Web 和 Worker，完成整库备份、密钥独立备份、历史履约凭据与未使用资产导出，并在隔离环境还原验证可读性。新库保留订单金额、收退款流水、用户及已结订单，但移除旧系统专属履约明细与密钥，日后核对须查迁移前备份。
3. **执行迁移**：运行 `db:migrate`。存在未结旧单或任务时迁移会整体回滚。若**仅剩已归档的未使用资产**，核实备份后可单次附加确认参数执行（勿写入 `.env`，该参数不会绕过未结订单保护）：
   ```sh
   # 本机
   PGOPTIONS='-c store.archived_legacy_assets=yes' bun run db:migrate

   # 生产 Compose
   docker compose -f compose.prod.yaml run --rm --no-deps \
     -e PGOPTIONS='-c store.archived_legacy_assets=yes' web migrate
   ```
4. **校验与开售**：运行 `db:verify`。旧目录自动下架、未下单旧报价失效，旧加价规则被移除，历史升级商品定价模式改记为 `input`（不改已成交金额、报价快照与舍入步长）。按 [准备上游接入](deployment.md#1-准备上游接入) 配置好上游环境变量与 SKU 白名单后再开放购买。

> **回滚注意**：回滚旧版须还原迁移前完整数据库与配套密钥；若新站已产生交易，切勿直接用旧备份覆盖，须先对账。

## 开发时改表

1. 同步修改 [`prisma/schema.prisma`](../prisma/schema.prisma)、[`prisma/init.sql`](../prisma/init.sql) 与 [`src/server/database-init.ts`](../src/server/database-init.ts) 的基线版本。
2. 在 [`prisma/migrations/`](../prisma/migrations/) 新增 `NNNN_名称.sql`。
3. 在专用验证库应用迁移后执行 `bun scripts/ops/gen-contract.ts` 更新结构契约，再跑 `bun run db:verify`。
4. 如需验证 v0.2.2 切换，在完整 Git 历史目录配置指向独立 `_test` 库的 `TEST_DATABASE_URL`，运行 `bun scripts/ci/check-misebako-cutover.ts`。
