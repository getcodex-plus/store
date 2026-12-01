# 数据库维护

## 新数据库

创建 PostgreSQL 18 数据库和空 schema，设置 `DATABASE_URL`，依次运行：

```sh
bun run db:init
bun run db:seed
bun run db:verify
```

`db:init` 只接受已存在的空 schema，并在同一事务登记当前结构包含的迁移版本。`db:seed` 补齐默认设置与角色，仅演示模式创建示例 SKU。不要用 `prisma db push` 替代初始化或迁移，它不会安装全部约束和触发器。

## 更新已有数据库

1. 备份数据库，在副本上验证更新。迁移入口以 v0.2.2 数据库结构为基线；更早的库请先用对应版本的更新脚本升至 v0.2.2。本次切换须额外完成下节的停单、核对和归档。
2. 用**新版本**运行 `bun run db:migrate`，再运行 `bun run db:verify`。使用生产 Compose 时：

   ```sh
   docker compose -f compose.prod.yaml run --rm --no-deps web migrate
   docker compose -f compose.prod.yaml run --rm --no-deps web db:verify
   ```

3. 校验通过后一起启动新 Web 和 Worker。删除了旧字段的 schema 不可再启动旧进程。

迁移按编号执行，每个文件独立提交，`schema_version` 记录校验和。不要修改已执行的迁移；没有反向迁移，需要还原数据时使用迁移前的备份。

## 切换到 Misebako

迁移 `0005_misebako_direct` 是一次**停机切换**，不支持新旧 Worker 同时运行。

1. 先用旧版关闭新购买，保留支付回调和原 Worker。核对并结清全部旧购买订单（仅接受已完成、已取消、已退款）、在途任务和待核实的上游操作。不要为通过检查而手工伪造终态。
2. 停止旧 Web 和 Worker。完成整库备份、密钥的独立备份、历史履约凭据和未使用资产导出；在隔离环境实际还原，确认可读取。新库保留订单金额、付款/退款流水、用户和已结订单，但不保留旧系统专有的履约明细和密钥。日后核对这些明细要使用迁移前备份。
3. 运行 `db:migrate`。仍有旧单或任务未结时迁移会整体回滚，不会改走 Misebako。若**仅余已独立归档的未使用资产**，核实备份后可单次运行 `PGOPTIONS='-c store.archived_legacy_assets=yes' bun run db:migrate`；Compose 使用 `run --rm -e PGOPTIONS='-c store.archived_legacy_assets=yes' web migrate`。此确认不能绕过未结订单保护，不要把它永久写入 `.env`。
4. 运行 `db:verify`。旧目录全部下架，尚未下单的旧报价失效。旧商品和全站的升级加价规则会被移除，历史升级商品的定价模式改记为 `input`，不改动已成交金额、报价快照或舍入步长。按[接入说明](orders-and-services.md#接入-misebako)发布新目录后，再开放购买。若需回滚到旧版，须恢复迁移前的完整数据库和配套密钥；一旦新站已有交易，不要直接用旧备份覆盖，应先对账。

## 开发时改表

同步更新 [`schema.prisma`](../prisma/schema.prisma)、[`init.sql`](../prisma/init.sql) 和 [`database-init.ts`](../src/server/database-init.ts) 的基线版本，并在 [`prisma/migrations/`](../prisma/migrations/) 新增 `NNNN_名称.sql`。在专用验证库应用迁移后运行 `bun scripts/ops/gen-contract.ts` 更新结构契约，再运行 `bun run db:verify`。`TEST_DATABASE_URL` 指向独立 `_test` 库时，可在有完整 Git 历史的检出目录运行 `bun scripts/ci/check-misebako-cutover.ts` 验证 v0.2.2 切换。
