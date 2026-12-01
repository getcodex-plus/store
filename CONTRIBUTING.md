# 参与开发

欢迎提交可复现的问题与范围明确的改进。页面与接口在 `src/app/`，服务端逻辑在 `src/server/`；修改 Next.js 相关代码前请先阅读 [AGENTS.md](AGENTS.md)。

## 本地开发与测试

按 [README 快速开始](README.md#快速开始) 启动本地环境。数据库集成测试与 E2E **必须使用独立的 `_test` 数据库**（会创建并清理临时 schema，切勿连接业务库）：

```sh
docker compose up -d db
docker compose exec db createdb -U getgpt getgpt_test   # 仅首次
export TEST_DATABASE_URL=postgresql://getgpt@127.0.0.1:55439/getgpt_test

bun run check
bun run test
bun run build
```

未设置 `TEST_DATABASE_URL` 时会跳过数据库集成测试。生产构建完成后可运行 Playwright E2E：

```sh
bunx playwright install chromium
E2E_PRODUCTION=true bun run test:e2e
```

修改文档后请运行 `scripts/ci/check-doc-consistency.sh`。演示环境不能替代真实支付与上游联调。

## 报告问题

通过 [GitHub Issues](https://github.com/getcodex-plus/store/issues) 提交版本/提交 SHA、部署方式、复现步骤、预期与实际结果。日志和截图须先脱敏（去除邮箱、订单详情、Session、Cookie 与服务凭证）。安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。

## 提交改动

1. 基于最新代码建分支，一次改动解决一个明确问题，沿用既有中文术语与 Bun 依赖管理（`bun.lock`）。
2. 涉及数据库表结构时，按 [开发时改表](docs/database.md#开发时改表) 同步模型、初始化 SQL、迁移文件与结构契约。
3. 按影响范围运行类型检查、单测与相关 E2E，并在 PR 中写明改动、验证结果及未覆盖范围。
4. 同步受影响的文档；切勿提交 `.env`、`.data/`、生成的 Prisma Client、构建产物、备份文件或测试截图。

除非另有声明，向本项目提交的贡献按 [Apache License 2.0](LICENSE) 第 5 条处理。

## 版本发布

1. 在目标提交完成上述测试检查；若含数据库变更，分别在空库验证初始化、在存量库副本验证迁移。
2. 推送后在 **GitHub Actions → Release → Run workflow** 选择分支并填写不带 `v` 的版本号（预发布勾选 `prerelease`）。
3. [Release 工作流](.github/workflows/release.yaml) 通过后自动创建 `v<version>` 标签与 Draft Release；补全变更说明、迁移步骤和未验证范围后在 GitHub 发布。
4. [Docker 工作流](.github/workflows/docker.yaml) 会推送多架构镜像至 `ghcr.io/getcodex-plus/store`（仅正式版更新 `latest`）。生产部署应固定版本标签或摘要，记录摘要后按 [部署与接入](docs/deployment.md) 更新。
